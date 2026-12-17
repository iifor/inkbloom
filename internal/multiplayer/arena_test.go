package multiplayer

import (
	"encoding/json"
	"strings"
	"testing"
)

// The arena is an instance: joining moves a player into its own scene, leaving puts them back
// among the rest. This runs the rules bundle the Go server ships.
func TestArenaInstanceWithBrowserRules(t *testing.T) {
	e, err := newEngine()
	if err != nil {
		t.Fatal(err)
	}
	defer e.close()
	call := func(name string, args ...any) string {
		t.Helper()
		out, err := e.call(name, args...)
		if err != nil {
			t.Fatal(err)
		}
		return out
	}
	call("init", "arena-test", 7, 3, "")
	hello := `{"name":"one","look":{"character":"courier","skin":0,"hair":1,"accent":5}}`
	call("join", strings.Repeat("a", 64), hello, "")
	// a newcomer only watches until they take a side, which needs a place to stand
	call("command", 1, call("validate", `{"t":"move","p":[0,4,0],"v":[0,0,0],"yaw":0,"pitch":0,"f":1,"scene":{"kind":"wild"}}`))
	call("command", 1, call("validate", `{"t":"patch","seq":1,"patch":{"kind":"chooseFaction","faction":"villager"}}`))
	members := func(action string) int {
		t.Helper()
		raw := call("validate", `{"t":"arena","a":"`+action+`"}`)
		var out []struct {
			Message struct {
				Type  string `json:"t"`
				State *struct {
					Members []json.RawMessage `json:"members"`
				} `json:"state"`
			} `json:"message"`
		}
		if err := json.Unmarshal([]byte(call("command", 1, raw)), &out); err != nil {
			t.Fatal(err)
		}
		for _, d := range out {
			if d.Message.Type == "arena" && d.Message.State != nil {
				return len(d.Message.State.Members)
			}
		}
		t.Fatalf("no arena state after %s: %+v", action, out)
		return -1
	}
	if n := members("join"); n != 1 {
		t.Fatalf("%d in the arena after joining", n)
	}
	if n := members("leave"); n != 0 {
		t.Fatalf("%d in the arena after leaving", n)
	}
	move := call("validate", `{"t":"move","p":[0,4,0],"v":[0,0,0],"yaw":0,"pitch":0,"f":1,"scene":{"kind":"arena"}}`)
	if !strings.Contains(move, `"arena"`) {
		t.Fatalf("arena scene refused: %s", move)
	}
}
