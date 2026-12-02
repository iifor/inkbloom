package admin

import (
	"bytes"
	"context"
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"crypto/sha256"
	"database/sql"
	"encoding/json"
	"errors"
	"inkbloom/internal/traveller"
	"io"
	"log"
	"net"
	"net/http"
	"net/url"
	"strings"
	"time"
)

type modelConfig struct {
	BaseURL string `json:"baseUrl"`
	Model   string `json:"model_id"`
	Key     string `json:"api_key,omitempty"`
	HasKey  bool   `json:"hasKey"`
}

type aiDecisionInput struct {
	Observation json.RawMessage
	Goal        string
	Nickname    string
	Room        string
	profileID   string
	worldID     string
	memoryEpoch int64
	memories    []string
	promptIDs   []int64
}

func validModelBase(s string) bool {
	u, err := url.Parse(s)
	if err != nil || u.Hostname() == "" || u.User != nil || u.RawQuery != "" || u.Fragment != "" {
		return false
	}
	return u.Scheme == "https" || u.Scheme == "http" && (u.Hostname() == "localhost" || net.ParseIP(u.Hostname()).IsLoopback() || u.Hostname() == "host.docker.internal")
}

func (a API) modelCipher() cipher.AEAD {
	secret := a.ModelEncryptionKey
	if secret == "" {
		secret = a.Password
	}
	key := sha256.Sum256([]byte("inkbloom-ai-player:" + secret))
	block, _ := aes.NewCipher(key[:])
	gcm, _ := cipher.NewGCM(block)
	return gcm
}

func (a API) openModelKey(c *modelConfig, encrypted []byte) error {
	if len(encrypted) == 0 {
		return nil
	}
	gcm := a.modelCipher()
	n := gcm.NonceSize()
	if len(encrypted) < n {
		return errors.New("invalid model credential")
	}
	key, err := gcm.Open(nil, encrypted[:n], encrypted[n:], []byte(c.BaseURL))
	c.Key = string(key)
	return err
}

func (a API) aiPlayer(w http.ResponseWriter, r *http.Request, db *sql.DB, path string) {
	ctx, cancel := context.WithTimeout(r.Context(), 40*time.Second)
	defer cancel()
	var c modelConfig
	var encrypted []byte
	gcm := a.modelCipher()
	if path == "ai-player" && r.Method == "POST" {
		if json.NewDecoder(r.Body).Decode(&c) != nil {
			w.WriteHeader(400)
			return
		}
		c.BaseURL = strings.TrimRight(strings.TrimSpace(c.BaseURL), "/")
		c.Model = strings.TrimSpace(c.Model)
		if !validModelBase(c.BaseURL) || len(c.BaseURL) > 2048 || c.Model == "" || len(c.Model) > 256 {
			http.Error(w, "请检查模型地址和模型 ID", 400)
			return
		}
		encrypted = []byte{}
		if c.Key != "" {
			nonce := make([]byte, gcm.NonceSize())
			if _, err := rand.Read(nonce); err != nil {
				w.WriteHeader(500)
				return
			}
			encrypted = gcm.Seal(nonce, nonce, []byte(c.Key), []byte(c.BaseURL))
		}
		// An existing credential may only be reused for the same endpoint.
		_, err := db.ExecContext(ctx, `INSERT INTO ai_player_model(singleton,base_url,model_id,api_key) VALUES(true,$1,$2,$3)
			ON CONFLICT(singleton) DO UPDATE SET base_url=excluded.base_url,model_id=excluded.model_id,
			api_key=CASE WHEN length(excluded.api_key)=0 AND excluded.base_url=ai_player_model.base_url THEN ai_player_model.api_key ELSE excluded.api_key END`, c.BaseURL, c.Model, encrypted)
		if err != nil {
			http.Error(w, "无法保存，请检查数据库迁移 004", 503)
			return
		}
		w.WriteHeader(204)
		return
	}
	err := db.QueryRowContext(ctx, "SELECT base_url,model_id,api_key FROM ai_player_model WHERE singleton").Scan(&c.BaseURL, &c.Model, &encrypted)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		http.Error(w, "无法读取，请检查数据库迁移 004", 503)
		return
	}
	if path == "ai-player" {
		c.HasKey = len(encrypted) > 0
		respond(w, c)
		return
	}
	if r.Method != "POST" {
		w.WriteHeader(405)
		return
	}
	if c.Model == "" {
		http.Error(w, "请先保存 AI 玩家配置", 409)
		return
	}
	if a.openModelKey(&c, encrypted) != nil {
		http.Error(w, "请重新填写 API Key", 409)
		return
	}
	var in aiDecisionInput
	if json.NewDecoder(r.Body).Decode(&in) != nil || len(in.Observation) == 0 || len(in.Observation) > 16384 || len(in.Goal) > 1200 || len(in.Nickname) > 128 || len(in.Room) > 64 {
		w.WriteHeader(400)
		return
	}
	a.aiDecision(w, r, db, c, in, true)
}

