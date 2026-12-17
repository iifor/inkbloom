package admin

import (
	"context"
	"database/sql"
	"encoding/json"
	"inkbloom/internal/multiplayer"
	"inkbloom/internal/playeragent"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"strconv"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/coder/websocket"
)

func TestManagedAIProfiles(t *testing.T) {
	dsn := os.Getenv("INKBLOOM_TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("requires a disposable database")
	}
	db, err := sql.Open("pgx", dsn)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	for _, name := range []string{"001_world_saves", "002_admin", "003_traveller_traces", "004_ai_player", "005_ai_model_catalog", "006_ai_player_profiles", "007_ai_player_prompts", "008_ai_shared_prompts", "009_ai_provider_names", "011_ai_agent_state", "013_ai_player_memories", "014_miralan_prompts"} {
		if name == "008_ai_shared_prompts" {
			if _, err = db.Exec(`INSERT INTO ai_player_profiles (id,nickname,model_source) VALUES ('legacy-profile','迁移玩家','default')`); err != nil {
				t.Fatal(err)
			}
		}
		schema, err := os.ReadFile("../save/migrations/" + name + ".sql")
		if err != nil {
			t.Fatal(err)
		}
		if _, err = db.Exec(string(schema)); err != nil {
			t.Fatal(err)
		}
	}
	defaults, err := readGamePrompt(context.Background(), db)
	if err != nil || !strings.Contains(defaults.Background, "《弥澜》") || !strings.Contains(defaults.Gameplay, "祭坛") {
		t.Fatal("expected current shared defaults", err)
	}
	var migrated bool
	if err := db.QueryRow("SELECT prompt_ids=ARRAY[1,2]::bigint[] FROM ai_player_profiles WHERE id='legacy-profile'").Scan(&migrated); err != nil || !migrated {
		t.Fatal("migration lost shared prompts for an existing player", err)
	}
	if _, err = db.Exec("INSERT INTO admin_accounts(name) VALUES('roster-test')"); err != nil {
		t.Fatal(err)
	}
	live, err := multiplayer.New(context.Background(), db, "profiles-test", "", 4, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer func() {
		if err := live.Close(); err != nil {
			t.Error(err)
		}
	}()
	const key, model, nickname, goal = "private-test-api-key", "private-test-model", "青墨", "看看河上的船"
	const note = "河边看到了摆渡船"
	inputs := make(chan string, 4)
	var failModel atomic.Bool
	var skillReply atomic.Value
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		if r.URL.Path != "/v1/chat/completions" || r.Header.Get("Authorization") != "Bearer "+key || !strings.Contains(string(body), goal) || !strings.Contains(string(body), model) {
			t.Error("decision did not use the administrator's model, goal and credential")
		}
		inputs <- string(body)
		if failModel.Load() {
			http.Error(w, "temporary failure", 503)
			return
		}
		if reply, ok := skillReply.Load().(string); ok {
			respond(w, map[string]any{"choices": []any{map[string]any{"message": map[string]string{"content": reply}}}})
			return
		}
		respond(w, map[string]any{"model": "private-upstream-model", "choices": []any{map[string]any{"message": map[string]string{"content": `{"action":"wait","ms":300,"remember":"河边看到了摆渡船","goal":{"objective":"找到安全的渡河路线","nextStep":"查看渡船是否靠岸","status":"active"}}`}}}})
	}))
	defer upstream.Close()

	admin := API{DB: func() *sql.DB { return db }, Live: func() *multiplayer.Server { return live }, User: "roster-test", Password: "test-password"}
	player := NewPlayerAPI(admin)
	var cookie *http.Cookie
	var session struct{ CSRF string }
	call := func(method, path string, body any, authenticated bool) *httptest.ResponseRecorder {
		data, _ := json.Marshal(body)
		r := httptest.NewRequest(method, path, strings.NewReader(string(data)))
		r.Header.Set("Content-Type", "application/json")
		if authenticated {
			r.AddCookie(cookie)
			r.Header.Set("X-CSRF-Token", session.CSRF)
		}
		w := httptest.NewRecorder()
		if strings.HasPrefix(path, "/api/admin/") {
			admin.ServeHTTP(w, r)
		} else {
			player.ServeHTTP(w, r)
		}
		return w
	}
	const editor = "/api/admin/v1/ai-player/profiles"
	const roster = "/api/ai-players/v1/profiles"
	const decide = "/api/ai-players/v1/decide"
	profile := map[string]any{"nickname": nickname, "goal": goal, "source": "custom", "baseUrl": upstream.URL + "/v1", "model_id": model, "api_key": key}
	if w := call("POST", editor, profile, false); w.Code != 401 {
		t.Fatal("anonymous profile edit accepted", w.Code)
	}
	login := call("POST", "/api/admin/v1/login", map[string]string{"user": "roster-test", "password": "test-password"}, false)
	if login.Code != 200 || json.Unmarshal(login.Body.Bytes(), &session) != nil || session.CSRF == "" {
		t.Fatal("login failed", login.Code)
	}
	cookie = login.Result().Cookies()[0]
	const providersPath = "/api/admin/v1/ai-player/providers"
	provider := map[string]any{"name": "测试供应商", "baseUrl": upstream.URL + "/v1", "api_key": key, "models": []string{model, "alternate"}}
	createdProvider := call("POST", providersPath, provider, true)
	if call("GET", providersPath, nil, false).Code != 401 || createdProvider.Code != 200 ||
		strings.Contains(createdProvider.Body.String(), key) || !strings.Contains(createdProvider.Body.String(), `"hasKey":true`) {
		t.Fatal("provider did not save securely", createdProvider.Code, createdProvider.Body.String())
	}
	if got := call("GET", "/api/admin/v1/ai-player/catalog", nil, true); got.Code != 200 || !strings.Contains(got.Body.String(), "测试供应商") {
		t.Fatal("provider did not appear in the player model catalog", got.Code)
	}
	if got := call("POST", "/api/admin/v1/ai-player/select", map[string]any{"baseUrl": provider["baseUrl"], "model_id": model}, true); got.Code != 204 {
		t.Fatal("could not select provider model as default", got.Code, got.Body.String())
	}
	provider["existing"], provider["api_key"] = true, ""
	provider["models"] = []string{"alternate"}
	if got := call("POST", providersPath, provider, true); got.Code != 409 {
		t.Fatal("removal broke a default model reference", got.Code)
	}
	provider["models"] = []string{model}
	if got := call("POST", providersPath, provider, true); got.Code != 200 || !strings.Contains(got.Body.String(), `"hasKey":true`) {
		t.Fatal("omitting the key cleared the provider credential", got.Code, got.Body.String())
	}
	provider["api_key"] = "rotated-provider-key"
	if got := call("POST", providersPath, provider, true); got.Code != 200 || strings.Contains(got.Body.String(), "rotated-provider-key") {
		t.Fatal("rotation failed or leaked the new key", got.Code)
	}
	rotated, savedKey, err := profileModel(context.Background(), db, aiProfile{Source: "default"}, nil)
	if err != nil || admin.openModelKey(&rotated, savedKey) != nil || rotated.Key != "rotated-provider-key" {
		t.Fatal("the default selection did not follow the supplier key rotation", err)
	}
	const commonPath = "/api/admin/v1/ai-player/prompt"
	common := gamePrompt{Background: "世界正逢雨季", Gameplay: "靠近渡口查看互动提示"}
	if call("POST", commonPath, common, false).Code != 401 || call("POST", commonPath, common, true).Code != 200 {
		t.Fatal("could not manage shared prompt with admin credentials")
	}
	upgrade, err := os.ReadFile("../save/migrations/014_miralan_prompts.sql")
	if err != nil {
		t.Fatal(err)
	}
	if _, err = db.Exec(string(upgrade)); err != nil {
		t.Fatal(err)
	}
	if got, err := readGamePrompt(context.Background(), db); err != nil || got != common {
		t.Fatal("shared prompt upgrade changed custom content", err)
	}
	const library = "/api/admin/v1/ai-player/prompts"
	var extra sharedPrompt
	created := call("POST", library, sharedPrompt{Title: "探索习惯", Content: "发现地标时先记下位置"}, true)
	if created.Code != 200 || json.Unmarshal(created.Body.Bytes(), &extra) != nil || extra.ID <= 2 {
		t.Fatal("could not create an independent shared prompt", created.Code, created.Body.String())
	}
	profile["promptIds"] = []int64{1, extra.ID, 12345678}
	if invalid := call("POST", editor, profile, true); invalid.Code != 400 {
		t.Fatal("accepted unknown shared prompt", invalid.Code)
	}
	profile["promptIds"] = []int64{1, extra.ID}
	var saved aiProfile
	w := call("POST", editor, profile, true)
	if w.Code != 200 || json.Unmarshal(w.Body.Bytes(), &saved) != nil || !saved.HasKey || strings.Contains(w.Body.String(), key) || !aiProfileID.MatchString(saved.ID) {
		t.Fatal("profile save failed", w.Code, w.Body.String())
	}
	if w = call("GET", roster, nil, false); w.Code != 200 || strings.TrimSpace(w.Body.String()) != "[]" {
		t.Fatal("unpublished profile visible", w.Body.String())
	}
	profile["id"], profile["enabled"], profile["api_key"] = saved.ID, true, ""
	if w = call("POST", editor, profile, true); w.Code != 200 || !strings.Contains(w.Body.String(), `"hasKey":true`) {
		t.Fatal("profile could not be published with its saved key", w.Code, w.Body.String())
	}
	const token = "browser-roster-token"
	decision := map[string]any{"id": saved.ID, "token": token, "observation": map[string]any{"hp": 100}}
	if w = call("GET", roster, nil, false); w.Code != 200 || strings.TrimSpace(w.Body.String()) != `[{"id":"`+saved.ID+`","nickname":"`+nickname+`","room":""}]` {
		t.Fatal("public roster has the wrong fields", w.Code, w.Body.String())
	}
	if w = call("POST", decide, decision, false); w.Code != 403 {
		t.Fatal("unconnected client reached model", w.Code)
	}
	decision["goal"] = "客户端改写目标"
	if w = call("POST", decide, decision, false); w.Code != 400 {
		t.Fatal("client supplied goal was accepted", w.Code)
	}
	delete(decision, "goal")

	ws := httptest.NewServer(live)
	defer ws.Close()
	ctx, cancel := context.WithTimeout(context.Background(), 12*time.Second)
	defer cancel()
	join := func(token, name string) *websocket.Conn {
		t.Helper()
		conn, _, err := websocket.Dial(ctx, "ws"+strings.TrimPrefix(ws.URL, "http"), nil)
		if err != nil {
			t.Fatal(err)
		}
		hello, _ := json.Marshal(map[string]any{"t": "hello", "v": 27, "token": token, "name": name, "look": map[string]any{"character": "courier", "skin": 0, "hair": 1, "accent": 5}})
		if err := conn.Write(ctx, websocket.MessageText, hello); err != nil {
			conn.CloseNow()
			t.Fatal(err)
		}
		_, data, err := conn.Read(ctx)
		if err != nil || !strings.Contains(string(data), `"t":"welcome"`) {
			conn.CloseNow()
			t.Fatal("AI failed to join", string(data), err)
		}
		return conn
	}
	other := join("other-lobby-token", "游客")
	defer other.CloseNow()
	decision["token"] = "other-lobby-token"
	if w = call("POST", decide, decision, false); w.Code != 403 {
		t.Fatal("another connected player reached the configured model", w.Code)
	}
	conn := join(token, nickname)
	defer conn.CloseNow()
	decision["token"] = token
	// A configured default room must not prevent an invitation into another world.
	if _, err := db.Exec("UPDATE ai_player_profiles SET room='ABCDEF' WHERE id=$1", saved.ID); err != nil {
		t.Fatal(err)
	}
	decision["room"] = "invalid"
	if got := call("POST", decide, decision, false); got.Code != 400 {
		t.Fatal("invalid runtime room accepted", got.Code)
	}
	decision["room"] = "ABCDEF"
	if got := call("POST", decide, decision, false); got.Code != 403 {
		t.Fatal("runtime room bypassed live identity check", got.Code)
	}
	decision["room"] = ""
	w = call("POST", decide, decision, false)
	if w.Code != 200 || !strings.Contains(w.Body.String(), `"action":"wait"`) || strings.Contains(w.Body.String(), "private-") || w.Header().Get("X-Trace-ID") == "" {
		t.Fatal("invalid public model decision", w.Code, w.Body.String())
	}
	first := <-inputs
	var issued struct {
		ID           string `json:"id"`
		ContextEpoch int64  `json:"contextEpoch"`
	}
	if json.Unmarshal(w.Body.Bytes(), &issued) != nil || issued.ID == "" || issued.ContextEpoch != 0 {
		t.Fatal("missing decision receipt identity")
	}
	store := playeragent.Store{DB: db}
	agentState, _, err := store.Load(context.Background(), saved.ID, "profiles-test", 0)
	if err != nil || agentState.Goal == nil || agentState.Goal.Objective != "找到安全的渡河路线" || agentState.Pending == nil || agentState.Pending.ID != issued.ID {
		t.Fatal("goal or pending action not persisted", agentState, err)
	}
	decision["observation"] = map[string]any{"scene": "河谷", "feedbackEpoch": 0, "feedback": []playeragent.Feedback{{ID: issued.ID, Action: "wait", Status: "input_finished", ElapsedMS: 300, Reason: "等待输入结束"}}}
	var defaultRoom string
	if err := db.QueryRow("SELECT room FROM ai_player_profiles WHERE id=$1", saved.ID).Scan(&defaultRoom); err != nil || defaultRoom != "ABCDEF" {
		t.Fatal("invitation changed the stored default room", err)
	}
	if !strings.Contains(first, common.Background) || !strings.Contains(first, extra.Content) || strings.Contains(first, common.Gameplay) || strings.Contains(first, note) || strings.Contains(w.Body.String(), note) {
		t.Fatal("incorrect shared prompt or memory visibility")
	}
	memoryPath := "/api/admin/v1/ai-player/memory?id=" + saved.ID
	if call("GET", memoryPath, nil, false).Code != 401 || call("POST", memoryPath, nil, false).Code != 401 {
		t.Fatal("anonymous client can access private memory")
	}
	player = NewPlayerAPI(admin)
	previousContent := extra.Content
	extra.Content = "发现地标后回看自己走过的路"
	if update := call("POST", library, extra, true); update.Code != 200 {
		t.Fatal("could not update the shared prompt", update.Code)
	}
	if w = call("POST", decide, decision, false); w.Code != 200 {
		t.Fatal("could not decide after shared prompt edit", w.Code)
	}
	if second := <-inputs; !strings.Contains(second, note) || !strings.Contains(second, extra.Content) || strings.Contains(second, previousContent) || !strings.Contains(second, "找到安全的渡河路线") || !strings.Contains(second, "input_finished") || !strings.Contains(second, issued.ID) {
		t.Fatal("persisted memory was not recalled by a new player handler")
	}
	var nextIssued struct {
		ID string `json:"id"`
	}
	if json.Unmarshal(w.Body.Bytes(), &nextIssued) != nil {
		t.Fatal("invalid next decision")
	}
	decision["observation"] = map[string]any{"scene": "河谷", "feedbackEpoch": 0, "feedback": []playeragent.Feedback{{ID: nextIssued.ID, Action: "wait", Status: "interrupted", ElapsedMS: 200, HPDelta: -5, Reason: "受到伤害"}}}
	player = NewPlayerAPI(admin)
	failModel.Store(true)
	if failed := call("POST", decide, decision, false); failed.Code != 502 {
		t.Fatal("model failure not surfaced", failed.Code)
	}
	<-inputs
	failModel.Store(false)
	agentState, _, err = store.Load(context.Background(), saved.ID, "profiles-test", 0)
	if err != nil || len(agentState.History) != 2 || agentState.History[1].HPDelta != -5 || agentState.Pending != nil {
		t.Fatal("model failure lost observed feedback", agentState, err)
	}
	var notes []aiMemory
	if w = call("GET", memoryPath, nil, true); json.Unmarshal(w.Body.Bytes(), &notes) != nil || len(notes) != 1 || notes[0].Note != note || notes[0].TraceID == "" {
		t.Fatal("duplicate or missing memory", w.Body.String())
	}
	if otherWorld, err := recallAI(w.Body.Bytes(), "another-world"); err != nil || len(otherWorld) != 0 {
		t.Fatal("a different world inherited the player's location memory")
	}
	second := call("POST", editor, map[string]any{"nickname": "白墨", "source": "default", "promptIds": []int64{extra.ID}}, true)
	var secondProfile aiProfile
	if second.Code != 200 || json.Unmarshal(second.Body.Bytes(), &secondProfile) != nil {
		t.Fatal("could not create a second profile")
	}
	if got := call("GET", "/api/admin/v1/ai-player/memory?id="+secondProfile.ID, nil, true); strings.TrimSpace(got.Body.String()) != "[]" {
		t.Fatal("two AI players shared memory")
	}
	if call("POST", memoryPath, map[string]any{}, true).Code != 200 {
		t.Fatal("clear failed")
	}
	agentState, revision, err := store.Load(context.Background(), saved.ID, "profiles-test", 1)
	if err != nil || revision != 0 || agentState.Goal != nil || len(agentState.History) != 0 {
		t.Fatal("clear did not remove agent context", err)
	}
	if err := rememberAI(context.Background(), db, saved.ID, 0, notes[0]); err != nil {
		t.Fatal(err)
	}
	if got := call("GET", memoryPath, nil, true); strings.TrimSpace(got.Body.String()) != "[]" {
		t.Fatal("a late decision restored cleared memory")
	}
	for n := 1; n <= 26; n++ {
		m := notes[0]
		m.Note = "线索 " + strconv.Itoa(n)
		if err := rememberAI(context.Background(), db, saved.ID, 1, m); err != nil {
			t.Fatal(err)
		}
	}
	history := call("GET", memoryPath, nil, true)
	recalled, err := recallAI(history.Body.Bytes(), "profiles-test")
	if err != nil || len(recalled) != 8 || recalled[0] != "线索 26" || recalled[7] != "线索 19" {
		t.Fatal("recall budget or ordering changed", recalled, err)
	}
	if json.Unmarshal(history.Body.Bytes(), &notes) != nil || len(notes) != 24 || notes[23].Note != "线索 3" {
		t.Fatal("unexpected retention of old notes")
	}
	competing := join("competing-token", nickname)
	defer competing.CloseNow()
	decision["token"] = "competing-token"
	if w = call("POST", decide, decision, false); w.Code != 409 {
		t.Fatal("the active profile can be used by another player", w.Code)
	}
	remove := map[string]any{"id": extra.ID}
	if got := call("POST", library+"/delete", remove, false); got.Code != 401 {
		t.Fatal("unauthorized prompt removal", got.Code)
	}
	if got := call("POST", library+"/delete", remove, true); got.Code != 200 || !strings.Contains(got.Body.String(), `"removedReferences":2`) {
		t.Fatal("prompt removal did not clear both profiles", got.Code, got.Body.String())
	}
	if got := call("POST", library+"/delete", remove, true); got.Code != 404 {
		t.Fatal("missing prompt was not reported", got.Code)
	}
	if got := call("POST", editor, profile, true); got.Code != 400 {
		t.Fatal("a stale edit restored a deleted reference", got.Code, got.Body.String())
	}
	player = NewPlayerAPI(admin)
	decision["token"] = token
	if w = call("POST", decide, decision, false); w.Code != 200 {
		t.Fatal("deleting a referenced prompt broke model decisions", w.Code)
	}
	if payload := <-inputs; !strings.Contains(payload, common.Background) || strings.Contains(payload, extra.Content) || strings.Contains(payload, issued.ID) || strings.Contains(payload, "找到安全的渡河路线") {
		t.Fatal("deleting a prompt changed the wrong prompt selection")
	}
	profile["promptIds"] = []int64{}
	if w = call("POST", editor, profile, true); w.Code != 200 {
		t.Fatal("could not clear the selected references", w.Code, w.Body.String())
	}
	player = NewPlayerAPI(admin)
	decision["token"] = token
	if w = call("POST", decide, decision, false); w.Code != 200 {
		t.Fatal("the player could not decide without references", w.Code)
	}
	if payload := <-inputs; strings.Contains(payload, common.Background) || strings.Contains(payload, extra.Content) {
		t.Fatal("an empty selection received shared prompts")
	}
	// Exercise the real public handler and context store across a temporary goal.
	obs := map[string]any{
		"scene": "河谷", "sceneKey": "wild", "position": []float64{7, 0, 8}, "feedbackEpoch": 1,
		"actions": map[string]string{"talkTo": "交谈", "explore": "探索", "retrace": "回溯"},
		"objects": []any{map[string]any{"id": 7, "kind": "interactable", "name": "旅行者", "canTalk": true}},
	}
	decision["observation"] = obs
	skillReply.Store(`{"control":{"action":"talkTo","targetId":7},"detour":true,"goal":{"objective":"询问旅行者","status":"active"}}`)
	player = NewPlayerAPI(admin)
	w = call("POST", decide, decision, false)
	if w.Code != 200 || json.Unmarshal(w.Body.Bytes(), &issued) != nil || !strings.Contains(w.Body.String(), `"targetId":7`) {
		t.Fatal("skill not delivered", w.Code, w.Body.String())
	}
	if !strings.Contains(<-inputs, "持续行动") {
		t.Fatal("skill contract missing")
	}
	obs["feedback"] = []playeragent.Feedback{{ID: issued.ID, Action: "talkTo", Status: "input_finished", Events: []string{"旅行者说：向北走"}}}
	obs["position"] = []float64{17, 0, 8}
	obs["worldEvents"] = []playeragent.WorldFact{{ID: "growth", Text: "获得成长点 7", Scene: "河谷", At: 123}}
	skillReply.Store(`{"control":{"action":"explore"},"goal":{"objective":"询问旅行者","status":"completed"},"remember":{"kind":"place","subject":"渡口","source":"heard","note":"北边有渡口","important":true}}`)
	player = NewPlayerAPI(admin)
	if w = call("POST", decide, decision, false); w.Code != 200 {
		t.Fatal("could not resume", w.Code, w.Body.String())
	}
	if payload := <-inputs; !strings.Contains(payload, "旅行者说：向北走") || !strings.Contains(payload, "询问旅行者") || !strings.Contains(payload, "找到安全的渡河路线") || strings.Count(payload, "获得成长点 7") != 1 {
		t.Fatal("missing detour, parent or outcome")
	}
	agentState, _, err = store.Load(context.Background(), saved.ID, "profiles-test", 1)
	if err != nil || agentState.Goal == nil || agentState.Goal.Objective != "找到安全的渡河路线" || len(agentState.Suspended) != 0 {
		t.Fatal("parent goal not restored", err, agentState)
	}
	if json.Unmarshal(call("GET", memoryPath, nil, true).Body.Bytes(), &notes) != nil || len(notes) == 0 || notes[0].Source != "heard" || notes[0].Subject != "渡口" {
		t.Fatal("typed memory missing")
	}
	skillReply.Store(`{"control":{"action":"retrace","destination":[0,0,0]}}`)
	player = NewPlayerAPI(admin)
	if w = call("POST", decide, decision, false); w.Code != 200 || !strings.Contains(w.Body.String(), `"destination":[7,0,8]`) {
		t.Fatal("wrong breadcrumb", w.Code, w.Body.String())
	}
	if payload := <-inputs; strings.Count(payload, "获得成长点 7") != 1 {
		t.Fatal("world event replayed")
	}
	obs["sceneKey"] = "other"
	player = NewPlayerAPI(admin)
	if w = call("POST", decide, decision, false); w.Code != 502 {
		t.Fatal("cross-scene breadcrumb", w.Code)
	}
	<-inputs
	skillReply.Store(`{"control":{"action":"talkTo","targetId":8}}`)
	player = NewPlayerAPI(admin)
	if w = call("POST", decide, decision, false); w.Code != 502 {
		t.Fatal("invisible target accepted", w.Code)
	}
	<-inputs
	profile["enabled"] = false
	if w = call("POST", editor, profile, true); w.Code != 200 {
		t.Fatal("disable profile failed", w.Code, w.Body.String())
	}
	decision["token"] = token
	if w = call("POST", decide, decision, false); w.Code != 404 {
		t.Fatal("disabled profile still reaches model", w.Code)
	}
	if w = call("GET", roster, nil, false); w.Code != 200 || strings.TrimSpace(w.Body.String()) != "[]" {
		t.Fatal("disabled profile still visible", w.Body.String())
	}
}
