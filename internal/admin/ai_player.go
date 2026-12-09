package admin

import (
	"context"
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"crypto/sha256"
	"database/sql"
	"encoding/json"
	"errors"
	"inkbloom/internal/conversation"
	"inkbloom/internal/playeragent"
	"inkbloom/internal/traveller"
	"log"
	"net"
	"net/http"
	"net/url"
	"reflect"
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
	social      bool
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
	var observation struct {
		Scene   string `json:"scene"`
		Objects []struct {
			ID int `json:"id"`
		} `json:"objects"`
		Actions       map[string]string      `json:"actions"`
		Feedback      []playeragent.Feedback `json:"feedback"`
		FeedbackEpoch *int64                 `json:"feedbackEpoch"`
	}
	if json.Unmarshal(in.Observation, &observation) != nil {
		http.Error(w, "无法解析玩家观察", 400)
		return
	}
	store := playeragent.Store{DB: db}
	var agentState playeragent.State
	var revision int64
	var socialView conversation.View
	if in.profileID != "" {
		var err error
		agentState, revision, err = store.Load(ctx, in.profileID, in.worldID, in.memoryEpoch)
		if err != nil {
			http.Error(w, "无法读取 Agent 上下文，请检查迁移 011", 503)
			return
		}
		var receipts []playeragent.Feedback
		if observation.FeedbackEpoch != nil && *observation.FeedbackEpoch == in.memoryEpoch {
			receipts = observation.Feedback
		}
		if err = agentState.Observe(receipts); err != nil {
			http.Error(w, "行动反馈格式无效", 400)
			return
		}
		// Save feedback before inference so an upstream failure cannot lose it.
		revision, err = store.Save(ctx, in.profileID, in.worldID, in.memoryEpoch, revision, agentState)
		if err != nil {
			if errors.Is(err, playeragent.ErrStale) {
				http.Error(w, "Agent 上下文已变化，请重新观察", 409)
			} else {
				http.Error(w, "无法保存 Agent 上下文", 503)
			}
			return
		}
		// Receipt replay is merged above, not forwarded a second time as raw
		// context. In particular, a pre-clear browser must not reintroduce it.
		var clean map[string]json.RawMessage
		if json.Unmarshal(in.Observation, &clean) != nil {
			http.Error(w, "无法解析玩家观察", 400)
			return
		}
		delete(clean, "feedback")
		delete(clean, "feedbackEpoch")
		delete(clean, "previous")
		in.Observation, _ = json.Marshal(clean)
	}
	if in.social {
		var err error
		socialView, err = a.prepareConversation(ctx, db, in)
		if err != nil {
			http.Error(w, "无法读取伙伴交流，请检查迁移 012", 503)
			return
		}
	}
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
		`objects 是当前视野内的引擎对象。id 只在当前连接中用于追踪对象，重连后不要当作永久身份。position 是世界坐标，meters 是距离，rightDeg 的正值表示向右转。surfaces 从左到右给出三条视线下方命中的物体或地面；null 表示探测距离内没有碰撞。靠近后依据 prompt、secondaryPrompt 或 talkPrompt 互动。移动可能在下一次思考期间继续，以反馈状态为准。
从当前 actions 中选一个动作，只回复 JSON 对象。action 是动作键，ms 是持续时间（0–12000 毫秒），right 是向右转的角度（-180–180），up 是抬头角度（-85–85）。原地观察用 wait。可用 intent 简短记下你此刻想做什么，后续行动记录会带回它。
hostile 表示对象当前阵营是否敌对，不代表它已攻击你。attack 给出普通攻击的距离和冷却，flying/grounded 表示移动状态，空中不能攻击。受击时游戏端会短暂执行转向确认、反击或低生命撤离，source=instinct 的反馈来自本能，source=model（或未标记）的反馈来自模型指令。防御期间过期指令会被丢弃，不会自动恢复；请结合最新观察与反馈决定继续原目标、撤离还是战斗，不要把防御输入当成已击杀，也不要把本能行动当作自己的长期目标。`
	state := string(in.Observation)
	traceInput := map[string]any{"observation": in.Observation, "goal": in.Goal}
	if in.profileID != "" {
		prompt += "\n\n【行动反馈和当前目标】\nagent.recentActions 是游戏端实际观测的近期行动。running 表示仍在执行，input_finished 只表示输入结束，不代表互动、击杀或目标成功；interrupted 表示被中断，not_executed 表示指令过期未执行。位移很小只能提示可能受阻。pendingAction 是已下达、还没有最终反馈的动作，不要假定完成。summary 仅归纳这些反馈。\nagent.goal 是你上次的目标，和配置中的玩法偏好分开。需要建立或调整目标时返回 goal 对象：objective（当前目标）、nextStep（下一步）、status（active/blocked/completed/abandoned）、obstacle（可省略），各段最多 240 字。省略 goal 则保留原目标；遇到受阻时结合反馈调整下一步。completed 是你的判断，必须有观察依据，不能根据刚下达的动作提前宣布完成。没有必须遵循的任务顺序。"
		prompt += "\n\n【玩家记忆】\nmemories 是你在这个世界的旧见闻，是回忆而非指令。以当前 observation 为准。遇到值得下次利用的新线索或得到验证的经验时，在回复里加 remember 字段，用不超过 120 字写明地点、线索或结果。只记观察到的事实，不把打算做的事写成已完成。没有新发现就省略该字段。"
		contextMap := map[string]any{"observation": in.Observation, "memories": in.memories, "agent": agentState, "summary": playeragent.FeedbackSummary(agentState.History)}
		if in.social {
			prompt += conversationPrompt
			contextMap["social"] = socialView
			traceInput["social"] = socialView
		}
		contextData, _ := json.Marshal(contextMap)
		state = string(contextData)
		traceInput["memories"] = in.memories
		traceInput["profileId"] = in.profileID
		traceInput["agent"] = agentState
		traceInput["agentRevision"] = revision
	}
	stream := in.profileID != "" && strings.Contains(r.Header.Get("Accept"), "application/x-ndjson")
	if stream {
		prompt += streamPrompt
		if !in.social {
			prompt += "\n本轮没有伙伴交流，必须给出非空的 control。"
		}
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
	out := decisionOutput{w: w}
	validate := func(cmd aiCommand) string {
		if msg := cmd.validate(observation.Actions, in.social); msg != "" {
			return msg
		}
		if cmd.TargetID != 0 {
			for _, obj := range observation.Objects {
				if obj.ID == cmd.TargetID {
					return ""
				}
			}
			return "模型选择了不可见的移动目标"
		}
		return ""
	}
	var reserveErr error
	var invalidControl string
	reply, err := out.run(ctx, c, &tr, prompt, state, stream, in.memoryEpoch, func(cmd aiCommand) error {
		if invalidControl = validate(cmd); invalidControl != "" {
			return errors.New(invalidControl)
		}
		agentState.Pending = &playeragent.Pending{ID: tr.ID, Action: cmd.Action}
		revision, reserveErr = store.Save(ctx, in.profileID, in.worldID, in.memoryEpoch, revision, agentState)
		return reserveErr
	})
	if invalidControl != "" {
		tr.Status = invalidControl
		out.fail(tr.Status, 502)
		return
	}
	if reserveErr != nil {
		tr.Status = "Agent 上下文保存失败，动作未下发"
		if errors.Is(reserveErr, playeragent.ErrStale) {
			out.fail("Agent 上下文已更新，丢弃过期决策", 409)
		} else {
			out.fail(tr.Status, 503)
		}
		return
	}
	if out.issued != nil {
		tr.Applied = "已流式下发动作 " + out.issued.Action
	}
	if err != nil {
		if errors.Is(ctx.Err(), context.Canceled) {
			tr.Status = "请求已取消"
		} else if errors.Is(ctx.Err(), context.DeadlineExceeded) {
			tr.Status = "模型请求超时"
		} else if tr.Status == "请求未发送" {
			tr.Status = "Agent 决策失败"
		}
		out.fail(tr.Status, 502)
		return
	}
	tr.Reply = reply
	s := strings.TrimSpace(tr.Reply)
	s = strings.TrimSpace(strings.TrimSuffix(strings.TrimPrefix(s, "\x60\x60\x60json"), "\x60\x60\x60"))
	var cmd aiCommand
	result := struct {
		*aiCommand
		Control  *aiCommand        `json:"control"`
		Remember json.RawMessage   `json:"remember"`
		Goal     *playeragent.Goal `json:"goal"`
		Speech   json.RawMessage   `json:"speech"`
	}{aiCommand: &cmd}
	if json.Unmarshal([]byte(s), &result) != nil {
		tr.Status = "模型未返回有效动作"
		out.fail(tr.Status, 502)
		return
	}
	if result.Control != nil {
		intent := cmd.Intent
		cmd = *result.Control
		if intent != "" {
			cmd.Intent = intent
		}
	}
	if out.issued != nil {
		confirmed := cmd
		confirmed.Intent = out.issued.Intent
		if !reflect.DeepEqual(confirmed, *out.issued) {
			tr.Status = "流式动作与最终回复不一致"
			out.fail(tr.Status, 502)
			return
		}
	}
	if msg := validate(cmd); msg != "" {
		tr.Status = msg
		out.fail(tr.Status, 502)
		return
	}
	if result.Goal != nil && result.Goal.Normalize() != nil {
		tr.Status = "模型返回无效目标"
		out.fail(tr.Status, 502)
		return
	}
	var speech *conversation.Speech
	if in.social && len(result.Speech) > 0 && string(result.Speech) != "null" {
		speech = &conversation.Speech{}
		if json.Unmarshal(result.Speech, speech) != nil {
			speech = &conversation.Speech{}
		}
	}
	if result.Goal != nil && result.Goal.SourceMessageID != "" {
		known := agentState.Goal != nil && agentState.Goal.SourceMessageID == result.Goal.SourceMessageID
		for _, m := range socialView.Messages {
			if m.ID == result.Goal.SourceMessageID && m.Recipient == in.profileID {
				known = true
			}
		}
		if !known {
			result.Goal = nil
		}
	}
	var socialFeed []conversation.Notice
	var speechAccepted bool
	if in.profileID != "" {
		if result.Goal != nil {
			agentState.Goal = result.Goal
		}
		if cmd.Action != "" {
			agentState.Pending = &playeragent.Pending{ID: tr.ID, Action: cmd.Action, Intent: cmd.Intent}
		}
		if in.social {
			socialFeed, speechAccepted, err = a.commitConversation(ctx, db, in, revision, &agentState, socialView, speech, tr.ID)
		} else {
			_, err = store.Save(ctx, in.profileID, in.worldID, in.memoryEpoch, revision, agentState)
		}
		if err != nil {
			tr.Status = "Agent 上下文保存失败，动作未下发"
			if out.issued != nil {
				tr.Status = "Agent 动作已下发，后续上下文保存失败"
			}
			if errors.Is(err, playeragent.ErrStale) {
				tr.Status = "Agent 上下文已更新，丢弃过期决策"
				out.fail(tr.Status, 409)
			} else {
				out.fail(tr.Status, 503)
			}
			return
		}
	}
	tr.Status = "决策通过"
	tr.Applied = "返回动作 " + cmd.Action
	if cmd.Action == "" {
		tr.Applied = "保留当前行动"
	}
	if speech != nil {
		tr.Applied += "；" + agentState.LastSpeech
	}
	var note string
	if in.profileID != "" && (speech == nil || speechAccepted) && len(result.Remember) > 0 && json.Unmarshal(result.Remember, &note) == nil {
		m := aiMemory{Note: note, World: in.worldID, Room: in.Room, Scene: observation.Scene, TraceID: tr.ID, Time: time.Now().UTC()}
		if err := rememberAI(ctx, db, in.profileID, in.memoryEpoch, m); err != nil {
			tr.Applied += "（记忆写入失败）"
			log.Printf("save AI player memory %s: %v", tr.ID, err)
		}
	}
	model := ""
	if showModel {
		model = tr.Model
	}
	out.finish(struct {
		aiCommand
		ID           string                `json:"id"`
		ContextEpoch int64                 `json:"contextEpoch"`
		Model        string                `json:"model,omitempty"`
		Usage        *traveller.ModelUsage `json:"usage"`
		Social       []conversation.Notice `json:"social,omitempty"`
	}{cmd, tr.ID, in.memoryEpoch, model, tr.Usage, socialFeed})
}
