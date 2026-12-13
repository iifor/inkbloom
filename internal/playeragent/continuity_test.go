package playeragent

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"os"
	"strings"
	"testing"
)

func TestAgentNestedDetoursPreserveSource(t *testing.T) {
	s := State{Goal: &Goal{Objective: "去河边", Status: "active", SourceMessageID: "msg"}}
	s.ChangeGoal(&Goal{Objective: "找船", Status: "active"}, true, "g0")
	s.ChangeGoal(&Goal{Objective: "找船", Status: "blocked", Obstacle: "缺少船桨"}, true, "g1")
	s.ChangeGoal(&Goal{Objective: "找船桨", Status: "active"}, true, "g2")
	raw, _ := json.Marshal(s)
	var loaded State
	if json.Unmarshal(raw, &loaded) != nil || len(loaded.Suspended) != 2 {
		t.Fatal(string(raw))
	}
	loaded.ChangeGoal(&Goal{Objective: "找船桨", Status: "abandoned"}, false, "g3")
	if loaded.Goal.Status != "blocked" || loaded.Goal.Obstacle != "缺少船桨" {
		t.Fatal(loaded)
	}
	loaded.ChangeGoal(&Goal{Objective: "找船", Status: "completed"}, false, "g4")
	if loaded.Goal.Objective != "去河边" || loaded.Goal.SourceMessageID != "msg" || len(loaded.Suspended) != 0 {
		t.Fatal(loaded)
	}
	loaded.ChangeGoal(&Goal{Objective: "去河边", Status: "active", NextStep: "继续走"}, false, "g5")
	if loaded.Goal.SourceMessageID != "msg" {
		t.Fatal("lost accepted request")
	}
}

func TestAgentPromptDoesNotDuplicateFacts(t *testing.T) {
	var s State
	for i := range 12 {
		f := Feedback{ID: fmt.Sprint(i), Action: fmt.Sprintf("action-%02d", i), Status: "input_finished", Events: []string{"触发互动"}}
		if err := s.Observe([]Feedback{f}); err != nil {
			t.Fatal(err)
		}
	}
	view, summary := s.PromptView()
	if len(s.History) != 12 || len(view.History) != 4 || !strings.Contains(summary, "action-07") || strings.Contains(summary, "action-08") || view.History[0].ID != "8" || len(view.History[0].Events) != 1 {
		t.Fatal(view, summary)
	}
	bad := s.History[0]
	bad.Events = []string{strings.Repeat("x", 641)}
	if bad.Validate() == nil {
		t.Fatal("unbounded input")
	}
}

func TestAgentRecallMatchesGoalPeopleAndProvenance(t *testing.T) {
	m, ok := ParseMemory(json.RawMessage(`{"note":"在河边等","source":"heard","subject":"药师","kind":"relationship","world":"forged","traceId":"forged"}`))
	if !ok || m.World != "" || m.TraceID != "" {
		t.Fatal(m)
	}
	if _, ok := ParseMemory(json.RawMessage(`{"note":"不可信","source":"verified","kind":"place"}`)); ok {
		t.Fatal("accepted unknown provenance")
	}
	var notes []Memory
	for i := range 12 {
		notes = append(notes, Memory{Note: fmt.Sprint(i), World: "A", Scene: "村庄"})
	}
	m.World = "A"
	notes = append(notes, m, Memory{World: "A", Note: "北边有船", Subject: "渡口"}, Memory{World: "B", Note: "不可见", Subject: "渡口", Important: true})
	raw, _ := json.Marshal(notes)
	got, err := RecallFor(raw, "A", "村庄", &Goal{Objective: "寻找渡口"}, []string{"药师"})
	if err != nil || len(got) != 8 || got[4] != "北边有船" || !strings.Contains(got[5], "heard") || strings.Contains(strings.Join(got, ""), "不可见") {
		t.Fatal(got, err)
	}
}

func TestAgentGoalIdentityAndStackLimit(t *testing.T) {
	var s State
	if !s.ChangeGoal(&Goal{Operation: "create", Objective: "渡河", NextStep: "去渡口", SourceMessageID: "m"}, false, "root") ||
		!s.ChangeGoal(&Goal{Operation: "update", ID: "root", Objective: "想办法过河"}, false, "second") ||
		s.Goal.ID != "root" || s.Goal.SourceMessageID != "m" || s.Goal.NextStep != "去渡口" {
		t.Fatal(s.Goal, s.GoalNotice)
	}
	for i := range 4 {
		if !s.ChangeGoal(&Goal{Operation: "suspend", Objective: "找路"}, false, fmt.Sprint(i)) {
			t.Fatal(i, s.GoalNotice)
		}
	}
	if s.ChangeGoal(&Goal{Operation: "suspend", Objective: "继续找路"}, false, "overflow") || s.Goal.ID != "3" || s.GoalNotice == "" {
		t.Fatal("silent overflow", s)
	}
	if s.ChangeGoal(&Goal{Operation: "complete", ID: "root"}, false, "late") || s.Goal.ID != "3" || len(s.Suspended) != 4 {
		t.Fatal("stale id changed goal")
	}
	for _, op := range []string{"complete", "resume", "abandon", "complete"} {
		if !s.ChangeGoal(&Goal{Operation: op, ID: s.Goal.ID}, false, "unused") {
			t.Fatal(op, s.GoalNotice)
		}
	}
	if s.Goal.ID != "root" || len(s.Suspended) != 0 || s.Goal.Objective != "想办法过河" {
		t.Fatal(s)
	}
}

