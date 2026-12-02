package admin

import (
	"context"
	"crypto/rand"
	"database/sql"
	"encoding/json"
	"errors"
	"net/http"
	"regexp"
	"strings"
	"unicode"
	"unicode/utf8"
)

type publicAIProfile struct {
	ID       string `json:"id"`
	Nickname string `json:"nickname"`
	Room     string `json:"room"`
}

type aiProfile struct {
	publicAIProfile
	Goal      string  `json:"goal"`
	Enabled   bool    `json:"enabled"`
	Source    string  `json:"source"`
	BaseURL   string  `json:"baseUrl"`
	Model     string  `json:"model_id"`
	HasKey    bool    `json:"hasKey"`
	PromptIDs []int64 `json:"promptIds"`
}

var aiRoomCode = regexp.MustCompile(`^[A-F0-9]{6}$`)
var aiProfileID = regexp.MustCompile(`^[a-f0-9]{64}$`)

func (a API) aiProfiles(w http.ResponseWriter, r *http.Request, db *sql.DB) {
	ctx := r.Context()
	if r.Method == http.MethodGet {
		rows, err := db.QueryContext(ctx, `SELECT id,nickname,room,goal,enabled,model_source,base_url,model_id,length(api_key)>0,array_to_json(prompt_ids)
			FROM ai_player_profiles ORDER BY enabled DESC,nickname,id`)
		if err != nil {
			http.Error(w, "无法读取 AI 玩家名单", 503)
			return
		}
		defer rows.Close()
		profiles := []aiProfile{}
		for rows.Next() {
			var p aiProfile
			var ids []byte
			if rows.Scan(&p.ID, &p.Nickname, &p.Room, &p.Goal, &p.Enabled, &p.Source, &p.BaseURL, &p.Model, &p.HasKey, &ids) != nil || json.Unmarshal(ids, &p.PromptIDs) != nil {
				w.WriteHeader(503)
				return
			}
			profiles = append(profiles, p)
		}
		if rows.Err() != nil {
			w.WriteHeader(503)
			return
		}
		respond(w, profiles)
		return
	}

	var in struct {
		aiProfile
		Key string `json:"api_key"`
	}
	if json.NewDecoder(r.Body).Decode(&in) != nil {
		w.WriteHeader(400)
		return
	}
	p := in.aiProfile
	p.Nickname = strings.TrimFunc(p.Nickname, func(r rune) bool { return unicode.IsSpace(r) || r == '\uFEFF' })
	p.Goal = strings.TrimSpace(p.Goal)
	p.Room = strings.ToUpper(strings.TrimSpace(p.Room))
	p.BaseURL = strings.TrimRight(strings.TrimSpace(p.BaseURL), "/")
	p.Model = strings.TrimSpace(p.Model)
	if utf8.RuneCountInString(p.Goal) > 2000 {
		http.Error(w, "个性提示词最多 2000 字", 400)
		return
	}
	if p.Nickname == "" || utf8.RuneCountInString(p.Nickname) > 12 || strings.ContainsFunc(p.Nickname, unicode.IsControl) || (p.Room != "" && !aiRoomCode.MatchString(p.Room)) || (p.ID != "" && !aiProfileID.MatchString(p.ID)) {
		http.Error(w, "请检查玩家昵称和房间号", 400)
		return
	}
	if p.Source == "default" {
		p.BaseURL, p.Model = "", ""
	} else if (p.Source != "catalog" && p.Source != "custom") || len(p.BaseURL) > 2048 || !validModelBase(p.BaseURL) || p.Model == "" || len(p.Model) > 256 || len(in.Key) > 4096 {
		http.Error(w, "请检查模型地址和模型 ID", 400)
		return
	}
	encrypted := []byte{}
	tx, err := db.BeginTx(ctx, nil)
	if err != nil {
		w.WriteHeader(503)
		return
	}
	defer tx.Rollback()
	if p.PromptIDs != nil {
		var count int
		err := tx.QueryRowContext(ctx, `SELECT count(*) FROM (
			SELECT id FROM ai_shared_prompts WHERE id=ANY($1::bigint[]) ORDER BY id FOR KEY SHARE
		) selected`, p.PromptIDs).Scan(&count)
		if err != nil {
			http.Error(w, "无法验证公共提示词", 503)
			return
		}
		if count != len(p.PromptIDs) {
			http.Error(w, "公共提示词包含重复或已删除的项目，请刷新列表后重试", 400)
			return
		}
	}
	if p.Source == "catalog" && lockModelCatalog(ctx, tx) != nil {
		w.WriteHeader(503)
		return
	}
	if p.Enabled && p.Source != "custom" {
		if _, _, err := profileModel(ctx, tx, p, nil); err != nil {
			if errors.Is(err, sql.ErrNoRows) {
				http.Error(w, "所选模型不可用，请重新选择", 400)
			} else {
				w.WriteHeader(503)
			}
			return
		}
	}
	if p.Source == "custom" && in.Key != "" {
		gcm := a.modelCipher()
		nonce := make([]byte, gcm.NonceSize())
		if _, err := rand.Read(nonce); err != nil {
			w.WriteHeader(500)
			return
		}
		encrypted = gcm.Seal(nonce, nonce, []byte(in.Key), []byte(p.BaseURL))
	}
	var promptIDs []byte
	if p.ID == "" {
		p.ID = secret()
		err = tx.QueryRowContext(ctx, `INSERT INTO ai_player_profiles(id,nickname,room,goal,enabled,model_source,base_url,model_id,api_key,prompt_ids)
			VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,COALESCE($10::bigint[],'{}')) RETURNING length(api_key)>0,array_to_json(prompt_ids)`,
			p.ID, p.Nickname, p.Room, p.Goal, p.Enabled, p.Source, p.BaseURL, p.Model, encrypted, p.PromptIDs).Scan(&p.HasKey, &promptIDs)
	} else {
		err = tx.QueryRowContext(ctx, `UPDATE ai_player_profiles SET nickname=$2,room=$3,goal=$4,enabled=$5,model_source=$6,base_url=$7,model_id=$8,
			api_key=CASE WHEN length($9::bytea)=0 AND $6='custom' AND model_source=$6 AND base_url=$7 THEN api_key ELSE $9 END,
			prompt_ids=COALESCE($10::bigint[],prompt_ids)
			WHERE id=$1 RETURNING length(api_key)>0,array_to_json(prompt_ids)`,
			p.ID, p.Nickname, p.Room, p.Goal, p.Enabled, p.Source, p.BaseURL, p.Model, encrypted, p.PromptIDs).Scan(&p.HasKey, &promptIDs)
	}
	if err == nil {
		err = json.Unmarshal(promptIDs, &p.PromptIDs)
	}
	if err == nil {
		err = tx.Commit()
	}
	var sqlError interface{ SQLState() string }
	switch {
	case errors.Is(err, sql.ErrNoRows):
		http.Error(w, "AI 玩家已不存在", 404)
	case errors.As(err, &sqlError) && sqlError.SQLState() == "23505":
		http.Error(w, "该世界或房间已配置同昵称的 AI 玩家", 409)
	case err != nil:
		http.Error(w, "无法保存 AI 玩家", 503)
	default:
		respond(w, p)
	}
}

func profileModel(ctx context.Context, db interface {
	QueryRowContext(context.Context, string, ...any) *sql.Row
}, p aiProfile, encrypted []byte) (modelConfig, []byte, error) {
	m := modelConfig{BaseURL: p.BaseURL, Model: p.Model}
	var err error
	switch p.Source {
	case "default":
		err = db.QueryRowContext(ctx, "SELECT base_url,model_id,api_key FROM ai_player_model WHERE singleton").Scan(&m.BaseURL, &m.Model, &encrypted)
	case "catalog":
		err = db.QueryRowContext(ctx, "SELECT api_key FROM ai_model_catalog WHERE base_url=$1 AND models ? $2", p.BaseURL, p.Model).Scan(&encrypted)
	}
	if err == nil && (m.Model == "" || !validModelBase(m.BaseURL)) {
		err = sql.ErrNoRows
	}
	return m, encrypted, err
}
