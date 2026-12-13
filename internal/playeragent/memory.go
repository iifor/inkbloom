package playeragent

import (
	"context"
	"database/sql"
	"encoding/json"
	"sort"
	"strings"
	"time"
	"unicode/utf8"
)

type Memory struct {
	FactKey    string    `json:"factKey,omitempty"`
	Superseded bool      `json:"superseded,omitempty"`
	Kind       string    `json:"kind,omitempty"`
	Source     string    `json:"source,omitempty"`
	Subject    string    `json:"subject,omitempty"`
	Important  bool      `json:"important,omitempty"`
	Note       string    `json:"note"`
	World      string    `json:"world"`
	Room       string    `json:"room"`
	Scene      string    `json:"scene,omitempty"`
	Time       time.Time `json:"time"`
	TraceID    string    `json:"traceId"`
}

// ParseMemory accepts old plain notes as well as typed recollections. The model
// cannot select the world, timestamp, scene, or decision identity.
func ParseMemory(raw json.RawMessage) (Memory, bool) {
	var m Memory
	if json.Unmarshal(raw, &m.Note) != nil {
		var v Memory
		if json.Unmarshal(raw, &v) != nil || utf8.RuneCountInString(v.Subject) > 40 {
			return m, false
		}
		switch v.Kind {
		case "experience", "place", "relationship", "knowledge":
		default:
			return m, false
		}
		switch v.Source {
		case "observed", "heard", "inferred":
		default:
			return m, false
		}
		m = Memory{Note: v.Note, Kind: v.Kind, Source: v.Source, Subject: strings.TrimSpace(v.Subject), Important: v.Important}
		if m.Subject != "" && utf8.RuneCountInString(v.FactKey) <= 32 {
			m.FactKey = strings.TrimSpace(v.FactKey)
		}
	}
	m.Note = strings.TrimSpace(m.Note)
	return m, m.Note != "" && utf8.RuneCountInString(m.Note) <= 120
}

func Recall(raw []byte, world, scene string) ([]string, error) {
	return RecallFor(raw, world, scene, nil, nil)
}

// Four fresh experiences plus four relevant ones. Ties retain chronological order.
func RecallFor(raw []byte, world, scene string, goal *Goal, visible []string) ([]string, error) {
	var saved []Memory
	if err := json.Unmarshal(raw, &saved); err != nil {
		return nil, err
	}
	notes := []string{}
	seen := map[string]bool{}
	add := func(m Memory) {
		if !m.Superseded && m.World == world && !seen[m.Note] && len(notes) < 8 {
			note := m.Note
			if m.Kind != "" {
				label := m.Subject
				if m.FactKey != "" {
					label += "/" + m.FactKey
				}
				note = "[" + m.Kind + "/" + m.Source + " " + label + "] " + note
			}
			notes = append(notes, note)
			seen[m.Note] = true
		}
	}
	for _, m := range saved {
		if len(notes) == 4 {
			break
		}
		add(m)
	}
	type candidate struct {
		m     Memory
		score int
	}
	var ranked []candidate
	for _, m := range saved {
		if m.Superseded || m.World != world || seen[m.Note] {
			continue
		}
		score := 0
		if m.Important {
			score += 2
		}
		if scene != "" && m.Scene == scene {
			score += 3
		}
		if m.Subject != "" {
			if goal != nil && (strings.Contains(goal.Objective, m.Subject) || strings.Contains(goal.NextStep, m.Subject)) {
				score += 6
			}
			for _, name := range visible {
				if strings.Contains(name, m.Subject) {
					score += 4
					break
				}
			}
		}
		ranked = append(ranked, candidate{m, score})
	}
	sort.SliceStable(ranked, func(i, j int) bool { return ranked[i].score > ranked[j].score })
	for _, c := range ranked {
		add(c.m)
	}
	return notes, nil
}

func LoadMemories(ctx context.Context, db *sql.DB, id, world string, epoch int64) ([]byte, error) {
	var raw []byte
	err := db.QueryRowContext(ctx, `SELECT COALESCE(jsonb_agg(payload ORDER BY seq DESC),'[]'::jsonb)
	  FROM ai_player_memories WHERE profile_id=$1 AND world_id=$2 AND memory_epoch=$3 AND NOT superseded`, id, world, epoch).Scan(&raw)
	return raw, err
}

func Remember(ctx context.Context, db *sql.DB, id string, epoch int64, m Memory) error {
	m.Note = strings.TrimSpace(m.Note)
	if m.Note == "" || utf8.RuneCountInString(m.Note) > 120 {
		return nil
	}
	entry, err := json.Marshal(m)
	if err != nil {
		return err
	}
	tx, err := db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	// Use the same lock order as Clear. Late model output must not restore old facts.
	var current int64
	err = tx.QueryRowContext(ctx, `SELECT memory_epoch FROM ai_player_profiles WHERE id=$1 AND enabled FOR UPDATE`, id).Scan(&current)
	if err == sql.ErrNoRows || err == nil && current != epoch {
		return nil
	}
	if err != nil {
		return err
	}
	// Only an explicit, first-hand update may replace the same attribute of the
	// same subject. Rumours and speculation retain their own provenance.
	if m.Source == "observed" && m.Subject != "" && m.FactKey != "" {
		_, err = tx.ExecContext(ctx, `UPDATE ai_player_memories SET superseded=true
		  WHERE profile_id=$1 AND world_id=$2 AND memory_epoch=$3 AND NOT superseded
		    AND payload->>'kind'=$4 AND payload->>'subject'=$5 AND payload->>'factKey'=$6
		    AND (payload->>'note'<>$7 OR payload->>'source'<>'observed')`, id, m.World, epoch, m.Kind, m.Subject, m.FactKey, m.Note)
		if err != nil {
			return err
		}
	}
	_, err = tx.ExecContext(ctx, `INSERT INTO ai_player_memories(profile_id,world_id,memory_epoch,payload)
	  SELECT $1,$2,$3,$4::jsonb WHERE NOT EXISTS(
	    SELECT 1 FROM ai_player_memories WHERE profile_id=$1 AND world_id=$2 AND memory_epoch=$3
	    AND NOT superseded AND payload->>'note'=$5 AND COALESCE(payload->>'subject','')=$6
	    AND COALESCE(payload->>'factKey','')=$7 AND COALESCE(payload->>'kind','')=$8)`, id, m.World, epoch, string(entry), m.Note, m.Subject, m.FactKey, m.Kind)
	if err != nil {
		return err
	}
	// Keep the most recent 16, give important notes priority for 8 more slots.
	// Correction history has its own bounded, non-recalled budget.
	_, err = tx.ExecContext(ctx, `WITH recent AS (
	   SELECT seq,superseded,NOT superseded AND payload @> '{"important":true}' AS important,
	     row_number() OVER (PARTITION BY superseded ORDER BY seq DESC) AS recency
	   FROM ai_player_memories WHERE profile_id=$1 AND world_id=$2 AND memory_epoch=$3
	  ), ranked AS (
	   SELECT seq,row_number() OVER (PARTITION BY superseded ORDER BY (recency<=16) DESC,important DESC,seq DESC) AS priority FROM recent
	  ) DELETE FROM ai_player_memories WHERE seq IN(SELECT seq FROM ranked WHERE priority>24)`, id, m.World, epoch)
	if err != nil {
		return err
	}
	return tx.Commit()
}
