// Package conversation owns bounded AI-to-AI exchanges. It never invokes a model.
package conversation

import (
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"math"
	"sort"
	"strings"
	"time"
	"unicode/utf8"
)

const MaxMessages = 6
const Duration = 90 * time.Second
const PairCooldown = 3 * time.Minute

type Actor struct {
	ID       string     `json:"id"`
	Name     string     `json:"name"`
	Party    string     `json:"-"`
	Scene    string     `json:"-"`
	Epoch    int64      `json:"-"`
	Peer     int        `json:"peer"`
	Position [3]float64 `json:"-"`
	Alive    bool       `json:"-"`
}
type Message struct {
	ID            string `json:"id"`
	Sender        string `json:"sender"`
	Name          string `json:"name"`
	Recipient     string `json:"recipient"`
	RecipientName string `json:"recipientName"`
	Peer          int    `json:"peer"`
	Text          string `json:"text"`
	At            int64  `json:"at"`
	End           bool   `json:"end"`
}
type Thread struct {
	ID       string            `json:"id"`
	A        string            `json:"a"`
	B        string            `json:"b"`
	Party    string            `json:"party"`
	Scene    string            `json:"scene"`
	EpochA   int64             `json:"epochA"`
	EpochB   int64             `json:"epochB"`
	Started  int64             `json:"started"`
	Closed   int64             `json:"closed,omitempty"`
	Reason   string            `json:"reason,omitempty"`
	Messages []Message         `json:"messages"`
	Pending  string            `json:"pending,omitempty"`
	Attempts int               `json:"attempts"`
	Read     map[string]string `json:"read"`
}
type Pair struct {
	Until int64           `json:"until"`
	Used  map[string]bool `json:"used"`
}
type State struct {
	Threads []*Thread         `json:"threads"`
	Pairs   map[string]*Pair  `json:"pairs"`
	Starts  map[string]int64  `json:"starts"`
	Events  map[string]string `json:"events"`
}
type Candidate struct {
	ID     string `json:"id"`
	Name   string `json:"name"`
	Event  string `json:"event"`
	Reason string `json:"reason"`
}
type View struct {
	Self         string      `json:"self"`
	Candidates   []Candidate `json:"candidates"`
	Conversation string      `json:"conversation,omitempty"`
	ReplyTo      string      `json:"replyTo,omitempty"`
	Messages     []Message   `json:"messages,omitempty"`
	Remaining    int         `json:"remaining"`
	Deadline     int64       `json:"deadline,omitempty"`
	CanReply     bool        `json:"canReply"`
	ReadThread   string      `json:"-"`
	ReadMessage  string      `json:"-"`
}
type Speech struct {
	To           string `json:"to"`
	Event        string `json:"event,omitempty"`
	Conversation string `json:"conversation,omitempty"`
	ReplyTo      string `json:"replyTo,omitempty"`
	Text         string `json:"text"`
	End          bool   `json:"end,omitempty"`
}
type Notice struct {
	ID       string    `json:"id"`
	Messages []Message `json:"messages"`
	Closed   int64     `json:"closed,omitempty"`
	Reason   string    `json:"reason,omitempty"`
}

func stamp(t time.Time) int64 { return t.UnixMilli() }
func pairKey(a, b string) string {
	if a > b {
		a, b = b, a
	}
	return a + ":" + b
}
func hash(text string) string { h := sha256.Sum256([]byte(text)); return hex.EncodeToString(h[:12]) }
func (s *State) init() {
	if s.Pairs == nil {
		s.Pairs = map[string]*Pair{}
	}
	if s.Starts == nil {
		s.Starts = map[string]int64{}
	}
	if s.Events == nil {
		s.Events = map[string]string{}
	}
}
func (s *State) pair(a, b string) *Pair {
	s.init()
	k := pairKey(a, b)
	if s.Pairs[k] == nil {
		s.Pairs[k] = &Pair{Used: map[string]bool{}}
	}
	return s.Pairs[k]
}
func (s *State) close(t *Thread, now int64, reason string) {
	if t.Closed != 0 {
		return
	}
	t.Closed = now
	t.Reason = reason
	t.Pending = ""
	s.pair(t.A, t.B).Until = now + PairCooldown.Milliseconds()
}
func (s *State) active(id string) *Thread {
	for _, t := range s.Threads {
		if t.Closed == 0 && (t.A == id || t.B == id) {
			return t
		}
	}
	return nil
}
func compatible(a, b Actor) bool {
	return a.ID != "" && b.ID != "" && a.Party != "" && a.Party == b.Party && a.Scene == b.Scene && a.Alive && b.Alive
}
func near(a, b Actor) bool {
	d := 0.
	for i := range a.Position {
		x := a.Position[i] - b.Position[i]
		d += x * x
	}
	return !math.IsNaN(d) && d <= 225
}

