package conversation

import (
	"context"
	"database/sql"
	"fmt"
	_ "github.com/jackc/pgx/v5/stdlib"
	"os"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

func TestConcurrentRoomBudgetTransaction(t *testing.T) {
	dsn := os.Getenv("INKBLOOM_TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("requires disposable database")
	}
	db, err := sql.Open("pgx", dsn)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	schema, err := os.ReadFile("../save/migrations/012_ai_conversations.sql")
	if err != nil {
		t.Fatal(err)
	}
	if _, err = db.Exec(string(schema)); err != nil {
		t.Fatal(err)
	}
	world := fmt.Sprint("conversation-test-", time.Now().UnixNano())
	defer db.Exec(`DELETE FROM ai_conversation_worlds WHERE world_id=$1`, world)
	actors := map[string]Actor{}
	for i := 0; i < 32; i++ {
		id := fmt.Sprint(i)
		actors[id] = Actor{ID: id, Name: id, Party: "party", Scene: "wild", Alive: true}
	}
	n := time.Now()
	var accepted atomic.Int32
	var wg sync.WaitGroup
	for i := 0; i < 16; i++ {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			ctx := context.Background()
			tx, e := db.BeginTx(ctx, nil)
			if e != nil {
				t.Error(e)
				return
			}
			defer tx.Rollback()
			s, e := Load(ctx, tx, world)
			if e != nil {
				t.Error(e)
				return
			}
			from, to := fmt.Sprint(i*2), fmt.Sprint(i*2+1)
			v := s.Prepare(n, actors, from)
			var event string
			for _, c := range v.Candidates {
				if c.ID == to {
					event = c.Event
				}
			}
			ok, _ := s.Commit(n, actors, v, &Speech{To: to, Event: event, Text: "同行吗"}, fmt.Sprint(i))
			if e = Save(ctx, tx, world, s); e != nil {
				t.Error(e)
				return
			}
			if e = tx.Commit(); e != nil {
				t.Error(e)
				return
			}
			if ok {
				accepted.Add(1)
			}
		}(i)
	}
	wg.Wait()
	if accepted.Load() != 12 {
		t.Fatalf("concurrent budget: accepted %d", accepted.Load())
	}
}
