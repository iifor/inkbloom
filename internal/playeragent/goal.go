package playeragent

import (
	"fmt"
	"strings"
	"unicode/utf8"
)

// Goal is the model's current plan, distinct from verified game outcomes.
type Goal struct {
	Objective       string `json:"objective"`
	NextStep        string `json:"nextStep"`
	Status          string `json:"status"`
	Obstacle        string `json:"obstacle,omitempty"`
	SourceMessageID string `json:"sourceMessageId,omitempty"`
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
