package playeragent

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
)

var ErrStale = errors.New("agent context changed")

type Pending struct {
	ID     string `json:"id"`
	Action string `json:"action"`
	Intent string `json:"intent,omitempty"`
}

type State struct {
	GoalNotice string      `json:"goalNotice,omitempty"`
	Events     []WorldFact `json:"worldEvents,omitempty"`
	Trail      []Place     `json:"trail,omitempty"`
	Contacts   []Contact   `json:"contacts,omitempty"`
	Suspended  []Goal      `json:"suspended,omitempty"`
	Goal       *Goal       `json:"goal,omitempty"`
	History    []Feedback  `json:"recentActions"`
	Pending    *Pending    `json:"pendingAction,omitempty"`
	LastSpeech string      `json:"lastSpeech,omitempty"`
}

// Keep the full receipt history for retries/audit. Never send the same facts twice.
func (s State) PromptView() (State, string) {
	cut := max(0, len(s.History)-4)
	older := s.History[:cut]
	s.History = s.History[cut:]
	s.Trail = s.Trail[max(0, len(s.Trail)-6):]
	s.Events = s.Events[max(0, len(s.Events)-6):]
	s.Contacts = s.Contacts[max(0, len(s.Contacts)-4):]
	if len(older) == 0 {
		return s, ""
	}
	return s, FeedbackSummary(older)
}

func (s *State) Observe(receipts []Feedback) error {
	history, err := MergeFeedback(s.History, receipts)
	if err != nil {
		return err
	}
	s.History = history
	if s.Pending != nil {
		for _, f := range history {
			if f.ID == s.Pending.ID && f.Status != "running" {
				s.Pending = nil
				break
			}
		}
	}
	return nil
}

// Store is keyed by profile AND actual world identity, never a browser tab or room label.
type Store struct{ DB *sql.DB }

func (s Store) Load(ctx context.Context, profile, world string, epoch int64) (State, int64, error) {
	var state State
	var revision int64
	var raw []byte
	err := s.DB.QueryRowContext(ctx, `SELECT state,revision FROM ai_player_agent_state WHERE profile_id=$1 AND world_id=$2 AND memory_epoch=$3`, profile, world, epoch).Scan(&raw, &revision)
	if errors.Is(err, sql.ErrNoRows) {
		return state, 0, nil
	}
	if err != nil {
		return state, 0, err
	}
	err = json.Unmarshal(raw, &state)
	return state, revision, err
}

// Save uses compare-and-swap plus the profile's memory epoch. Clear-memory and
// concurrent decisions cannot resurrect old context or overwrite a newer turn.
func (s Store) Save(ctx context.Context, profile, world string, epoch, revision int64, state State) (int64, error) {
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return revision, err
	}
	defer tx.Rollback()
	next, err := s.SaveTx(ctx, tx, profile, world, epoch, revision, state)
	if err != nil {
		return revision, err
	}
	return next, tx.Commit()
}

// SaveTx participates in the same transaction as speech and conversation budgets.
func (s Store) SaveTx(ctx context.Context, tx *sql.Tx, profile, world string, epoch, revision int64, state State) (int64, error) {
	raw, err := json.Marshal(state)
	if err != nil {
		return revision, err
	}
	var current int64
	err = tx.QueryRowContext(ctx, `SELECT memory_epoch FROM ai_player_profiles WHERE id=$1 AND enabled FOR UPDATE`, profile).Scan(&current)
	if errors.Is(err, sql.ErrNoRows) || err == nil && current != epoch {
		return revision, ErrStale
	}
	if err != nil {
		return revision, err
	}
	var next int64
	err = tx.QueryRowContext(ctx, `INSERT INTO ai_player_agent_state(profile_id,world_id,memory_epoch,revision,state)
		SELECT $1,$2,$3,1,$5::jsonb WHERE $4::bigint=0
		ON CONFLICT(profile_id,world_id) DO UPDATE SET state=excluded.state,memory_epoch=excluded.memory_epoch,revision=ai_player_agent_state.revision+1,updated_at=now()
		WHERE ai_player_agent_state.memory_epoch<>$3 AND $4=0
		RETURNING revision`, profile, world, epoch, revision, string(raw)).Scan(&next)
	if errors.Is(err, sql.ErrNoRows) && revision > 0 {
		err = tx.QueryRowContext(ctx, `UPDATE ai_player_agent_state SET state=$5::jsonb,revision=revision+1,updated_at=now()
			WHERE profile_id=$1 AND world_id=$2 AND memory_epoch=$3 AND revision=$4 RETURNING revision`, profile, world, epoch, revision, string(raw)).Scan(&next)
	}
	if errors.Is(err, sql.ErrNoRows) {
		return revision, ErrStale
	}
	if err != nil {
		return revision, err
	}
	return next, nil
}
