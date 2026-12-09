package conversation

import (
	"context"
	"database/sql"
	"encoding/json"
)

// One locked row per actual world serializes all shared budgets across processes.
// No model or network call may be made while this transaction is held.
func Load(ctx context.Context, tx *sql.Tx, world string) (*State, error) {
	if _, err := tx.ExecContext(ctx, `INSERT INTO ai_conversation_worlds(world_id) VALUES($1) ON CONFLICT DO NOTHING`, world); err != nil {
		return nil, err
	}
	var raw []byte
	if err := tx.QueryRowContext(ctx, `SELECT state FROM ai_conversation_worlds WHERE world_id=$1 FOR UPDATE`, world).Scan(&raw); err != nil {
		return nil, err
	}
	s := &State{}
	err := json.Unmarshal(raw, s)
	s.init()
	return s, err
}
func Save(ctx context.Context, tx *sql.Tx, world string, s *State) error {
	raw, err := json.Marshal(s)
	if err != nil {
		return err
	}
	_, err = tx.ExecContext(ctx, `UPDATE ai_conversation_worlds SET state=$2::jsonb,updated_at=now() WHERE world_id=$1`, world, string(raw))
	return err
}

// Epochs are read from the DB, not the browser or a stale registration cache.
func Epochs(ctx context.Context, tx *sql.Tx, actors map[string]Actor) error {
	rows, err := tx.QueryContext(ctx, `SELECT id,memory_epoch FROM ai_player_profiles WHERE enabled`)
	if err != nil {
		return err
	}
	defer rows.Close()
	valid := map[string]bool{}
	for rows.Next() {
		var id string
		var epoch int64
		if err = rows.Scan(&id, &epoch); err != nil {
			return err
		}
		if a, ok := actors[id]; ok {
			a.Epoch = epoch
			actors[id] = a
			valid[id] = true
		}
	}
	if err = rows.Err(); err != nil {
		return err
	}
	for id := range actors {
		if !valid[id] {
			delete(actors, id)
		}
	}
	return nil
}
