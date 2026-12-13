package playeragent

import (
	"errors"
	"math"
	"slices"
	"strings"
)

type WorldFact struct {
	ID    string `json:"id"`
	Text  string `json:"text"`
	Scene string `json:"scene"`
	At    int64  `json:"at"`
}

// Append only after validating the entire batch. A retry may contain older ids.
func (s *State) ObserveEvents(batch []WorldFact) error {
	if len(batch) > 6 {
		return errors.New("event batch too large")
	}
	for _, e := range batch {
		if e.ID == "" || len(e.ID) > 128 || len(e.Text) > 400 || len(e.Scene) > 256 || e.At < 0 {
			return errors.New("invalid world event")
		}
	}
	if len(batch) == 0 {
		return nil
	}
	events := slices.Clone(s.Events)
	for _, e := range batch {
		if !slices.ContainsFunc(events, func(prev WorldFact) bool { return prev.ID == e.ID }) {
			events = append(events, e)
		}
	}
	s.Events = events[max(0, len(events)-24):]
	return nil
}

// A breadcrumb is a place the character actually occupied, never a remote
// object's live coordinate. No edge is inferred across teleport or scene changes.
type Place struct {
	Scene    string     `json:"scene"`
	Position [3]float64 `json:"position"`
	Seen     []string   `json:"seen,omitempty"`
	Visits   int        `json:"visits"`
}
type Contact struct {
	ID        string `json:"id"`
	Name      string `json:"name"`
	Exchanges int    `json:"messagesReceived"`
	Latest    int64  `json:"lastMet"`
}

func (s *State) Meet(id, name string, at int64) {
	if id == "" || at <= 0 {
		return
	}
	contact := Contact{ID: id, Name: name, Exchanges: 1, Latest: at}
	for i, c := range s.Contacts {
		if c.ID != id {
			continue
		}
		if c.Latest >= at {
			return
		}
		contact.Exchanges += c.Exchanges
		s.Contacts = slices.Delete(s.Contacts, i, i+1)
		break
	}
	s.Contacts = append(s.Contacts, contact)
	if len(s.Contacts) > 16 {
		s.Contacts = s.Contacts[1:]
	}
}

func distance(a, b [3]float64) float64 {
	return math.Hypot(math.Hypot(a[0]-b[0], a[2]-b[2]), a[1]-b[1])
}
func (s *State) Visit(scene string, xyz []float64, seen []string) {
	if scene == "" || len(scene) > 200 || len(xyz) != 3 {
		return
	}
	p := Place{Scene: scene, Position: [3]float64(xyz), Visits: 1}
	for _, v := range xyz {
		if math.Abs(v) > 1e8 {
			return
		}
	}
	for _, name := range seen {
		if name != "" && len(name) <= 192 && !slices.Contains(p.Seen, name) {
			p.Seen = append(p.Seen, name)
		}
		if len(p.Seen) == 3 {
			break
		}
	}
	for i := len(s.Trail) - 1; i >= 0; i-- {
		old := s.Trail[i]
		if old.Scene != scene || distance(old.Position, p.Position) > 5 {
			continue
		}
		if len(p.Seen) == 0 {
			p.Seen = old.Seen
		}
		if i == len(s.Trail)-1 {
			s.Trail[i].Seen = p.Seen
			return
		}
		p.Visits += old.Visits
		s.Trail = slices.Delete(s.Trail, i, i+1)
		break
	}
	s.Trail = append(s.Trail, p)
	if len(s.Trail) > 48 {
		s.Trail = s.Trail[1:]
	}
}

type Guidance struct {
	BlockedAttempts int         `json:"blockedAttempts,omitempty"`
	RepeatedAction  string      `json:"repeatedAction,omitempty"`
	Options         []string    `json:"consider,omitempty"`
	Back            *[3]float64 `json:"back,omitempty"`
	Known           *Place      `json:"known,omitempty"`
}

func (s State) Guidance(scene string, xyz []float64) Guidance {
	var g Guidance
	for i := len(s.History) - 1; i >= max(0, len(s.History)-6); i-- {
		f := s.History[i]
		if f.SceneChanged || f.FormChanged {
			break
		}
		if f.HPDelta < 0 {
			g.Options = append(g.Options, "近期受伤，先评估周围是否安全")
			break
		}
		if f.Source == "instinct" {
			continue
		}
		stalled := f.Status == "interrupted" && (strings.Contains(f.Reason, "受阻") || strings.Contains(f.Reason, "落脚") || strings.Contains(f.Reason, "未观察到") || strings.Contains(f.Reason, "未在时限") || strings.Contains(f.Reason, "离开视野"))
		// Even successful input can leave the player stationary. Intentional
		// waiting, watching and following a stationary partner are excluded.
		switch f.Action {
		case "forward", "left", "right", "back", "explore", "retrace":
			stalled = stalled || f.ElapsedMS >= 1000 && f.Meters < 0.3 && f.Status != "not_executed"
		}
		if !stalled || g.RepeatedAction != "" && f.Action != g.RepeatedAction {
			break
		}
		g.RepeatedAction = f.Action
		g.BlockedAttempts++
	}
	if g.BlockedAttempts >= 2 {
		g.Options = append(g.Options, "同一行为连续受阻，请改变路径、环视或挂起目标")
	}
	if s.Goal != nil && s.Goal.Status == "active" && s.Goal.SourceMessageID != "" {
		g.Options = append(g.Options, "还有来自伙伴的约定，考虑继续履行或向伙伴说明困难")
	}
	if len(xyz) == 3 {
		here := [3]float64(xyz)
		for i := len(s.Trail) - 1; i >= 0; i-- {
			p := s.Trail[i]
			if p.Scene != scene {
				continue
			}
			d := distance(p.Position, here)
			if d < 5 {
				continue
			}
			if g.Back == nil && i == len(s.Trail)-2 && d <= 40 {
				g.Back = &p.Position
			}
			if s.Goal != nil && g.Known == nil {
				for _, landmark := range p.Seen {
					if strings.Contains(s.Goal.Objective+s.Goal.NextStep, landmark) {
						g.Known = &p
						break
					}
				}
			}
		}
	}
	if len(s.Trail) > 0 && s.Trail[len(s.Trail)-1].Visits >= 3 {
		g.Options = append(g.Options, "多次返回此地，可尝试没走过的方向")
	}
	if len(g.Options) == 0 && (s.Goal == nil || s.Goal.Status == "completed" || s.Goal.Status == "abandoned") {
		if len(s.Contacts) > 0 {
			g.Options = append(g.Options, "可以留意熟悉的伙伴，交流新的发现")
		}
		g.Options = append(g.Options, "可从沿途见闻中挑选尚未调查的线索")
	}
	return g
}
