package playeragent

import (
	"fmt"
	"strings"
	"unicode/utf8"
)

// Goal is the model's current plan, distinct from verified game outcomes.
type Goal struct {
	ID              string `json:"id,omitempty"`
	Operation       string `json:"operation,omitempty"`
	Objective       string `json:"objective"`
	NextStep        string `json:"nextStep"`
	Status          string `json:"status"`
	Obstacle        string `json:"obstacle,omitempty"`
	SourceMessageID string `json:"sourceMessageId,omitempty"`
}

// ChangeGoal resolves identity before accepting any edit. Legacy clients without
// ids can still update an objective by name. Only the server issues new ids.
func (s *State) ChangeGoal(next *Goal, detour bool, id string) bool {
	if next == nil {
		return false
	}
	old := s.Goal
	same := old != nil && (next.ID != "" && next.ID == old.ID || next.ID == "" && old.Objective == next.Objective)
	fail := func(reason string) bool { s.GoalNotice = reason; return false }
	if next.ID != "" && !same {
		return fail("目标编号已过期，请核对当前目标")
	}
	op := next.Operation
	next.Operation = ""
	switch op {
	case "":
	case "create", "suspend":
		if next.ID != "" {
			return fail("新目标由游戏分配编号")
		}
		same = false
		detour = detour || op == "suspend"
		if detour && (old == nil || old.Status != "active" && old.Status != "blocked") {
			return fail("当前没有可以挂起的目标")
		}
	case "update", "complete", "abandon", "resume":
		if !same {
			return fail("目标编号不匹配")
		}
	default:
		return fail("未知目标操作")
	}
	if op == "resume" && len(s.Suspended) == 0 {
		return fail("没有挂起的目标")
	}
	if same {
		next.ID = old.ID
		if next.Objective == "" {
			next.Objective = old.Objective
		}
		if next.SourceMessageID == "" {
			next.SourceMessageID = old.SourceMessageID
		}
		if op == "update" {
			if next.NextStep == "" {
				next.NextStep = old.NextStep
			}
			if next.Status == "" {
				next.Status = old.Status
			}
			if next.Status == "blocked" && next.Obstacle == "" {
				next.Obstacle = old.Obstacle
			}
		}
	} else {
		next.ID = id
	}
	switch op {
	case "complete":
		next.Status = "completed"
	case "abandon", "resume":
		next.Status = "abandoned"
	case "create", "suspend", "update":
		if next.Status == "" {
			next.Status = "active"
		}
	}
	if next.Normalize() != nil {
		return fail("目标内容无效")
	}
	if next.Status == "completed" || next.Status == "abandoned" {
		if (old != nil || op != "") && !same {
			return fail("结束目标时请携带当前目标编号")
		}
		if same && len(s.Suspended) > 0 {
			i := len(s.Suspended) - 1
			parent := s.Suspended[i]
			s.Suspended = s.Suspended[:i]
			s.Goal = &parent
			s.GoalNotice = "已恢复上一目标"
			return true
		}
	} else if detour && old != nil && !same && (old.Status == "active" || old.Status == "blocked") {
		if len(s.Suspended) >= 4 {
			return fail("挂起目标已满，本次未切换")
		}
		s.Suspended = append(s.Suspended, *old)
	}
	s.Goal = next
	s.GoalNotice = ""
	return true
}

func (g *Goal) Normalize() error {
	g.Objective = strings.TrimSpace(g.Objective)
	g.NextStep = strings.TrimSpace(g.NextStep)
	g.Obstacle = strings.TrimSpace(g.Obstacle)
	if g.Objective == "" || utf8.RuneCountInString(g.Objective) > 240 || utf8.RuneCountInString(g.NextStep) > 240 || utf8.RuneCountInString(g.Obstacle) > 240 || len(g.SourceMessageID) > 128 {
		return fmt.Errorf("invalid goal text")
	}
	switch g.Status {
	case "active", "blocked", "completed", "abandoned":
		return nil
	}
	return fmt.Errorf("invalid goal status")
}