// Sync closes unavailable/expired exchanges and drops old UI history. Pair/trigger
// ledgers deliberately survive reconnect, history pruning and memory clears.
func (s *State) Sync(now time.Time, actors map[string]Actor) {
	s.init()
	n := stamp(now)
	kept := s.Threads[:0]
	for _, t := range s.Threads {
		if t.Read == nil {
			t.Read = map[string]string{}
		}
		a, b := actors[t.A], actors[t.B]
		if t.Closed == 0 {
			if !compatible(a, b) || a.Scene != t.Scene || a.Party != t.Party || a.Epoch != t.EpochA || b.Epoch != t.EpochB {
				s.close(t, n, "unavailable")
			} else if n >= t.Started+Duration.Milliseconds() {
				s.close(t, n, "expired")
			}
		}
		if t.Closed == 0 || n-t.Closed < 7*24*time.Hour.Milliseconds() {
			kept = append(kept, t)
		}
	}
	s.Threads = kept
	// Bound the hot transactional row; cooldown/event ledgers are separate and
	// survive this pruning. At most 12 new threads fit in the rolling minute.
	if len(s.Threads) > 64 {
		s.Threads = s.Threads[len(s.Threads)-64:]
	}
}
func (s *State) budget(id string, n int64) bool {
	total, own := 0, 0
	for _, t := range s.Threads {
		for _, m := range t.Messages {
			if m.At > n-60000 {
				total++
				if m.Sender == id {
					own++
				}
			}
		}
	}
	return total < 12 && own < 4
}
func (s *State) triggers(me, other Actor) []Candidate {
	out := []Candidate{{other.ID, other.Name, hash("encounter:" + pairKey(me.ID, other.ID) + ":" + me.Scene), "在这里相遇，可询问或分享见闻"}}
	if e := s.Events[me.ID]; e != "" {
		out = append(out, Candidate{other.ID, other.Name, hash("result:" + me.ID + ":" + other.ID + ":" + e), "上一个目标有新的结果，可反馈约定"})
	}
	return out
}

// Count only a failed inference for the same still-pending message. Reading the
// inbox, cancellations and rate limits must leave the reply opportunity intact.
func (s *State) InferenceFailed(now time.Time, view View) bool {
	t := s.active(view.Self)
	if !view.CanReply || t == nil || t.ID != view.Conversation || t.Pending != view.Self || len(t.Messages) == 0 || t.Messages[len(t.Messages)-1].ID != view.ReplyTo {
		return false
	}
	t.Attempts++
	if t.Attempts >= 2 {
		s.close(t, stamp(now), "model_failure")
	}
	return true
}

// Prepare runs in the existing decision request without starting another inference.
func (s *State) Prepare(now time.Time, actors map[string]Actor, id string) View {
	s.Sync(now, actors)
	n := stamp(now)
	me := actors[id]
	v := View{Self: id, Candidates: []Candidate{}}
	if me.ID == "" {
		return v
	}
	if t := s.active(id); t != nil {
		v.Conversation = t.ID
		v.Deadline = t.Started + Duration.Milliseconds()
		v.Remaining = MaxMessages - len(t.Messages)
		v.Messages = append([]Message{}, t.Messages...)
		if t.Pending == id {
			v.ReplyTo = t.Messages[len(t.Messages)-1].ID
			v.CanReply = true
		}
		return v
	}
	// A terminal statement remains readable once, but carries no reply permission.
	for i := len(s.Threads) - 1; i >= 0; i-- {
		t := s.Threads[i]
		if t.A != id && t.B != id || len(t.Messages) == 0 || t.Party != me.Party {
			continue
		}
		epoch := t.EpochA
		if t.B == id {
			epoch = t.EpochB
		}
		last := t.Messages[len(t.Messages)-1]
		if epoch == me.Epoch && last.Recipient == id && t.Read[id] != last.ID {
			v.ReadThread = t.ID
			v.ReadMessage = last.ID
			v.Messages = append([]Message{}, t.Messages...)
			return v
		}
	}
	if !me.Alive || n-s.Starts[id] < 90000 || !s.budget(id, n) {
		return v
	}
	ids := make([]string, 0, len(actors))
	for key := range actors {
		ids = append(ids, key)
	}
	sort.Strings(ids)
	for _, otherID := range ids {
		other := actors[otherID]
		if otherID == id || !compatible(me, other) || !near(me, other) || s.active(otherID) != nil {
			continue
		}
		p := s.pair(id, otherID)
		if n < p.Until {
			continue
		}
		for _, c := range s.triggers(me, other) {
			if !p.Used[c.Event] {
				v.Candidates = append(v.Candidates, c)
				break
			}
		}
	}
	if len(v.Candidates) > 0 {
		v.Remaining = MaxMessages
	}
	return v
}

