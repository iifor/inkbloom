package admin

import (
	"crypto/rand"
	"database/sql"
	"encoding/json"
	"errors"
	"net/http"
	"slices"
	"strings"
)

// Catalog credentials are shared by the models at one endpoint. A selection
// atomically installs the model and its matching credential for the game loop.
func (a API) aiCatalog(w http.ResponseWriter, r *http.Request, db *sql.DB, path string) {
	ctx := r.Context()
	if path == "ai-player/catalog" && r.Method == "GET" {
		rows, err := db.QueryContext(ctx, `SELECT base_url,display_name,jsonb_array_elements_text(models)
			FROM ai_model_catalog ORDER BY COALESCE(NULLIF(display_name,''),base_url),base_url`)
		if err != nil {
			w.WriteHeader(503)
			return
		}
		defer rows.Close()
		type choice struct {
			modelConfig
			Provider string `json:"provider"`
		}
		result := []choice{}
		for rows.Next() {
			var m choice
			if rows.Scan(&m.BaseURL, &m.Provider, &m.Model) != nil {
				w.WriteHeader(503)
				return
			}
			result = append(result, m)
		}
		if rows.Err() != nil {
			w.WriteHeader(503)
			return
		}
		respond(w, result)
		return
	}
	if r.Method != "POST" {
		w.WriteHeader(405)
		return
	}
	var in struct {
		modelConfig
		Models []string `json:"models"`
	}
	if json.NewDecoder(r.Body).Decode(&in) != nil {
		w.WriteHeader(400)
		return
	}
	in.BaseURL = strings.TrimRight(strings.TrimSpace(in.BaseURL), "/")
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
	if path == "ai-player/catalog" {
		if !validModelBase(in.BaseURL) || !validCatalogModels(in.Models) || !slices.Contains(in.Models, in.Model) {
			w.WriteHeader(400)
			return
		}
		enc := []byte{}
		if in.Key != "" {
			gcm := a.modelCipher()
			nonce := make([]byte, gcm.NonceSize())
			if _, err := rand.Read(nonce); err != nil {
				w.WriteHeader(500)
				return
			}
			enc = gcm.Seal(nonce, nonce, []byte(in.Key), []byte(in.BaseURL))
		}
		ids, _ := json.Marshal(in.Models)
		referenced, refErr := catalogRemovedReference(ctx, tx, in.BaseURL, string(ids))
		if refErr == nil {
			http.Error(w, "模型仍被玩家档案或默认设置引用："+referenced, 409)
			return
		}
		if !errors.Is(refErr, sql.ErrNoRows) {
			w.WriteHeader(503)
			return
		}
		_, err = tx.ExecContext(ctx, `INSERT INTO ai_model_catalog(base_url,api_key,models) VALUES ($1,$2,$3::jsonb) ON CONFLICT(base_url) DO UPDATE SET api_key=excluded.api_key, models=excluded.models`, in.BaseURL, enc, string(ids))
		if err != nil {
			w.WriteHeader(503)
			return
		}
		// Keep the current selection when refreshing an existing catalog.
		_, err = tx.ExecContext(ctx, `INSERT INTO ai_player_model VALUES(true,$1,$2,$3) ON CONFLICT(singleton) DO UPDATE SET
			api_key=excluded.api_key, model_id=CASE WHEN $4::jsonb ? ai_player_model.model_id THEN ai_player_model.model_id ELSE excluded.model_id END
			WHERE ai_player_model.base_url=excluded.base_url`, in.BaseURL, in.Model, enc, string(ids))
	} else {
		var result sql.Result
		result, err = tx.ExecContext(ctx, `INSERT INTO ai_player_model SELECT true,base_url,$2,api_key FROM ai_model_catalog WHERE base_url=$1 AND models ? $2
			ON CONFLICT(singleton) DO UPDATE SET base_url=excluded.base_url,model_id=excluded.model_id,api_key=excluded.api_key`, in.BaseURL, in.Model)
		if err == nil {
			if count, _ := result.RowsAffected(); count == 0 {
				w.WriteHeader(404)
				return
			}
		}
	}
	if err != nil || tx.Commit() != nil {
		w.WriteHeader(503)
		return
	}
	w.WriteHeader(204)
}
