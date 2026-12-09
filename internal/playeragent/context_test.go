package playeragent

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"os"
	"reflect"
	"strings"
	"testing"
	"time"

	"github.com/cloudwego/eino/schema"
	_ "github.com/jackc/pgx/v5/stdlib"
)

func TestFeedbackAndGoal(t *testing.T) {
	s := State{Pending: &Pending{ID: "one", Action: "forward"}}
	running := Feedback{ID: "one", Action: "forward", Status: "running", ElapsedMS: 1000, Meters: 2}
	if err := s.Observe([]Feedback{running}); err != nil {
		t.Fatal(err)
	}
	if s.Pending == nil {
		t.Fatal("running input was treated as completed")
	}
	finished := running
	finished.Status = "interrupted"
	finished.ElapsedMS = 1200
	finished.HPDelta = -10
	if err := s.Observe([]Feedback{finished, running, finished}); err != nil {
		t.Fatal(err)
	}
	if len(s.History) != 1 || s.History[0].Status != "interrupted" || s.Pending != nil {
		t.Fatalf("receipt regression: %+v", s)
	}
	bad := running
	bad.Status = "success"
	if err := s.Observe([]Feedback{bad}); err == nil {
		t.Fatal("accepted invented success status")
	}
	if !strings.Contains(FeedbackSummary(s.History), "-10") {
		t.Fatal("missing observed damage")
	}
	g := Goal{Objective: " 去河边 ", NextStep: "寻找道路", Status: "active"}
	if g.Normalize() != nil || g.Objective != "去河边" {
		t.Fatal("goal normalization")
	}
	g.Status = "unknown"
	if g.Normalize() == nil {
		t.Fatal("invalid goal accepted")
	}
}

func TestRecallSceneAndWorld(t *testing.T) {
	var memories []Memory
	for _, note := range []string{"新一", "新二", "新三", "新四", "新五", "新六", "新七", "新八"} {
		memories = append(memories, Memory{Note: note, World: "one", Scene: "村子"})
	}
	memories = append(memories, Memory{Note: "河边路线", World: "one", Scene: "河谷"}, Memory{Note: "别的世界", World: "two", Scene: "河谷"})
	raw, _ := json.Marshal(memories)
	notes, err := Recall(raw, "one", "河谷")
	if err != nil || len(notes) != 8 || notes[4] != "河边路线" || strings.Contains(strings.Join(notes, ","), "别的世界") {
		t.Fatal(notes, err)
	}
}

func TestEinoOneTurnAndCancellation(t *testing.T) {
	calls := 0
	output, err := Run(context.Background(), `literal {do not interpolate}`, `{"agent":{"goal":"河边"}}`, func(ctx context.Context, messages []*schema.Message) (*schema.Message, error) {
		calls++
		if len(messages) != 2 || messages[0].Content != `literal {do not interpolate}` || messages[1].Role != schema.User {
			t.Error("context changed", messages)
		}
		return schema.AssistantMessage(`{"action":"forward"}`, nil), nil
	})
	if err != nil || output != `{"action":"forward"}` || calls != 1 {
		t.Fatal(output, calls, err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	started := make(chan struct{})
	go func() { <-started; cancel() }()
	_, err = Run(ctx, "system", "state", func(ctx context.Context, _ []*schema.Message) (*schema.Message, error) {
		close(started)
		<-ctx.Done()
		return nil, ctx.Err()
	})
	if err == nil {
		t.Fatal("cancellation lost")
	}
}

func TestStoreIsolationRevisionAndClear(t *testing.T) {
	dsn := os.Getenv("INKBLOOM_TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("requires disposable PostgreSQL database")
	}
	db, err := sql.Open("pgx", dsn)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	db.SetMaxOpenConns(1)
	if _, err = db.Exec(`SET search_path=pg_temp; CREATE TEMP TABLE ai_player_profiles(id text PRIMARY KEY,enabled boolean,memory_epoch bigint); INSERT INTO ai_player_profiles VALUES('a',true,0),('b',true,0)`); err != nil {
		t.Fatal(err)
	}
	migration, err := os.ReadFile("../save/migrations/011_ai_agent_state.sql")
	if err != nil {
		t.Fatal(err)
	}
	if _, err = db.Exec(string(migration)); err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	store := Store{DB: db}
	state, rev, err := store.Load(ctx, "a", "world", 0)
	if err != nil || rev != 0 {
		t.Fatal(err, rev)
	}
	state.Goal = &Goal{Objective: "找河", Status: "active"}
	rev, err = store.Save(ctx, "a", "world", 0, rev, state)
	if err != nil {
		t.Fatal(err)
	}
	loaded, next, err := store.Load(ctx, "a", "world", 0)
	if err != nil || next != rev || !reflect.DeepEqual(state, loaded) {
		t.Fatal(loaded, err)
	}
	for _, scope := range [][2]string{{"b", "world"}, {"a", "other-world"}} {
		other, _, err := store.Load(ctx, scope[0], scope[1], 0)
		if err != nil || other.Goal != nil {
			t.Fatal("context leaked", other, err)
		}
	}
	if _, err = store.Save(ctx, "a", "world", 0, 0, State{}); !errors.Is(err, ErrStale) {
		t.Fatal("stale revision overwrote current goal", err)
	}
	if _, err = store.Save(ctx, "a", "world", 0, rev, state); err != nil {
		t.Fatal(err)
	}
	if _, err = store.Save(ctx, "a", "world", 0, rev, State{}); !errors.Is(err, ErrStale) {
		t.Fatal("duplicate revision accepted", err)
	}
	if _, err = db.Exec(`UPDATE ai_player_profiles SET memory_epoch=1 WHERE id='a'; DELETE FROM ai_player_agent_state WHERE profile_id='a'`); err != nil {
		t.Fatal(err)
	}
	if _, err = store.Save(ctx, "a", "world", 0, rev, state); !errors.Is(err, ErrStale) {
		t.Fatal("late response resurrected cleared state", err)
	}
	if _, err = store.Save(ctx, "a", "world", 1, 0, State{}); err != nil {
		t.Fatal("new generation could not start", err)
	}
}
