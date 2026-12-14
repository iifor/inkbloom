package admin

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/json"
	"fmt"
	"inkbloom/internal/conversation"
	"inkbloom/internal/multiplayer"
	"inkbloom/internal/playeragent"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/coder/websocket"
)

func TestAIConversationThroughEinoAndLiveWorld(t *testing.T) {
	dsn := os.Getenv("INKBLOOM_TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("requires disposable database")
	}
	base, err := sql.Open("pgx", dsn)
	if err != nil {
		t.Fatal(err)
	}
	defer base.Close()
	schema := fmt.Sprint("conversation_", time.Now().UnixNano())
	if _, err = base.Exec("CREATE SCHEMA " + schema); err != nil {
		t.Fatal(err)
	}
	defer base.Exec("DROP SCHEMA " + schema + " CASCADE")
	u, err := url.Parse(dsn)
	if err != nil {
		t.Fatal(err)
	}
	q := u.Query()
	q.Set("search_path", schema)
	u.RawQuery = q.Encode()
	db, err := sql.Open("pgx", u.String())
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	files, _ := os.ReadDir("../save/migrations")
	for _, f := range files {
		if !strings.HasSuffix(f.Name(), ".sql") {
			continue
		}
		raw, e := os.ReadFile("../save/migrations/" + f.Name())
		if e != nil {
			t.Fatal(e)
		}
		if _, e = db.Exec(string(raw)); e != nil {
			t.Fatal(f.Name(), e)
		}
	}
	const world = "social-integration"
	live, err := multiplayer.New(context.Background(), db, world, "", 6, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer live.Close()
	ws := httptest.NewServer(live)
	defer ws.Close()
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	join := func(token, name string) *websocket.Conn {
		c, _, e := websocket.Dial(ctx, "ws"+strings.TrimPrefix(ws.URL, "http"), nil)
		if e != nil {
			t.Fatal(e)
		}
		raw, _ := json.Marshal(map[string]any{"t": "hello", "v": 26, "token": token, "name": name, "look": map[string]any{"character": "courier", "skin": 0, "hair": 1, "accent": 5}})
		if e = c.Write(ctx, websocket.MessageText, raw); e != nil {
			t.Fatal(e)
		}
		_, raw, e = c.Read(ctx)
		if e != nil || !strings.Contains(string(raw), `"t":"welcome"`) {
			t.Fatal("join", string(raw), e)
		}
		go func() {
			for {
				if _, _, e := c.Read(ctx); e != nil {
					return
				}
			}
		}()
		go func() {
			tick := time.NewTicker(100 * time.Millisecond)
			defer tick.Stop()
			for {
				select {
				case <-ctx.Done():
					return
				case <-tick.C:
					if e := c.Write(ctx, websocket.MessageText, []byte(`{"t":"move","scene":{"kind":"wild"},"town":null,"p":[0,20,0],"v":[0,0,0],"yaw":0,"pitch":0,"f":1}`)); e != nil {
						return
					}
				}
			}
		}()
		return c
	}
	host := join("human-test-token", "邀请者")
	defer host.CloseNow()
	aID, bID := strings.Repeat("a", 64), strings.Repeat("b", 64)
	ca, cb := join("ai-one-test-token", "甲"), join("ai-two-test-token", "乙")
	defer ca.CloseNow()
	defer cb.CloseNow()
	var calls atomic.Int32
	var limited atomic.Bool
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls.Add(1)
		if limited.Load() {
			w.Header().Set("Retry-After", "45")
			http.Error(w, "private-provider-details", http.StatusTooManyRequests)
			return
		}
		var body struct {
			Messages []struct{ Content string }
			Stream   bool
		}
		json.NewDecoder(r.Body).Decode(&body)
		var input struct{ Social conversation.View }
		if len(body.Messages) < 2 || json.Unmarshal([]byte(body.Messages[len(body.Messages)-1].Content), &input) != nil {
			t.Error("missing social context")
		}
		if body.Stream {
			w.Header().Set("Content-Type", "text/event-stream")
			sendDelta(w, `{"control":{"action":"forward","ms":2400,"targetId":5}`)
			time.Sleep(35 * time.Millisecond)
			sendDelta(w, `,"intent":"走到渡口","remember":"渡口在河边"}`)
			fmt.Fprint(w, "data: [DONE]\n\n")
			return
		}
		v := input.Social
		out := map[string]any{"action": "wait", "ms": 0}
		if v.CanReply {
			last := v.Messages[len(v.Messages)-1]
			out = map[string]any{"speech": conversation.Speech{To: last.Sender, Conversation: v.Conversation, ReplyTo: v.ReplyTo, Text: "还有什么发现？"}, "goal": playeragent.Goal{Objective: "共同探索", NextStep: "沿河行走", Status: "active", SourceMessageID: last.ID}}
		} else if len(v.Candidates) > 0 {
			c := v.Candidates[0]
			out = map[string]any{"speech": conversation.Speech{To: c.ID, Event: c.Event, Text: "一起沿河探索吗？"}}
		}
		raw, _ := json.Marshal(out)
		respond(w, map[string]any{"choices": []any{map[string]any{"message": map[string]string{"content": string(raw)}}}})
	}))
	defer upstream.Close()
	for id, name := range map[string]string{aID: "甲", bID: "乙"} {
		if _, err = db.Exec(`INSERT INTO ai_player_profiles(id,nickname,enabled,model_source,base_url,model_id,prompt_ids) VALUES($1,$2,true,'custom',$3,'fixture','{}')`, id, name, upstream.URL); err != nil {
			t.Fatal(err)
		}
	}
	admin := API{DB: func() *sql.DB { return db }, Live: func() *multiplayer.Server { return live }, Password: "fixture-secret"}
	// Recreate handler each time: limits must survive process-local claim resets.
	call := func(path string, body any) *httptest.ResponseRecorder {
		raw, _ := json.Marshal(body)
		r := httptest.NewRequest("POST", "/api/ai-players/v1/"+path, strings.NewReader(string(raw)))
		r.Header.Set("Content-Type", "application/json")
		w := httptest.NewRecorder()
		NewPlayerAPI(admin).ServeHTTP(w, r)
		return w
	}
	w := call("invite", map[string]any{"token": "wrong-host-token", "name": "邀请者", "profiles": []string{aID, bID}})
	if w.Code != 403 {
		t.Fatal("unverified invitation", w.Code)
	}
	w = call("invite", map[string]any{"token": "human-test-token", "name": "邀请者", "profiles": []string{aID, bID}})
	var grants map[string]string
	if w.Code != 200 || json.Unmarshal(w.Body.Bytes(), &grants) != nil {
		t.Fatal("invite", w.Code, w.Body.String())
	}
	if _, valid := admin.invitation(grants[aID], bID, world); valid {
		t.Fatal("grant swapped profile")
	}
	live.BindAI("", "甲", sha256.Sum256([]byte("ai-one-test-token")), aID, "preparing")
	live.BindAI("", "乙", sha256.Sum256([]byte("ai-two-test-token")), bID, "preparing")
	deadline := time.Now().Add(3 * time.Second)
	for len(live.AIPlayers("", world)) < 2 && time.Now().Before(deadline) {
		time.Sleep(20 * time.Millisecond)
	}
	if len(live.AIPlayers("", world)) != 2 {
		t.Fatal("no live positions")
	}
	// First A registers its real invitation; B starts when it registers too.
	decide := func(id, token string) map[string]json.RawMessage {
		w := call("decide", map[string]any{"id": id, "token": token, "room": "", "invitation": grants[id], "observation": map[string]any{"scene": "野外", "actions": map[string]string{"wait": "等待"}}})
		if w.Code != 200 {
			t.Fatal("decide", w.Code, w.Body.String())
		}
		var result map[string]json.RawMessage
		json.Unmarshal(w.Body.Bytes(), &result)
		return result
	}
	decide(aID, "ai-one-test-token")
	var last map[string]json.RawMessage
	for i := 0; i < 6; i++ {
		if i%2 == 0 {
			last = decide(bID, "ai-two-test-token")
		} else {
			last = decide(aID, "ai-one-test-token")
		}
		if string(last["action"]) != `""` {
			t.Fatal("speech-only synthesized an action", string(last["action"]))
		}
	}
	var feed []conversation.Notice
	json.Unmarshal(last["social"], &feed)
	if len(feed) != 1 || len(feed[0].Messages) != 6 || feed[0].Reason != "turn_limit" {
		t.Fatal("not bounded", string(last["social"]))
	}
	decide(bID, "ai-two-test-token")
	decide(aID, "ai-one-test-token")
	if calls.Load() != 9 {
		t.Fatal("extra model calls", calls.Load())
	}
	state, _, err := (playeragent.Store{DB: db}).Load(ctx, aID, world, 0)
	if err != nil || state.Goal == nil || state.Goal.SourceMessageID == "" {
		t.Fatal("goal not linked", state, err)
	}
	if len(state.Contacts) != 1 || state.Contacts[0].ID != bID || state.Contacts[0].Exchanges != 3 {
		t.Fatal("replayed social history changed contact count", state.Contacts)
	}
	if len(state.History) != 0 {
		t.Fatal("speech created action receipts")
	}

	// Public opt-in streaming still uses the live identity, memory epoch, CAS
	// and invitation-scoped conversation transaction.
	raw, _ := json.Marshal(map[string]any{"id": aID, "token": "ai-one-test-token", "room": "", "invitation": grants[aID],
		"observation": map[string]any{"scene": "野外", "actions": map[string]string{"forward": "前进"}, "objects": []map[string]int{{"id": 5}}}})
	req := httptest.NewRequest("POST", "/api/ai-players/v1/decide", strings.NewReader(string(raw)))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", "application/x-ndjson")
	wr := httptest.NewRecorder()
	NewPlayerAPI(admin).ServeHTTP(wr, req)
	if wr.Code != 200 || !wr.Flushed || calls.Load() != 10 || strings.Contains(wr.Body.String(), "渡口在河边") {
		t.Fatal("stream did not flush, duplicated generation or leaked private memory", wr.Code, wr.Body.String())
	}
	var early, done struct {
		Type string
		Data struct {
			ID, Action, Intent string
			TargetID           int
		}
	}
	decoder := json.NewDecoder(wr.Body)
	if decoder.Decode(&early) != nil || decoder.Decode(&done) != nil || early.Type != "action" || done.Type != "done" || early.Data.ID == "" || early.Data.ID != done.Data.ID || early.Data.TargetID != 5 || done.Data.Intent != "走到渡口" {
		t.Fatal("stream did not preserve command identity", early, done)
	}
	state, _, err = (playeragent.Store{DB: db}).Load(ctx, aID, world, 0)
	if err != nil || state.Pending == nil || state.Pending.ID != early.Data.ID || state.Pending.Intent != "走到渡口" || state.Goal == nil {
		t.Fatal("incomplete streamed state", state, err)
	}
	limited.Store(true)
	handler := NewPlayerAPI(admin)
	for id, token := range map[string]string{aID: "ai-one-test-token", bID: "ai-two-test-token"} {
		data, _ := json.Marshal(map[string]any{"id": id, "token": token, "room": "", "invitation": grants[id], "observation": map[string]any{"scene": "野外"}})
		r := httptest.NewRequest("POST", "/api/ai-players/v1/decide", strings.NewReader(string(data)))
		r.Header.Set("Content-Type", "application/json")
		r.Header.Set("Accept", "application/x-ndjson")
		rec := httptest.NewRecorder()
		handler.ServeHTTP(rec, r)
		if rec.Code != 429 || rec.Header().Get("X-AI-Limit") != "provider" || rec.Header().Get("Retry-After") != "45" || strings.Contains(rec.Body.String(), "private-provider") {
			t.Fatal("lost provider rate limit", rec.Code, rec.Header(), rec.Body.String())
		}
	}
	if calls.Load() != 11 {
		t.Fatal("second AI bypassed shared provider cooldown", calls.Load())
	}
}
