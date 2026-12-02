package admin

import (
	"database/sql"
	"encoding/json"
	"inkbloom/internal/traveller"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"reflect"
	"strconv"
	"strings"
	"testing"

	_ "github.com/jackc/pgx/v5/stdlib"
)

func TestAdminSession(t *testing.T) {
	dsn := os.Getenv("INKBLOOM_TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("requires a test database")
	}
	db, err := sql.Open("pgx", dsn)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	db.SetMaxOpenConns(1)
	_, err = db.Exec("CREATE TEMP TABLE admin_accounts(name text PRIMARY KEY); CREATE TEMP TABLE admin_sessions(token_hash bytea PRIMARY KEY,account text,csrf text,expires_at timestamptz)")
	if err != nil {
		t.Fatal(err)
	}
	schema, err := os.ReadFile("../save/migrations/003_traveller_traces.sql")
	if err != nil {
		t.Fatal(err)
	}
	if _, err = db.Exec("SET search_path=pg_temp"); err != nil {
		t.Fatal(err)
	}
	if _, err = db.Exec(string(schema)); err != nil {
		t.Fatal(err)
	}
	api := API{DB: func() *sql.DB { return db }, User: "operator", Password: "test-password"}
	var cookie *http.Cookie
	request := func(method, path, body, csrf string) *httptest.ResponseRecorder {
		r := httptest.NewRequest(method, "/api/admin/v1/"+path, strings.NewReader(body))
		r.Header.Set("Content-Type", "application/json")
		r.Header.Set("X-CSRF-Token", csrf)
		if cookie != nil {
			r.AddCookie(cookie)
		}
		w := httptest.NewRecorder()
		api.ServeHTTP(w, r)
		return w
	}
	if request("GET", "traces", "", "").Code != 401 {
		t.Fatal("anonymous traces accessible")
	}
	if request("POST", "login", `{"user":"operator","password":"invalid"}`, "").Code != 401 {
		t.Fatal("accepted invalid password")
	}
	login := request("POST", "login", `{"user":"operator","password":"test-password"}`, "")
	if login.Code != 200 {
		t.Fatal(login.Code)
	}
	cookie = login.Result().Cookies()[0]
	var session struct{ CSRF string }
	if err = json.Unmarshal(login.Body.Bytes(), &session); err != nil || session.CSRF == "" || !cookie.HttpOnly {
		t.Fatal("invalid session")
	}
	if request("POST", "logout", "{}", "wrong").Code != 403 {
		t.Fatal("accepted invalid CSRF")
	}
	for _, migration := range []string{"004_ai_player", "006_ai_player_profiles", "007_ai_player_prompts", "008_ai_shared_prompts"} {
		schema, err := os.ReadFile("../save/migrations/" + migration + ".sql")
		if err != nil {
			t.Fatal(err)
		}
		if _, err = db.Exec(string(schema)); err != nil {
			t.Fatal(err)
		}
	}
	fake := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/v1/chat/completions" || r.Header.Get("Authorization") != "Bearer local-test-key" {
			t.Error("invalid model request")
		}
		var prompt struct{ Messages []struct{ Content string } }
		if json.NewDecoder(r.Body).Decode(&prompt) != nil || len(prompt.Messages) != 2 ||
			!strings.Contains(prompt.Messages[0].Content, "自由发挥") ||
			prompt.Messages[1].Content != `{"form":"ink"}` {
			t.Error("expected game introduction and observation without an assigned goal")
		}
		respond(w, map[string]any{"model": "served-model", "usage": map[string]int{"prompt_tokens": 123, "completion_tokens": 0}, "choices": []any{map[string]any{"message": map[string]string{"content": `{"action":"forward","ms":800,"intent":"沿河看看"}`}}}})
	}))
	defer fake.Close()
	cfg, _ := json.Marshal(modelConfig{BaseURL: fake.URL + "/v1", Model: "test-model", Key: "local-test-key"})
	if got := request("POST", "ai-player", string(cfg), session.CSRF); got.Code != 204 {
		t.Fatal(got.Code, got.Body.String())
	}
	got := request("GET", "ai-player", "", "")
	if got.Code != 200 || strings.Contains(got.Body.String(), "local-test-key") || !strings.Contains(got.Body.String(), `"hasKey":true`) {
		t.Fatal("unsafe or missing config")
	}
	if got = request("POST", "ai-player/decide", `{"observation":{"form":"ink"}}`, session.CSRF); got.Code != 200 || !strings.Contains(got.Body.String(), `"intent":"沿河看看"`) {
		t.Fatal(got.Code, got.Body.String())
	}
	var served struct {
		Model string
		Usage *traveller.ModelUsage
	}
	if json.Unmarshal(got.Body.Bytes(), &served) != nil || served.Model != "served-model" || served.Usage == nil || served.Usage.Completion == nil || *served.Usage.Completion != 0 {
		t.Fatal("missing model usage in player response")
	}
	var decision traveller.Trace
	if id := got.Header().Get("X-Trace-ID"); id == "" || json.Unmarshal(request("GET", "traces/"+id, "", "").Body.Bytes(), &decision) != nil || decision.Model != "served-model" || decision.Usage == nil || decision.Usage.Prompt == nil || *decision.Usage.Prompt != 123 || decision.Usage.Completion == nil || *decision.Usage.Completion != 0 || decision.Status != "决策通过" || decision.HTTP != 200 || decision.Issue || !strings.Contains(decision.Reply, "forward") {
		t.Fatal("missing AI decision trace")
	}
	fake.Close()
	if got = request("POST", "ai-player/decide", `{"observation":{"form":"ink"}}`, session.CSRF); got.Code != 502 {
		t.Fatal("expected model connection failure", got.Code)
	}
	var failures []traveller.Trace
	if err = json.Unmarshal(request("GET", "traces?mode=AI+%E7%8E%A9%E5%AE%B6&issues=1", "", "").Body.Bytes(), &failures); err != nil || len(failures) != 1 || failures[0].ID != got.Header().Get("X-Trace-ID") || failures[0].Status != "模型连接失败" {
		t.Fatal("missing failed AI trace", failures, err)
	}
	if got = request("POST", "ai-player", `{"baseUrl":"https://example.invalid/v1","model_id":"changed"}`, session.CSRF); got.Code != 204 {
		t.Fatal(got.Code)
	}
	if got = request("GET", "ai-player", "", ""); !strings.Contains(got.Body.String(), `"hasKey":false`) {
		t.Fatal("old endpoint key retained")
	}
	if request("GET", "traces", "", "").Code != 200 {
		t.Fatal("session not recognized")
	}
	// Produce a real single-player trace, then replace all model-side state.
	const input = `{"world":"sample","trail":"spawn","options":[{"kind":"bridge","place":"bridge:0","metres":10,"onward":true}],"memory":[{"place":"spawn","kind":"spawn","at":1}]}`
	calls := make(chan string, 2)
	model := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		calls <- string(body)
		io.WriteString(w, `{"choices":[{"message":{"content":"{\"stop\":0}"}}]}`)
	}))
	defer model.Close()
	first := traveller.New(model.URL, "test", "")
	first.UseDatabase(db)
	req := httptest.NewRequest("POST", "/api/traveller-plan", strings.NewReader(input))
	req.Header.Set("Content-Type", "application/json")
	response := httptest.NewRecorder()
	first.ServeHTTP(response, req)
	if response.Code != 200 {
		t.Fatal(response.Code)
	}
	var list []traveller.Trace
	if err := json.Unmarshal(request("GET", "traces?mode=单机", "", "").Body.Bytes(), &list); err != nil || len(list) != 1 || string(list[0].Input) != "null" {
		t.Fatal("persisted summary", list, err)
	}
	original := list[0].ID
	var saved traveller.Trace
	if err := json.Unmarshal(request("GET", "traces/"+original, "", "").Body.Bytes(), &saved); err != nil || saved.World != "sample" || saved.Applied == "" || saved.Stop == nil {
		t.Fatal("detail unavailable without model", saved, err)
	}
	api.Planner = traveller.New(model.URL, "test", "")
	api.Planner.UseDatabase(db)
	replay := request("POST", "replay", `{"target":"`+original+`"}`, session.CSRF)
	if replay.Code != 200 {
		t.Fatal("historical replay", replay.Code, replay.Body.String())
	}
	if <-calls != <-calls {
		t.Fatal("model request changed on replay")
	}
	api.Planner = nil
	list = nil
	if err := json.Unmarshal(request("GET", "traces?mode=调试", "", "").Body.Bytes(), &list); err != nil || len(list) != 1 || list[0].Parent != original {
		t.Fatal("debug record lost after restart", list, err)
	}
	var child traveller.Trace
	if err := json.Unmarshal(request("GET", "traces/"+list[0].ID, "", "").Body.Bytes(), &child); err != nil || !reflect.DeepEqual(child.Input, saved.Input) || child.Prompt != saved.Prompt {
		t.Fatal("debug context mismatch")
	}
	// The oldest entry remains selectable outside the first page.
	if _, err = db.Exec(`INSERT INTO traveller_traces(id,mode,record) SELECT 'history-'||i, mode, record||jsonb_build_object('ID','history-'||i) FROM traveller_traces CROSS JOIN generate_series(1,55) i WHERE id=$1`, original); err != nil {
		t.Fatal(err)
	}
	page := request("GET", "traces?mode=单机", "", "")
	cursor := page.Header().Get("X-Next-Cursor")
	if cursor == "" || json.Unmarshal(page.Body.Bytes(), &list) != nil || len(list) != 50 {
		t.Fatal("missing next page")
	}
	page = request("GET", "traces?mode=单机&before="+cursor, "", "")
	if json.Unmarshal(page.Body.Bytes(), &list) != nil || len(list) != 6 || list[5].ID != original || page.Header().Get("X-Next-Cursor") != "" {
		t.Fatal("oldest trace missing")
	}
	if _, err = db.Exec(`UPDATE traveller_traces SET record=record||'{"Applied":"沿用原行程","Model":"Earlier_100%"}'::jsonb WHERE id='history-1'`); err != nil {
		t.Fatal(err)
	}
	search := request("GET", "traces?mode=单机&issues=1&q="+url.QueryEscape("earlier_100%"), "", "")
	if err := json.Unmarshal(search.Body.Bytes(), &list); err != nil || len(list) != 1 || list[0].ID != "history-1" || !list[0].Issue || list[0].Seq < 1 {
		t.Fatal("history search and issue filter", search.Code, list, err)
	}
	byNumber := request("GET", "traces?q="+url.QueryEscape("#"+strconv.FormatInt(list[0].Seq, 10)), "", "")
	if err := json.Unmarshal(byNumber.Body.Bytes(), &list); err != nil || len(list) != 1 || list[0].ID != "history-1" {
		t.Fatal("trace sequence lookup", byNumber.Code, list, err)
	}
	var related struct {
		traveller.Trace
		Replays []traveller.Trace
	}
	details := request("GET", "traces/"+original, "", "")
	if err := json.Unmarshal(details.Body.Bytes(), &related); err != nil || len(related.Replays) != 1 ||
		related.Replays[0].ID != child.ID || string(related.Replays[0].Input) != "null" || related.Seq < 1 {
		t.Fatal("related replays unavailable from the original call", details.Code, related.Replays, err)
	}
	if request("POST", "logout", "{}", session.CSRF).Code != 204 || request("GET", "traces", "", "").Code != 401 {
		t.Fatal("logout did not revoke session")
	}
}
