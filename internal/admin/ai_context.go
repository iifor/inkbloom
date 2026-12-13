package admin

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"inkbloom/internal/playeragent"
	"net/http"
	"strings"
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

type aiMemory = playeragent.Memory

func recallAI(raw []byte, world string) ([]string, error) {
	return playeragent.Recall(raw, world, "")
}

func rememberAI(ctx context.Context, db *sql.DB, id string, epoch int64, m aiMemory) error {
	return playeragent.Remember(ctx, db, id, epoch, m)
}
func profileMemory(w http.ResponseWriter, r *http.Request, db *sql.DB) {
	id := r.URL.Query().Get("id")
	if !aiProfileID.MatchString(id) {
		http.Error(w, "无效的玩家档案", 400)
		return
	}
	query := `SELECT COALESCE(jsonb_agg(m.payload || jsonb_build_object('superseded',m.superseded) ORDER BY m.seq DESC)
	  FILTER (WHERE m.seq IS NOT NULL),'[]'::jsonb)
	  FROM ai_player_profiles p LEFT JOIN ai_player_memories m ON m.profile_id=p.id AND m.memory_epoch=p.memory_epoch
	  WHERE p.id=$1 GROUP BY p.id`
	if r.Method == http.MethodPost {
		// Lock the profile before deleting context, matching Store.Save lock order.
		tx, err := db.BeginTx(r.Context(), nil)
		if err != nil {
			http.Error(w, "玩家记忆暂不可用", 503)
			return
		}
		defer tx.Rollback()
		var raw json.RawMessage
		err = tx.QueryRowContext(r.Context(), "UPDATE ai_player_profiles SET memory_epoch=memory_epoch+1,memories='[]' WHERE id=$1 RETURNING memories", id).Scan(&raw)
		if errors.Is(err, sql.ErrNoRows) {
			w.WriteHeader(404)
			return
		}
		if err == nil {
			_, err = tx.ExecContext(r.Context(), "DELETE FROM ai_player_agent_state WHERE profile_id=$1", id)
		}
		if err == nil {
			_, err = tx.ExecContext(r.Context(), "DELETE FROM ai_player_memories WHERE profile_id=$1", id)
		}
		if err == nil {
			err = tx.Commit()
		}
		if err != nil {
			http.Error(w, "玩家记忆暂不可用", 503)
			return
		}
		respond(w, raw)
		return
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
