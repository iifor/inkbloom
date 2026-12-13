package admin

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"inkbloom/internal/traveller"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func sendDelta(w http.ResponseWriter, part string) {
	b, _ := json.Marshal(part)
	fmt.Fprintf(w, "data: {\"choices\":[{\"index\":0,\"delta\":{\"content\":%s}}]}\r\n\r\n", b)
	w.(http.Flusher).Flush()
}

func TestSkillTargetValidation(t *testing.T) {
	for _, name := range []string{"follow", "approach", "talkTo", "interactWith", "explore", "inspect", "retreat", "waitFor"} {
		cmd := aiCommand{Action: name}
		target := name == "approach" || name == "follow" || name == "interactWith" || name == "talkTo"
		if (cmd.validate(nil, false) == "") == target {
			t.Fatal(name)
		}
		cmd.TargetID = 1
		if (cmd.validate(nil, false) == "") != target || cmd.validate(map[string]string{"wait": ""}, false) == "" {
			t.Fatal(name)
		}
	}
}

func TestFirstControl(t *testing.T) {
	for _, bad := range []string{`{"control":{"action":"forward","ms":1`, `{"action":"forward","ms":10}`, `{"intent":"control","control":{"action":"wait"}}`, `{"control":null}`, `{"control":{"action":"wait","bad":1}}`} {
		if _, ok := firstControl(bad); ok {
			t.Fatal("partial or ambiguous action", bad)
		}
	}
	c, ok := firstControl(`{"control":{"action":"forward","right":-12.5,"ms":1200,"targetId":3},"intent":"unfin`)
	if !ok || c.MS == nil || *c.MS != 1200 || c.Right != -12.5 || c.TargetID != 3 {
		t.Fatal(c)
	}
	if c.validate(map[string]string{"wait": ""}, false) == "" {
		t.Fatal("unavailable action")
	}
	c.Right = 181
	if c.validate(nil, false) == "" {
		t.Fatal("out of range action")
	}
}

func TestAIStreamEarlyFlush(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	tail := make(chan struct{})
	reserved := make(chan bool, 1)
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var body struct{ Stream bool }
		if json.NewDecoder(r.Body).Decode(&body) != nil || !body.Stream {
			t.Error("no stream requested")
		}
		w.Header().Set("Content-Type", "text/event-stream; charset=utf-8")
		sendDelta(w, `{"control":{"action":"forward","ms":2`)
		sendDelta(w, `500,"right":30}`)
		select {
		case <-tail:
		case <-r.Context().Done():
			return
		case <-ctx.Done():
			return
		}
		sendDelta(w, `,"intent":"前进"}`)
		fmt.Fprint(w, "data: {\"choices\":[],\"usage\":{\"prompt_tokens\":10,\"completion_tokens\":7}}\n\ndata: [DONE]\n\n")
	}))
	defer upstream.Close()
	endpoint := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		out := decisionOutput{w: w}
		tr := traveller.Trace{ID: "x", Started: time.Now().Add(-time.Millisecond)}
		reply, err := out.run(r.Context(), modelConfig{Model: "test", BaseURL: upstream.URL}, &tr, "prompt", "{}", true, 3, func(cmd aiCommand) error {
			reserved <- cmd.MS != nil && *cmd.MS == 2500
			return nil
		})
		if err != nil || !strings.Contains(reply, "前进") || tr.Usage == nil || *tr.Usage.Completion != 7 || tr.FirstActionMS < 1 {
			t.Error("lost stream tail", err, reply, tr)
			return
		}
		out.finish(map[string]string{"id": tr.ID, "intent": "前进"})
	}))
	defer endpoint.Close()
	req, _ := http.NewRequestWithContext(ctx, "GET", endpoint.URL, nil)
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	reader := bufio.NewReader(resp.Body)
	line, err := reader.ReadString('\n')
	close(tail)
	if err != nil || !strings.Contains(line, `"type":"action"`) || !strings.Contains(line, `"ms":2500`) || !strings.Contains(line, `"contextEpoch":3`) || !<-reserved {
		t.Fatal("no validated action before tail", line, err)
	}
	final, err := io.ReadAll(reader)
	if err != nil || !strings.Contains(string(final), `"type":"done"`) || strings.Contains(string(final), `"type":"action"`) {
		t.Fatal("missing or duplicated result", string(final), err)
	}
}

func TestAIStreamCancellationAndRefusedReservation(t *testing.T) {
	for _, fail := range []bool{false, true} {
		ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
		stopped := make(chan struct{})
		upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			defer close(stopped)
			io.Copy(io.Discard, r.Body)
			w.Header().Set("Content-Type", "text/event-stream")
			sendDelta(w, `{"control":{"action":"wait"}`)
			select {
			case <-r.Context().Done():
			case <-time.After(4 * time.Second):
				t.Error("upstream left running")
			}
		}))
		w := httptest.NewRecorder()
		out := decisionOutput{w: w}
		_, err := out.run(ctx, modelConfig{Model: "test", BaseURL: upstream.URL}, &traveller.Trace{Started: time.Now()}, "prompt", "{}", true, 0, func(aiCommand) error {
			if fail {
				return errors.New("stale")
			}
			cancel()
			return context.Canceled
		})
		cancel()
		if err == nil || w.Body.Len() != 0 {
			t.Fatal("unexpected action after cancellation or stale epoch")
		}
		select {
		case <-stopped:
		case <-time.After(time.Second):
			t.Fatal("did not cancel upstream")
		}
		upstream.Close()
	}
}

func TestAIStreamFallbackAndDisconnect(t *testing.T) {
	r := strings.NewReader("data: {\"choices\":[{\"delta\":{\"content\":\"partial\"}}]}\n\n")
	if readAIStream(r, &traveller.Trace{}, nil) == nil {
		t.Fatal("truncated SSE accepted")
	}
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		if strings.Contains(string(body), `"stream":true`) {
			http.Error(w, "stream unsupported", 400)
			return
		}
		fmt.Fprint(w, `{"choices":[{"message":{"content":"{\"action\":\"wait\"}"}}]}`)
	}))
	defer upstream.Close()
	out := decisionOutput{w: httptest.NewRecorder()}
	got, err := out.run(context.Background(), modelConfig{Model: "test", BaseURL: upstream.URL}, &traveller.Trace{}, "prompt", "{}", true, 0, func(aiCommand) error { t.Error("unexpected early input"); return nil })
	if err != nil || got != `{"action":"wait"}` {
		t.Fatal(got, err)
	}
}
