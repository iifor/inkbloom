package admin

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"net/http"
	"strings"
	"unicode/utf8"
)

type sharedPrompt struct {
	ID      int64  `json:"id"`
	Title   string `json:"title"`
	Content string `json:"content"`
}

func readSharedPrompts(ctx context.Context, db *sql.DB, ids []int64) ([]sharedPrompt, error) {
	rows, err := db.QueryContext(ctx, `SELECT id,title,content FROM ai_shared_prompts
		WHERE $1::bigint[] IS NULL OR id=ANY($1) ORDER BY id`, ids)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	items := []sharedPrompt{}
	for rows.Next() {
		var p sharedPrompt
		if err := rows.Scan(&p.ID, &p.Title, &p.Content); err != nil {
			return nil, err
		}
		items = append(items, p)
	}
	return items, rows.Err()
}

func aiSharedPrompts(w http.ResponseWriter, r *http.Request, db *sql.DB) {
	ctx := r.Context()
	if r.Method == http.MethodGet {
		items, err := readSharedPrompts(ctx, db, nil)
		if err != nil {
			http.Error(w, "无法读取公共提示词", 503)
			return
		}
		respond(w, items)
		return
	}
	var p sharedPrompt
	if json.NewDecoder(r.Body).Decode(&p) != nil {
		w.WriteHeader(400)
		return
	}
	p.Title, p.Content = strings.TrimSpace(p.Title), strings.TrimSpace(p.Content)
	if p.ID < 0 || p.Title == "" || utf8.RuneCountInString(p.Title) > 80 || p.Content == "" || utf8.RuneCountInString(p.Content) > 2000 {
		http.Error(w, "请填写名称和正文，名称最多 80 字，正文最多 2000 字", 400)
		return
	}
	var err error
	if p.ID == 0 {
		err = db.QueryRowContext(ctx, "INSERT INTO ai_shared_prompts(title,content) VALUES($1,$2) RETURNING id", p.Title, p.Content).Scan(&p.ID)
	} else {
		err = db.QueryRowContext(ctx, "UPDATE ai_shared_prompts SET title=$1,content=$2 WHERE id=$3 RETURNING id", p.Title, p.Content, p.ID).Scan(&p.ID)
	}
	switch {
	case errors.Is(err, sql.ErrNoRows):
		http.Error(w, "公共提示词已不存在", 404)
	case err != nil:
		http.Error(w, "无法保存公共提示词", 503)
	default:
		respond(w, p)
	}
}

func deleteSharedPrompt(w http.ResponseWriter, r *http.Request, db *sql.DB) {
	if r.Method != http.MethodPost {
		w.WriteHeader(405)
		return
	}
	var in struct{ ID int64 }
	if json.NewDecoder(r.Body).Decode(&in) != nil || in.ID <= 0 {
		w.WriteHeader(400)
		return
	}
	ctx := r.Context()
	tx, err := db.BeginTx(ctx, nil)
	if err != nil {
		http.Error(w, "无法删除公共提示词", 503)
		return
	}
	defer tx.Rollback()
	var id int64
	err = tx.QueryRowContext(ctx, "DELETE FROM ai_shared_prompts WHERE id=$1 RETURNING id", in.ID).Scan(&id)
	if errors.Is(err, sql.ErrNoRows) {
		http.Error(w, "公共提示词已不存在，请刷新列表", 404)
		return
	}
	if err != nil {
		http.Error(w, "无法删除公共提示词", 503)
		return
	}
	// Run cleanup after the delete has taken its row lock so that profiles
	// committed while the delete waited are visible to the update.
	result, err := tx.ExecContext(ctx, "UPDATE ai_player_profiles SET prompt_ids=array_remove(prompt_ids,$1) WHERE prompt_ids @> ARRAY[$1]::bigint[]", id)
	if err != nil {
		http.Error(w, "无法清理玩家引用", 503)
		return
	}
	count, err := result.RowsAffected()
	if err != nil || tx.Commit() != nil {
		http.Error(w, "无法删除公共提示词", 503)
		return
	}
	respond(w, map[string]int64{"removedReferences": count})
}
