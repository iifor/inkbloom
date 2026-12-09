package playeragent

import (
	"strings"
	"testing"
)

func TestInstinctFeedbackPreservesGoalAndModelPending(t *testing.T) {
	s := State{Goal: &Goal{Objective: "前往村庄", Status: "active"}, Pending: &Pending{ID: "model-1", Action: "forward"}}
	f := Feedback{ID: "reflex-1", Source: "instinct", Action: "retaliate", Status: "input_finished", HPDelta: -5, Meters: 1.2}
	if err := s.Observe([]Feedback{f}); err != nil {
		t.Fatal(err)
	}
	if s.Pending == nil || s.Goal.Objective != "前往村庄" {
		t.Fatal("reflex must not overwrite model strategy or its pending receipt")
	}
	if !strings.Contains(FeedbackSummary(s.History), "[本能]") {
		t.Fatal("source missing in context summary")
	}
	if err := s.Observe([]Feedback{{ID: "model-1", Action: "forward", Status: "interrupted", Source: "model"}}); err != nil {
		t.Fatal(err)
	}
	if s.Pending != nil {
		t.Fatal("interrupted model input still pending")
	}
	f.Source = "unknown"
	if f.Validate() == nil {
		t.Fatal("accepted unknown source")
	}
	f.Source = ""
	if f.Validate() != nil {
		t.Fatal("old clients must remain compatible")
	}
}
