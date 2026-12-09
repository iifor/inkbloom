package admin

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/json"
	"errors"
	"inkbloom/internal/multiplayer"
	"inkbloom/internal/playeragent"
	"io"
	"net/http"
	"net/url"
	"regexp"
	"strings"
	"sync"
	"time"
)

type playerAPI struct {
	admin API
	mu    sync.Mutex
	uses  map[string]playerUse
	busy  int
}

type playerUse struct {
	token    [32]byte
	site     publicAIProfile
	inFlight bool
	last     time.Time
}

func NewPlayerAPI(admin API) http.Handler {
	return &playerAPI{admin: admin, uses: make(map[string]playerUse)}
}

var aiPlayerToken = regexp.MustCompile(`^[a-zA-Z0-9_-]{8,64}$`)

func (a *playerAPI) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	path := strings.TrimPrefix(r.URL.Path, "/api/ai-players/v1/")
	switch path {
	case "profiles":
		if r.Method != http.MethodGet {
			w.WriteHeader(405)
			return
		}
	case "decide", "invite":
		if r.Method != http.MethodPost {
			w.WriteHeader(405)
			return
		}
		if origin := r.Header.Get("Origin"); origin != "" {
			u, err := url.Parse(origin)
			if err != nil || !strings.EqualFold(u.Host, r.Host) {
				w.WriteHeader(403)
				return
			}
		}
		if r.Header.Get("Sec-Fetch-Site") == "cross-site" || r.Header.Get("Content-Type") != "application/json" {
			w.WriteHeader(403)
			return
		}
	default:
		http.NotFound(w, r)
		return
	}
	db := a.admin.DB()
	if db == nil {
		http.Error(w, "AI 玩家服务暂不可用", 503)
		return
	}
	if path == "profiles" {
		listPlayerProfiles(w, r, db)
	} else if path == "invite" {
		a.invite(w, r, db)
	} else {
		a.decide(w, r, db)
	}
}

