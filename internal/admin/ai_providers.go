package admin

import (
	"context"
	"crypto/rand"
	"database/sql"
	"encoding/json"
	"errors"
	"net/http"
	"strings"
	"unicode"
	"unicode/utf8"
)

type modelProvider struct {
	BaseURL string   `json:"baseUrl"`
	Name    string   `json:"name"`
	Models  []string `json:"models"`
	HasKey  bool     `json:"hasKey"`
}

// Keep catalog changes and profile references serialized.
func lockModelCatalog(ctx context.Context, tx *sql.Tx) error {
	_, err := tx.ExecContext(ctx, "SELECT pg_advisory_xact_lock(40513062)")
	return err
}

func validCatalogModels(models []string) bool {
	if len(models) > 128 {
		return false
	}
	seen := map[string]bool{}
	for _, model := range models {
		if model == "" || len(model) > 256 || strings.TrimSpace(model) != model || strings.ContainsFunc(model, unicode.IsControl) || seen[model] {
			return false
		}
		seen[model] = true
	}
	return true
}

func catalogRemovedReference(ctx context.Context, tx *sql.Tx, baseURL, newModels string) (string, error) {
	var referenced string
	err := tx.QueryRowContext(ctx, `
		SELECT p.model_id FROM ai_player_profiles p JOIN ai_model_catalog c USING (base_url)
		WHERE p.model_source='catalog' AND p.base_url=$1 AND c.models ? p.model_id AND NOT ($2::jsonb ? p.model_id)
		UNION
		SELECT m.model_id FROM ai_player_model m JOIN ai_model_catalog c USING (base_url)
		WHERE m.base_url=$1 AND m.api_key=c.api_key AND c.models ? m.model_id AND NOT ($2::jsonb ? m.model_id)
		ORDER BY model_id LIMIT 1`, baseURL, newModels).Scan(&referenced)
	return referenced, err
}

func (a API) aiProviders(w http.ResponseWriter, r *http.Request, db *sql.DB) {
	ctx := r.Context()
	if r.Method == http.MethodGet {
		rows, err := db.QueryContext(ctx, `SELECT base_url,display_name,models,length(api_key)>0
			FROM ai_model_catalog ORDER BY COALESCE(NULLIF(display_name,''),base_url),base_url`)
		if err != nil {
			w.WriteHeader(503)
			return
		}
		defer rows.Close()
		list := []modelProvider{}
		for rows.Next() {
			var p modelProvider
			var models []byte
			if rows.Scan(&p.BaseURL, &p.Name, &models, &p.HasKey) != nil || json.Unmarshal(models, &p.Models) != nil {
				w.WriteHeader(503)
				return
			}
			list = append(list, p)
		}
		if rows.Err() != nil {
			w.WriteHeader(503)
			return
		}
		respond(w, list)
		return
	}
	var in struct {
		modelProvider
		Key      string `json:"api_key"`
		ClearKey bool   `json:"clearKey"`
		Existing bool   `json:"existing"`
	}
	if json.NewDecoder(r.Body).Decode(&in) != nil {
		w.WriteHeader(400)
		return
	}
	p := in.modelProvider
	p.BaseURL = strings.TrimRight(strings.TrimSpace(p.BaseURL), "/")
	p.Name = strings.TrimSpace(p.Name)
	if p.Name == "" || utf8.RuneCountInString(p.Name) > 80 || strings.ContainsFunc(p.Name, unicode.IsControl) ||
		len(p.BaseURL) > 2048 || !validModelBase(p.BaseURL) || !validCatalogModels(p.Models) ||
		len(in.Key) > 4096 || (in.ClearKey && in.Key != "") {
		http.Error(w, "请检查供应商名称、API 地址和模型列表，模型 ID 须唯一，最多 128 项", 400)
		return
	}
	if p.Models == nil {
		p.Models = []string{}
	}
	models, _ := json.Marshal(p.Models)
	tx, err := db.BeginTx(ctx, nil)
	if err != nil {
		w.WriteHeader(503)
		return
	}
	defer tx.Rollback()
	if lockModelCatalog(ctx, tx) != nil {
		w.WriteHeader(503)
		return
	}
	previous := []byte{}
	err = tx.QueryRowContext(ctx, "SELECT api_key FROM ai_model_catalog WHERE base_url=$1", p.BaseURL).Scan(&previous)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		w.WriteHeader(503)
		return
	}
	if (err == nil) != in.Existing {
		http.Error(w, "此 API 地址的供应商已变化，请刷新列表后再编辑", 409)
		return
	}
	if in.Existing {
		referenced, err := catalogRemovedReference(ctx, tx, p.BaseURL, string(models))
		if err == nil {
			http.Error(w, "模型仍被玩家档案或默认设置引用，请先更换引用："+referenced, 409)
			return
		}
		if !errors.Is(err, sql.ErrNoRows) {
			w.WriteHeader(503)
			return
		}
	}
	encrypted := previous
	if in.ClearKey {
		encrypted = []byte{}
	}
	if in.Key != "" {
		gcm := a.modelCipher()
		nonce := make([]byte, gcm.NonceSize())
		if _, err := rand.Read(nonce); err != nil {
			w.WriteHeader(500)
			return
		}
		encrypted = gcm.Seal(nonce, nonce, []byte(in.Key), []byte(p.BaseURL))
	}
	_, err = tx.ExecContext(ctx, `INSERT INTO ai_model_catalog(base_url,display_name,api_key,models) VALUES($1,$2,$3,$4::jsonb)
		ON CONFLICT(base_url) DO UPDATE SET display_name=excluded.display_name,api_key=excluded.api_key,models=excluded.models`,
		p.BaseURL, p.Name, encrypted, string(models))
	if err == nil && in.Existing {
		_, err = tx.ExecContext(ctx, `UPDATE ai_player_model SET api_key=$2
			WHERE base_url=$1 AND api_key=$3 AND $4::jsonb ? model_id`, p.BaseURL, encrypted, previous, string(models))
	}
	if err != nil || tx.Commit() != nil {
		w.WriteHeader(503)
		return
	}
	p.HasKey = len(encrypted) > 0
	respond(w, p)
}
