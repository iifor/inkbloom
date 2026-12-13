// Package playeragent owns game-agent context independently of the model framework.
package playeragent

import (
	"fmt"
	"math"
	"strings"
)

// Feedback reports observed effects, not whether an intended interaction succeeded.
type Feedback struct {
	Events       []string `json:"events,omitempty"`
	ID           string   `json:"id"`
	Action       string   `json:"action"`
	Source       string   `json:"source,omitempty"`
	Intent       string   `json:"intent,omitempty"`
	Status       string   `json:"status"`
	Reason       string   `json:"reason,omitempty"`
	ElapsedMS    int64    `json:"elapsedMs"`
	Meters       float64  `json:"meters"`
	HPDelta      float64  `json:"hpDelta"`
	Scene        string   `json:"scene"`
	Form         string   `json:"form"`
	SceneChanged bool     `json:"sceneChanged,omitempty"`
	FormChanged  bool     `json:"formChanged,omitempty"`
}

func (f Feedback) Validate() error {
	if len(f.Events) > 6 {
		return fmt.Errorf("too many observed events")
	}
	for _, event := range f.Events {
		if len(event) > 640 {
			return fmt.Errorf("oversized observed event")
		}
	}
	if f.Source != "" && f.Source != "model" && f.Source != "instinct" {
		return fmt.Errorf("invalid feedback source")
	}
	switch f.Status {
	case "running", "input_finished", "interrupted", "not_executed":
	default:
		return fmt.Errorf("invalid feedback status")
	}
	if f.ID == "" || len(f.ID) > 128 || f.Action == "" || len(f.Action) > 64 || len(f.Intent) > 1024 || len(f.Reason) > 512 || len(f.Scene) > 256 || len(f.Form) > 32 || f.ElapsedMS < 0 || f.ElapsedMS > 120000 || math.IsNaN(f.Meters) || math.IsInf(f.Meters, 0) || f.Meters < 0 || f.Meters > 100000 || math.IsNaN(f.HPDelta) || math.IsInf(f.HPDelta, 0) || math.Abs(f.HPDelta) > 100000 {
		return fmt.Errorf("invalid feedback values")
	}
	return nil
}

// MergeFeedback makes retries idempotent and prevents a late running sample from
// overwriting a terminal outcome. Twelve compact receipts bound prompt growth.
func MergeFeedback(history, incoming []Feedback) ([]Feedback, error) {
	if len(incoming) > 12 {
		return nil, fmt.Errorf("too many receipts")
	}
	result := append([]Feedback{}, history...)
	for _, f := range incoming {
		if err := f.Validate(); err != nil {
			return nil, err
		}
		index := -1
		for i := range result {
			if result[i].ID == f.ID {
				index = i
				break
			}
		}
		if index >= 0 {
			old := result[index]
			if old.Status != "running" || f.ElapsedMS < old.ElapsedMS {
				continue
			}
			result[index] = f
		} else {
			result = append(result, f)
		}
	}
	if len(result) > 12 {
		result = result[len(result)-12:]
	}
	return result, nil
}

func FeedbackSummary(history []Feedback) string {
	if len(history) == 0 {
		return "尚无行动反馈。指令发出不代表目标达成。"
	}
	var lines []string
	start := max(0, len(history)-4)
	for _, f := range history[start:] {
		source := "模型"
		if f.Source == "instinct" {
			source = "本能"
		}
		lines = append(lines, fmt.Sprintf("[%s] %s / %s，位移 %.1f 米，生命变化 %+.0f，%s", source, f.Action, f.Status, f.Meters, f.HPDelta, f.Reason))
	}
	return strings.Join(lines, "\n")
}
