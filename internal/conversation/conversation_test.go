package conversation

import (
	"encoding/json"
	"fmt"
	"testing"
	"time"
)

func fixtures() (*State, map[string]Actor, time.Time) {
	return &State{}, map[string]Actor{"a": {ID: "a", Name: "甲", Party: "host", Scene: "wild", Alive: true}, "b": {ID: "b", Name: "乙", Party: "host", Scene: "wild", Position: [3]float64{3, 0, 0}, Alive: true}}, time.Unix(1700000000, 0)
}
func say(t *testing.T, s *State, actors map[string]Actor, now time.Time, from, to, id string, end bool) View {
	t.Helper()
	v := s.Prepare(now, actors, from)
	sp := &Speech{To: to, Text: "我们沿河探索吧", End: end, Conversation: v.Conversation, ReplyTo: v.ReplyTo}
	if !v.CanReply {
		for _, c := range v.Candidates {
			if c.ID == to {
				sp.Event = c.Event
				break
			}
		}
	}
	if ok, why := s.Commit(now, actors, v, sp, id); !ok {
		t.Fatalf("%s -> %s: %s; view=%+v", from, to, why, v)
	}
	return v
}
func TestEndlessRepliesAreBoundedAcrossReconnect(t *testing.T) {
	s, a, n := fixtures()
	for i := 0; i < 6; i++ {
		from, to := "a", "b"
		if i%2 == 1 {
			from, to = to, from
		}
		say(t, s, a, n.Add(time.Duration(i)*time.Second), from, to, fmt.Sprint(i), false)
	}
	if s.Threads[0].Reason != "turn_limit" || len(s.Threads[0].Messages) != 6 {
		t.Fatal(s.Threads)
	}
	// Simulate persisted state loaded after a server restart.
	raw, _ := json.Marshal(s)
	s = &State{}
	json.Unmarshal(raw, s)
	for _, id := range []string{"a", "b"} {
		v := s.Prepare(n.Add(10*time.Second), a, id)
		s.Commit(n.Add(10*time.Second), a, v, nil, "read"+id)
		v = s.Prepare(n.Add(20*time.Second), a, id)
		if len(v.Candidates) != 0 || v.CanReply {
			t.Fatal("cooldown bypass", v)
		}
		v = s.Prepare(n.Add(5*time.Minute), a, id)
		if len(v.Candidates) != 0 {
			t.Fatal("unchanged encounter restarted", v)
		}
	}
	s.GoalResult("a", "渡河", "blocked")
	v := s.Prepare(n.Add(5*time.Minute), a, "a")
	if len(v.Candidates) != 1 {
		t.Fatal("new goal result lost", v)
	}
}
func TestTerminalReadSilenceAndLateResults(t *testing.T) {
	s, a, n := fixtures()
	say(t, s, a, n, "a", "b", "one", true)
	v := s.Prepare(n.Add(time.Second), a, "b")
	if v.CanReply || len(v.Messages) != 1 || len(v.Candidates) != 0 {
		t.Fatal(v)
	}
	// A failed inference doesn't consume the terminal message.
	again := s.Prepare(n.Add(2*time.Second), a, "b")
	if len(again.Messages) != 1 {
		t.Fatal("lost terminal message")
	}
	s.Commit(n.Add(2*time.Second), a, v, nil, "silent")
	if len(s.Prepare(n.Add(3*time.Second), a, "b").Messages) != 0 {
		t.Fatal("replayed terminal message")
	}
	s, a, n = fixtures()
	say(t, s, a, n, "a", "b", "one", false)
	v = s.Prepare(n.Add(time.Second), a, "b")
	if ok, _ := s.Commit(n.Add(91*time.Second), a, v, &Speech{To: "a", Conversation: v.Conversation, ReplyTo: v.ReplyTo, Text: "迟到"}, "late"); ok {
		t.Fatal("late reply accepted")
	}
	if len(s.Threads[0].Messages) != 1 || s.Threads[0].Reason != "expired" {
		t.Fatal(s.Threads)
	}
	s, a, n = fixtures()
	say(t, s, a, n, "a", "b", "one", false)
	v = s.Prepare(n.Add(time.Second), a, "b")
	s.Commit(n.Add(time.Second), a, v, nil, "silence")
	if s.Threads[0].Reason != "no_reply" {
		t.Fatal("silence didn't close")
	}
}
func TestIsolationClearAndAttempts(t *testing.T) {
	s, a, n := fixtures()
	b := a["b"]
	b.Party = "other"
	a["b"] = b
	if len(s.Prepare(n, a, "a").Candidates) != 0 {
		t.Fatal("cross invitation")
	}
	b.Party = "host"
	b.Position = [3]float64{16, 0, 0}
	a["b"] = b
	if len(s.Prepare(n, a, "a").Candidates) != 0 {
		t.Fatal("out of range")
	}
	b.Position = [3]float64{1, 0, 0}
	a["b"] = b
	say(t, s, a, n, "a", "b", "one", false)
	s.Prepare(n.Add(time.Second), a, "b")
	s.Prepare(n.Add(2*time.Second), a, "b")
	v := s.Prepare(n.Add(3*time.Second), a, "b")
	stale := v
	stale.ReplyTo = "previous"
	if !v.CanReply || s.InferenceFailed(n, stale) || s.Threads[0].Attempts != 0 {
		t.Fatal("preparing or stale reply consumed attempts")
	}
	if !s.InferenceFailed(n.Add(3*time.Second), v) || !s.Prepare(n.Add(3*time.Second), a, "b").CanReply || !s.InferenceFailed(n.Add(3*time.Second), v) || s.Threads[0].Reason != "model_failure" || s.InferenceFailed(n, v) {
		t.Fatal("failed inference budget")
	}
	b.Epoch++
	a["b"] = b
	v = s.Prepare(n.Add(4*time.Second), a, "b")
	if len(v.Messages) > 0 || len(s.Feed("b", b.Epoch, b.Party)) > 0 {
		t.Fatal("clear resurrected context")
	}
	if len(v.Candidates) > 0 {
		t.Fatal("clear reset cooldown")
	}
}
func TestReplayedDecisionAndForgedReply(t *testing.T) {
	s, a, n := fixtures()
	v := say(t, s, a, n, "a", "b", "one", false)
	if ok, _ := s.Commit(n, a, v, &Speech{Text: "replay"}, "one"); !ok || len(s.Threads[0].Messages) != 1 {
		t.Fatal("duplicate commit")
	}
	v = s.Prepare(n.Add(time.Second), a, "b")
	if ok, _ := s.Commit(n.Add(time.Second), a, v, &Speech{To: "a", ReplyTo: "forged", Conversation: v.Conversation, Text: "hi"}, "two"); ok {
		t.Fatal("forged reply")
	}
}
func TestSharedRollingBudgetStopsPartnerRotation(t *testing.T) {
	s, _, n := fixtures()
	a := map[string]Actor{}
	for i := 0; i < 26; i++ {
		id := fmt.Sprint(i)
		a[id] = Actor{ID: id, Name: id, Party: "host", Scene: "wild", Alive: true}
	}
	for i := 0; i < 12; i++ {
		say(t, s, a, n, fmt.Sprint(i*2), fmt.Sprint(i*2+1), fmt.Sprint(i), false)
	}
	v := s.Prepare(n, a, "24")
	if len(v.Candidates) > 0 {
		t.Fatal("room budget bypass")
	}
	if len(s.Prepare(n.Add(61*time.Second), a, "24").Candidates) == 0 {
		t.Fatal("rolling window didn't expire")
	}
}

func TestInvitationChangeHidesPreviousConversation(t *testing.T) {
	s, actors, now := fixtures()
	v := s.Prepare(now, actors, "a")
	if len(v.Candidates) == 0 || v.Remaining != MaxMessages {
		t.Fatal("new conversation must expose its available turn budget")
	}
	say(t, s, actors, now, "a", "b", "one", true)
	b := actors["b"]
	b.Party = "different-inviter"
	actors["b"] = b
	v = s.Prepare(now.Add(time.Second), actors, "b")
	if len(v.Messages) != 0 || len(s.Feed("b", b.Epoch, b.Party)) != 0 {
		t.Fatal("new inviter can read previous party conversation")
	}
}