func listPlayerProfiles(w http.ResponseWriter, r *http.Request, db *sql.DB) {
	ctx, cancel := context.WithTimeout(r.Context(), 4*time.Second)
	defer cancel()
	rows, err := db.QueryContext(ctx, `SELECT id,nickname,room FROM ai_player_profiles WHERE enabled ORDER BY nickname,id`)
	if err != nil {
		http.Error(w, "暂时无法加载 AI 玩家", 503)
		return
	}
	defer rows.Close()
	profiles := []publicAIProfile{}
	for rows.Next() {
		var p publicAIProfile
		if rows.Scan(&p.ID, &p.Nickname, &p.Room) != nil {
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
}

func (a *playerAPI) decide(w http.ResponseWriter, r *http.Request, db *sql.DB) {
	var in struct {
		ID          string          `json:"id"`
		Room        *string         `json:"room,omitempty"`
		Token       string          `json:"token"`
		Observation json.RawMessage `json:"observation"`
		Invitation  string          `json:"invitation,omitempty"`
	}
	d := json.NewDecoder(http.MaxBytesReader(w, r.Body, 24<<10))
	d.DisallowUnknownFields()
	if d.Decode(&in) != nil || d.Decode(new(json.RawMessage)) != io.EOF || !aiProfileID.MatchString(in.ID) || !aiPlayerToken.MatchString(in.Token) || len(in.Observation) == 0 || len(in.Observation) > 16384 || in.Observation[0] != '{' {
		http.Error(w, "无效的 AI 玩家决策请求", 400)
		return
	}
	if in.Room != nil && *in.Room != "" && !aiRoomCode.MatchString(*in.Room) {
		http.Error(w, "无效的房间号", 400)
		return
	}
	var live *multiplayer.Server
	if a.admin.Live != nil {
		live = a.admin.Live()
	}
	if live == nil {
		http.Error(w, "联机服务暂不可用", 503)
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 4*time.Second)
	defer cancel()
	p := aiProfile{publicAIProfile: publicAIProfile{ID: in.ID}}
	var encrypted, memoryJSON, promptIDs []byte
	var epoch int64
	err := db.QueryRowContext(ctx, `SELECT nickname,room,goal,model_source,base_url,model_id,api_key,memories,memory_epoch,array_to_json(prompt_ids) FROM ai_player_profiles WHERE id=$1 AND enabled`, in.ID).
		Scan(&p.Nickname, &p.Room, &p.Goal, &p.Source, &p.BaseURL, &p.Model, &encrypted, &memoryJSON, &epoch, &promptIDs)
	if errors.Is(err, sql.ErrNoRows) {
		http.Error(w, "该 AI 玩家已停用或不存在，请返回名单重新选择", 404)
		return
	}
	if err != nil || json.Unmarshal(promptIDs, &p.PromptIDs) != nil {
		http.Error(w, "暂时无法读取 AI 玩家", 503)
		return
	}
	// Override only this session's destination; claim verifies the live identity there.
	if in.Room != nil {
		p.Room = *in.Room
	}
	world, status := a.claim(live, p.publicAIProfile, sha256.Sum256([]byte(in.Token)))
	switch status {
	case 403:
		http.Error(w, "请先使用选中的 AI 玩家进入联机世界", status)
		return
	case 409:
		http.Error(w, "该 AI 玩家正在其他页面运行", status)
		return
	case 429:
		http.Error(w, "AI 决策请求过于频繁", status)
		return
	}
	defer a.release(in.ID)
	if len(in.Invitation) > 4096 {
		http.Error(w, "邀请凭证无效", 400)
		return
	}
	party := ""
	if in.Invitation != "" {
		var valid bool
		party, valid = a.admin.invitation(in.Invitation, p.ID, world)
		if !valid {
			http.Error(w, "邀请已失效，请重新邀请这位 AI", 403)
			return
		}
	}
	live.BindAI(p.Room, p.Nickname, sha256.Sum256([]byte(in.Token)), p.ID, party)
	m, encrypted, err := profileModel(ctx, db, p, encrypted)
	if err != nil || a.admin.openModelKey(&m, encrypted) != nil {
		http.Error(w, "该 AI 玩家的模型配置暂不可用", 409)
		return
	}
	var observation struct {
		Scene string `json:"scene"`
	}
	if json.Unmarshal(in.Observation, &observation) != nil {
		http.Error(w, "无法解析玩家观察", 400)
		return
	}
	notes, err := playeragent.Recall(memoryJSON, world, observation.Scene)
	if err != nil {
		http.Error(w, "无法读取玩家记忆", 503)
		return
	}
	cancel()
	a.admin.aiDecision(w, r, db, m, aiDecisionInput{Observation: in.Observation, Goal: p.Goal, Nickname: p.Nickname, Room: p.Room, worldID: world, profileID: p.ID, memoryEpoch: epoch, memories: notes, promptIDs: p.PromptIDs, social: party != ""}, false)
}

func (a *playerAPI) claim(live *multiplayer.Server, profile publicAIProfile, token [32]byte) (string, int) {
	a.mu.Lock()
	defer a.mu.Unlock()
	world := live.PlayerWorld(profile.Room, profile.Nickname, token)
	if world == "" {
		return "", 403
	}
	use, exists := a.uses[profile.ID]
	if exists && use.token != token && live.PlayerWorld(use.site.Room, use.site.Nickname, use.token) != "" {
		return "", 409
	}
	now := time.Now()
	if use.inFlight || now.Sub(use.last) < 750*time.Millisecond || a.busy >= 4 {
		return "", 429
	}
	a.uses[profile.ID] = playerUse{token: token, site: profile, inFlight: true, last: now}
	a.busy++
	return world, 0
}

func (a *playerAPI) release(id string) {
	a.mu.Lock()
	defer a.mu.Unlock()
	use := a.uses[id]
	use.inFlight = false
	a.uses[id] = use
	a.busy--
}