func TestAgentTrailRecoveryAndContacts(t *testing.T) {
	s := State{Goal: &Goal{Objective: "回到渡口", Status: "active", SourceMessageID: "msg"}}
	at := func(x float64) []float64 { return []float64{x, 0, 0} }
	s.Visit("river", at(1), []string{"渡口"})
	s.Visit("river", at(2), nil)
	s.Visit("river", at(12), nil)
	s.History = []Feedback{{Action: "forward", Status: "interrupted", Reason: "移动受阻"}, {Action: "forward", Status: "input_finished", ElapsedMS: 1400, Meters: 0.1}}
	g := s.Guidance("river", at(12))
	if len(s.Trail) != 2 || g.Known == nil || g.Back == nil || g.Back[0] != 1 || g.BlockedAttempts != 2 || len(g.Options) < 2 {
		t.Fatal(s.Trail, g)
	}
	s.Visit("city", at(20), nil)
	if s.Guidance("city", at(20)).Back != nil {
		t.Fatal("cross-scene route")
	}
	s.Visit("city", at(90), nil)
	if s.Guidance("city", at(90)).Back != nil {
		t.Fatal("teleport edge")
	}
	for i := range 60 {
		s.Visit("river", at(float64(i)*10), nil)
		s.Meet(fmt.Sprint(i), "伙伴", int64(i+1))
		e := WorldFact{ID: fmt.Sprint(i), Text: "新见闻"}
		if err := s.ObserveEvents([]WorldFact{e, e}); err != nil {
			t.Fatal(err)
		}
	}
	s.Meet("59", "伙伴", 60)
	s.Meet("59", "伙伴", 61)
	if err := s.ObserveEvents([]WorldFact{{ID: "partial"}, {}}); err == nil || s.Events[len(s.Events)-1].ID != "59" {
		t.Fatal("non-atomic journal")
	}
	view, _ := s.PromptView()
	if len(s.Trail) != 48 || len(s.Contacts) != 16 || len(s.Events) != 24 || len(view.Events) != 6 || len(view.Contacts) != 4 || len(view.Trail) != 6 || view.Contacts[3].Exchanges != 2 {
		t.Fatal("unbounded or duplicated experience")
	}
}

func TestWorldMemoryRetention(t *testing.T) {
	dsn := os.Getenv("INKBLOOM_TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("requires disposable database")
	}
	db, err := sql.Open("pgx", dsn)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	db.SetMaxOpenConns(1)
	if _, err = db.Exec(`SET search_path=pg_temp; CREATE TEMP TABLE ai_player_profiles(id text PRIMARY KEY, enabled boolean, memory_epoch bigint, memories jsonb); INSERT INTO ai_player_profiles VALUES ('ai', true,1,'[{"note":"new","world":"old"},{"note":"old","world":"old"}]')`); err != nil {
		t.Fatal(err)
	}
	migration, err := os.ReadFile("../save/migrations/013_ai_player_memories.sql")
	if err != nil {
		t.Fatal(err)
	}
	for range 2 {
		if _, err = db.Exec(string(migration)); err != nil {
			t.Fatal(err)
		}
	}
	ctx := context.Background()
	raw, err := LoadMemories(ctx, db, "ai", "old", 1)
	var old []Memory
	if err != nil || json.Unmarshal(raw, &old) != nil || len(old) != 2 || old[0].Note != "new" {
		t.Fatal(err, string(raw))
	}
	for _, world := range []string{"A", "B"} {
		for i := range 30 {
			if err := Remember(context.Background(), db, "ai", 1, Memory{Note: fmt.Sprintf("note%d", i), World: world, Important: i == 0}); err != nil {
				t.Fatal(err)
			}
		}
	}
	var total, important int
	if err = db.QueryRow(`SELECT count(*), count(*) FILTER(WHERE payload->>'note'='note0') FROM ai_player_memories WHERE world_id IN ('A','B')`).Scan(&total, &important); err != nil || total != 48 || important != 2 {
		t.Fatal(err, total, important)
	}
	m := Memory{Subject: "船", Kind: "place", FactKey: "位置", Note: "在北边", World: "A", Source: "observed"}
	for _, world := range []string{"A", "B"} {
		m.World = world
		if err = Remember(ctx, db, "ai", 1, m); err != nil {
			t.Fatal(err)
		}
	}
	m.World = "A"
	m.Source = "heard"
	m.Note = "在南边"
	if err = Remember(ctx, db, "ai", 1, m); err != nil {
		t.Fatal(err)
	}
	raw, err = LoadMemories(ctx, db, "ai", "A", 1)
	if err != nil || !strings.Contains(string(raw), "在北边") {
		t.Fatal("hearsay displaced observation", err)
	}
	m.Source = "observed"
	for range 2 {
		if err = Remember(ctx, db, "ai", 1, m); err != nil {
			t.Fatal(err)
		}
	}
	raw, err = LoadMemories(ctx, db, "ai", "A", 1)
	if err != nil || strings.Contains(string(raw), "在北边") || strings.Count(string(raw), "在南边") != 1 || strings.Contains(string(raw), "heard") {
		t.Fatal(err, string(raw))
	}
	raw, err = LoadMemories(ctx, db, "ai", "B", 1)
	if err != nil || !strings.Contains(string(raw), "在北边") {
		t.Fatal("cross-world correction", err)
	}
	if err = db.QueryRow("SELECT count(*) FROM ai_player_memories WHERE superseded").Scan(&total); err != nil || total != 2 {
		t.Fatal(err, total)
	}
}
