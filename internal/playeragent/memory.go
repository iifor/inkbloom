package playeragent

import (
	"context"
	"database/sql"
	"encoding/json"
	"strings"
	"time"
	"unicode/utf8"
)

type Memory struct {
	Note    string    `json:"note"`
	World   string    `json:"world"`
	Room    string    `json:"room"`
	Scene   string    `json:"scene,omitempty"`
	Time    time.Time `json:"time"`
	TraceID string    `json:"traceId"`
}

// Recall reserves four places for recent experience and four for matching-scene
// notes. Legacy notes without scene metadata retain their chronological order.
func Recall(raw []byte, world, scene string) ([]string, error) {
	var saved []Memory
	if err := json.Unmarshal(raw, &saved); err != nil {
		return nil, err
	}
	notes := []string{}
	seen := map[string]bool{}
	add := func(m Memory) {
		if m.World == world && !seen[m.Note] && len(notes) < 8 {
			notes = append(notes, m.Note)
			seen[m.Note] = true
		}
	}
	for _, m := range saved {
		if len(notes) == 4 {
			break
		}
		add(m)
	}
	if scene != "" {
		for _, m := range saved {
			if m.Scene == scene {
				add(m)
			}
		}
	}
	for _, m := range saved {
		add(m)
	}
	return notes, nil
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
	_, err = db.ExecContext(ctx, `UPDATE ai_player_profiles SET memories =
		(SELECT jsonb_agg(item ORDER BY n) FROM jsonb_array_elements(jsonb_build_array($3::jsonb) || memories)
		 WITH ORDINALITY AS e(item,n) WHERE n<=24)
		WHERE id=$1 AND enabled AND memory_epoch=$2
		AND NOT memories @> jsonb_build_array(jsonb_build_object('note',$4::text,'world',$5::text))`, id, epoch, string(entry), m.Note, m.World)
	return err
}