// Commit must run with the agent state and budget row locked in one transaction.
// The offered view is the server's inference snapshot, never client/model input.
func (s *State) Commit(now time.Time, actors map[string]Actor, view View, speech *Speech, decisionID string) (bool, string) {
	s.Sync(now, actors)
	n := stamp(now)
	id := view.Self
	me := actors[id]
	for _, th := range s.Threads {
		if th.ID == view.ReadThread {
			th.Read[id] = view.ReadMessage
		}
	}
	for _, t := range s.Threads {
		for _, m := range t.Messages {
			if m.ID == decisionID {
				return true, ""
			}
		}
	}
	var t *Thread
	if view.CanReply {
		t = s.active(id)
		if t == nil || t.ID != view.Conversation || t.Pending != id || t.Messages[len(t.Messages)-1].ID != view.ReplyTo {
			return false, "对话已结束或消息已处理"
		}
		t.Read[id] = view.ReplyTo
		if speech == nil {
			s.close(t, n, "no_reply")
			return false, ""
		}
	} else if speech == nil {
		return false, ""
	}
	reject := func(reason string) (bool, string) {
		if t != nil {
			s.close(t, n, "declined")
		}
		return false, reason
	}
	speech.Text = strings.TrimSpace(speech.Text)
	if speech.Text == "" || utf8.RuneCountInString(speech.Text) > 160 {
		return reject("发言正文无效")
	}
	other := actors[speech.To]
	if !compatible(me, other) || speech.To == id {
		return reject("伙伴已离开或不可交流")
	}
	if !s.budget(id, n) {
		if t != nil {
			s.close(t, n, "rate_limited")
		}
		return false, "交流频率已达上限"
	}
	if t != nil {
		last := t.Messages[len(t.Messages)-1]
		if speech.Conversation != t.ID || speech.ReplyTo != view.ReplyTo || speech.To != last.Sender {
			return reject("回复对象或消息不匹配")
		}
	} else {
		if speech.Conversation != "" || speech.ReplyTo != "" || s.active(id) != nil || s.active(other.ID) != nil || !near(me, other) || n-s.Starts[id] < 90000 || n < s.pair(id, other.ID).Until {
			return reject("当前不能开启对话")
		}
		offered := false
		for _, c := range view.Candidates {
			if c.ID == other.ID && c.Event == speech.Event {
				offered = true
			}
		}
		valid := false
		for _, c := range s.triggers(me, other) {
			if c.Event == speech.Event {
				valid = true
			}
		}
		if !offered || !valid || s.pair(id, other.ID).Used[speech.Event] {
			return reject("没有新的交流事件")
		}
		s.pair(id, other.ID).Used[speech.Event] = true
		s.Starts[id] = n
		t = &Thread{ID: decisionID, A: id, B: other.ID, Party: me.Party, Scene: me.Scene, EpochA: me.Epoch, EpochB: other.Epoch, Started: n, Read: map[string]string{}}
		s.Threads = append(s.Threads, t)
	}
	t.Messages = append(t.Messages, Message{decisionID, id, me.Name, other.ID, other.Name, me.Peer, speech.Text, n, speech.End})
	t.Pending = other.ID
	t.Attempts = 0
	if speech.End {
		s.close(t, n, "resolved")
	} else if len(t.Messages) >= MaxMessages {
		s.close(t, n, "turn_limit")
	}
	return true, ""
}
func (s *State) GoalResult(id, objective, status string) {
	if status == "completed" || status == "blocked" || status == "abandoned" {
		s.init()
		s.Events[id] = hash(fmt.Sprint(objective, ":", status))
	}
}
func (s *State) Feed(id string, epoch int64, party string) []Notice {
	out := []Notice{}
	for i := len(s.Threads) - 1; i >= 0 && len(out) < 12; i-- {
		t := s.Threads[i]
		if t.Party == party && (t.A == id && t.EpochA == epoch || t.B == id && t.EpochB == epoch) {
			out = append(out, Notice{t.ID, t.Messages, t.Closed, t.Reason})
		}
	}
	return out
}
