package admin

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"net/http"
	"strings"
	"time"
	"unicode/utf8"
)

type gamePrompt struct {
	Background string `json:"background"`
	Gameplay   string `json:"gameplay"`
}

func readGamePrompt(ctx context.Context, db *sql.DB) (gamePrompt, error) {
	var p gamePrompt
	err := db.QueryRowContext(ctx, `SELECT COALESCE(max(content) FILTER (WHERE id=1),''),
		COALESCE(max(content) FILTER (WHERE id=2),'') FROM ai_shared_prompts WHERE id IN (1,2)`).Scan(&p.Background, &p.Gameplay)
	return p, err
}

func gamePromptSettings(w http.ResponseWriter, r *http.Request, db *sql.DB) {
	if r.Method == http.MethodGet {
		p, err := readGamePrompt(r.Context(), db)
		if err != nil {
			http.Error(w, "无法读取公共提示词", 503)
			return
		}
		respond(w, p)
		return
	}
	var p gamePrompt
	if json.NewDecoder(r.Body).Decode(&p) != nil {
		w.WriteHeader(400)
		return
	}
	p.Background, p.Gameplay = strings.TrimSpace(p.Background), strings.TrimSpace(p.Gameplay)
	if p.Background == "" || p.Gameplay == "" || utf8.RuneCountInString(p.Background) > 2000 || utf8.RuneCountInString(p.Gameplay) > 2000 {
		http.Error(w, "请填写游戏背景和基础玩法，每项最多 2000 字", 400)
		return
	}
	tx, err := db.BeginTx(r.Context(), nil)
	if err != nil {
		http.Error(w, "无法保存公共提示词", 503)
		return
	}
	defer tx.Rollback()
	result, err := tx.ExecContext(r.Context(), `UPDATE ai_shared_prompts SET content=CASE id WHEN 1 THEN $1 ELSE $2 END WHERE id IN (1,2)`, p.Background, p.Gameplay)
	if err != nil {
		http.Error(w, "无法保存公共提示词", 503)
		return
	}
	count, err := result.RowsAffected()
	if err != nil {
		w.WriteHeader(503)
		return
	}
	if count != 2 {
		http.Error(w, "该提示词已删除，请在提示词库中新建", 409)
		return
	}
	if tx.Commit() != nil {
		w.WriteHeader(503)
		return
	}
	respond(w, p)
}

type aiMemory struct {
	Note    string    `json:"note"`
	World   string    `json:"world"`
	Room    string    `json:"room"`
	Time    time.Time `json:"time"`
	TraceID string    `json:"traceId"`
}

// Each profile keeps its latest 24 distinct notes. Recall only notes from
// the current world, newest first. previous in the observation covers the last action.
func recallAI(raw []byte, world string) ([]string, error) {
	var saved []aiMemory
	if err := json.Unmarshal(raw, &saved); err != nil {
		return nil, err
	}
	notes := []string{}
	for _, m := range saved {
		if m.World == world {
			notes = append(notes, m.Note)
			if len(notes) == 8 {
				break
			}
		}
	}
	return notes, nil
}

func rememberAI(ctx context.Context, db *sql.DB, id string, epoch int64, m aiMemory) error {
	m.Note = strings.TrimSpace(m.Note)
	if m.Note == "" || utf8.RuneCountInString(m.Note) > 120 {
		return nil
	}
	entry, err := json.Marshal(m)
	if err != nil {
		return err
	}
	// A clear also invalidates any decisions that were already at the model.
	_, err = db.ExecContext(ctx, `UPDATE ai_player_profiles SET memories =
		(SELECT jsonb_agg(item ORDER BY n) FROM jsonb_array_elements(jsonb_build_array($4::jsonb) || memories)
		 WITH ORDINALITY AS e(item,n) WHERE n<=24)
		WHERE id=$1 AND enabled AND room=$2 AND memory_epoch=$3
		AND NOT memories @> jsonb_build_array(jsonb_build_object('note',$5::text,'world',$6::text))`,
		id, m.Room, epoch, string(entry), m.Note, m.World)
	return err
}

func profileMemory(w http.ResponseWriter, r *http.Request, db *sql.DB) {
	id := r.URL.Query().Get("id")
	if !aiProfileID.MatchString(id) {
		http.Error(w, "无效的玩家档案", 400)
		return
	}
	query := "SELECT memories FROM ai_player_profiles WHERE id=$1"
	if r.Method == http.MethodPost {
		query = "UPDATE ai_player_profiles SET memory_epoch=memory_epoch+1,memories='[]' WHERE id=$1 RETURNING memories"
	}
	var raw json.RawMessage
	err := db.QueryRowContext(r.Context(), query, id).Scan(&raw)
	if errors.Is(err, sql.ErrNoRows) {
		w.WriteHeader(404)
	} else if err != nil {
		http.Error(w, "玩家记忆暂不可用", 503)
	} else {
		respond(w, raw)
	}
}