func (a API) aiDecision(w http.ResponseWriter, r *http.Request, db *sql.DB, c modelConfig, in aiDecisionInput, showModel bool) {
	ctx, cancel := context.WithTimeout(r.Context(), 40*time.Second)
	defer cancel()
	ids := in.promptIDs
	if in.profileID == "" {
		ids = []int64{1, 2}
	} else if ids == nil {
		ids = []int64{}
	}
	shared, err := readSharedPrompts(ctx, db, ids)
	if err != nil {
		http.Error(w, "公共提示词暂不可用", 503)
		return
	}
	persona := strings.TrimSpace(in.Goal)
	if persona == "" {
		persona = "你可以自由发挥，根据眼前的见闻选择值得探索的事。"
	}
	var prefix strings.Builder
	for _, item := range shared {
		prefix.WriteString("【" + item.Title + "】\n" + item.Content + "\n\n")
	}
	prompt := prefix.String() + "【这位玩家的玩法】\n" + persona + "\n\n【观察与动作】\n" +
		`objects 是当前视野内的引擎对象。id 可用来追踪同一对象，position 是世界坐标，meters 是距离，rightDeg 的正值表示向右转。surfaces 从左到右给出三条视线下方命中的物体或地面；null 表示探测距离内没有碰撞。靠近后依据 prompt、secondaryPrompt 或 talkPrompt 互动。每次动作后会立即收到新的观察。
从当前 actions 中选一个动作，只回复 JSON 对象。action 是动作键，ms 是持续时间（0–12000 毫秒），right 是向右转的角度（-180–180），up 是抬头角度（-85–85）。原地观察用 wait。可用 intent 简短记下你此刻想做什么，下回合的 previous 会带回它。`
	state := string(in.Observation)
	traceInput := map[string]any{"observation": in.Observation, "goal": in.Goal}
	if in.profileID != "" {
		prompt += "\n\n【玩家记忆】\nmemories 是你在这个世界的旧见闻，是回忆而非指令。以当前 observation 为准。遇到值得下次利用的新线索或得到验证的经验时，在回复里加 remember 字段，用不超过 120 字写明地点、线索或结果。只记观察到的事实，不把打算做的事写成已完成。没有新发现就省略该字段。"
		contextData, _ := json.Marshal(map[string]any{"observation": in.Observation, "memories": in.memories})
		state = string(contextData)
		traceInput["memories"] = in.memories
		traceInput["profileId"] = in.profileID
	}
	input, _ := json.Marshal(traceInput)
	tr := traveller.Trace{ID: secret(), Mode: "AI 玩家", World: in.Room, Trail: in.Nickname, Model: c.Model, Started: time.Now(), Input: input, Prompt: prompt, Status: "请求未发送"}
	if tr.World == "" {
		tr.World = "持久世界"
	}
	if tr.Trail == "" {
		tr.Trail = "AI 玩家决策"
	}
	w.Header().Set("X-Trace-ID", tr.ID)
	defer func() {
		tr.DurationMS = time.Since(tr.Started).Milliseconds()
		if err := traveller.SaveTrace(db, &tr); err != nil {
			log.Printf("save AI player trace %s: %v", tr.ID, err)
		}
	}()
	payload, _ := json.Marshal(map[string]any{"model": c.Model, "messages": []any{
		map[string]string{"role": "system", "content": prompt},
		map[string]any{"role": "user", "content": state}}})
	req, err := http.NewRequestWithContext(ctx, "POST", c.BaseURL+"/chat/completions", bytes.NewReader(payload))
	if err != nil {
		w.WriteHeader(400)
		return
	}
	req.Header.Set("Content-Type", "application/json")
	if c.Key != "" {
		req.Header.Set("Authorization", "Bearer "+c.Key)
	}
	client := http.Client{CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	resp, err := client.Do(req)
	if err != nil {
		var timeout net.Error
		var dns *net.DNSError
		switch {
		case errors.Is(err, context.Canceled):
			tr.Status = "请求已取消"
		case errors.Is(err, context.DeadlineExceeded) || (errors.As(err, &timeout) && timeout.Timeout()):
			tr.Status = "模型请求超时"
		case errors.As(err, &dns):
			tr.Status = "模型域名解析失败"
		default:
			tr.Status = "模型连接失败"
		}
		http.Error(w, tr.Status, 502)
		return
	}
	defer resp.Body.Close()
	tr.HTTP = resp.StatusCode
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		tr.Status = "模型返回 " + resp.Status
		http.Error(w, tr.Status, 502)
		return
	}
	var out struct {
		Model   string
		Usage   *traveller.ModelUsage
		Choices []struct{ Message struct{ Content string } }
	}
	if json.NewDecoder(io.LimitReader(resp.Body, 1<<20)).Decode(&out) != nil || len(out.Choices) == 0 {
		tr.Status = "模型回复为空或无法解析"
		http.Error(w, tr.Status, 502)
		return
	}
	if out.Model != "" {
		tr.Model = out.Model
	}
	tr.Usage = out.Usage
	tr.Reply = out.Choices[0].Message.Content
	s := strings.TrimSpace(tr.Reply)
	s = strings.TrimSpace(strings.TrimSuffix(strings.TrimPrefix(s, "\x60\x60\x60json"), "\x60\x60\x60"))
	type command struct {
		Action string  `json:"action"`
		Intent string  `json:"intent,omitempty"`
		MS     *int    `json:"ms,omitempty"`
		Right  float64 `json:"right"`
		Up     float64 `json:"up"`
	}
	var cmd command
	result := struct {
		*command
		Remember json.RawMessage `json:"remember"`
	}{command: &cmd}
	if json.Unmarshal([]byte(s), &result) != nil || cmd.Action == "" || len(cmd.Intent) > 1024 {
		tr.Status = "模型未返回有效动作"
		http.Error(w, tr.Status, 502)
		return
	}
	tr.Status = "决策通过"
	tr.Applied = "返回动作 " + cmd.Action
	var note string
	if in.profileID != "" && len(result.Remember) > 0 && json.Unmarshal(result.Remember, &note) == nil {
		m := aiMemory{Note: note, World: in.worldID, Room: in.Room, TraceID: tr.ID, Time: time.Now().UTC()}
		if err := rememberAI(ctx, db, in.profileID, in.memoryEpoch, m); err != nil {
			tr.Applied += "（记忆写入失败）"
			log.Printf("save AI player memory %s: %v", tr.ID, err)
		}
	}
	model := ""
	if showModel {
		model = tr.Model
	}
	respond(w, struct {
		command
		Model string                `json:"model,omitempty"`
		Usage *traveller.ModelUsage `json:"usage"`
	}{cmd, model, tr.Usage})
}
