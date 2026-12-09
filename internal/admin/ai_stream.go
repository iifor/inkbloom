package admin

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"inkbloom/internal/playeragent"
	"inkbloom/internal/traveller"
	"io"
	"math"
	"net/http"
	"strings"
	"time"
)

type aiCommand struct {
	Action   string  `json:"action"`
	Intent   string  `json:"intent,omitempty"`
	MS       *int    `json:"ms,omitempty"`
	Right    float64 `json:"right"`
	Up       float64 `json:"up"`
	TargetID int     `json:"targetId,omitempty"`
}

func (cmd aiCommand) validate(actions map[string]string, social bool) string {
	if cmd.Action == "" && !social || len(cmd.Action) > 64 || len(cmd.Intent) > 1024 || cmd.MS != nil && (*cmd.MS < 0 || *cmd.MS > 12000) || math.Abs(cmd.Right) > 180 || math.Abs(cmd.Up) > 85 || cmd.TargetID < 0 || cmd.TargetID > 0 && cmd.Action != "forward" {
		return "模型未返回有效动作"
	}
	if actions != nil && cmd.Action != "" {
		if _, ok := actions[cmd.Action]; !ok {
			return "模型返回当前不可用的动作"
		}
	}
	return ""
}

const streamPrompt = `
【实时操作格式，优先于上文的动作字段格式】
只输出一个 JSON 对象，首字段必须是完整的 control，其后才写可选的 intent、goal、remember、speech。示例 {"control":{"action":"forward","ms":4200,"right":12,"up":0},"intent":"沿路往前走"}。所有操作参数只写在 control 内，一旦闭合立即执行，不可重复或修改。只发言或保持沉默时用 "control":null。
接近当前可见对象时可在 forward 的 control 中加 targetId（当前 objects 中的数字 id），客户端会根据新视野调整朝向、靠近后停下。只想转向然后前进时直接组合 forward 和 right，确实要停下观察时才使用 wait。不要假定已到达，以后续实测为准。`

// Require a complete, self-contained first field. A partial number, quoted text or
// a legacy flat reply must never cause speculative input.
func firstControl(s string) (aiCommand, bool) {
	var cmd aiCommand
	d := json.NewDecoder(strings.NewReader(strings.TrimSpace(strings.TrimPrefix(strings.TrimSpace(s), "```json"))))
	d.DisallowUnknownFields()
	if tok, err := d.Token(); err != nil || tok != json.Delim('{') {
		return cmd, false
	}
	if key, err := d.Token(); err != nil || key != "control" {
		return cmd, false
	}
	if d.Decode(&cmd) != nil || cmd.Action == "" {
		return cmd, false
	}
	return cmd, true
}

// The provider streams standard Chat Completions SSE. Only the complete control
// object leaves this decoder early. Retain the full JSON and final usage for ADK.
func readAIStream(r io.Reader, tr *traveller.Trace, early func(aiCommand)) error {
	scan := bufio.NewScanner(io.LimitReader(r, 4<<20))
	scan.Buffer(make([]byte, 4096), 1<<20)
	var content strings.Builder
	finished := false
	for scan.Scan() {
		line := strings.TrimSpace(scan.Text())
		if !strings.HasPrefix(line, "data:") {
			continue
		}
		data := strings.TrimSpace(line[5:])
		if data == "[DONE]" {
			finished = true
			break
		}
		var chunk struct {
			Model   string
			Usage   *traveller.ModelUsage
			Error   json.RawMessage
			Choices []struct {
				Index  int
				Delta  struct{ Content string }
				Finish string `json:"finish_reason"`
			}
		}
		if json.Unmarshal([]byte(data), &chunk) != nil || len(chunk.Error) > 0 && string(chunk.Error) != "null" {
			return errors.New("模型流格式无效")
		}
		if chunk.Model != "" {
			tr.Model = chunk.Model
		}
		if chunk.Usage != nil {
			tr.Usage = chunk.Usage
		}
		for _, choice := range chunk.Choices {
			if choice.Index != 0 {
				continue
			}
			if choice.Finish != "" {
				if choice.Finish != "stop" {
					return errors.New("模型流提前结束")
				}
				finished = true
			}
			part := choice.Delta.Content
			if content.Len()+len(part) > 1<<20 {
				return errors.New("模型回复过长")
			}
			content.WriteString(part)
			if early != nil && content.Len() <= 8192 && strings.Contains(part, "}") {
				if cmd, ok := firstControl(content.String()); ok {
					early(cmd)
					early = nil
				}
			}
		}
	}
	tr.Reply = content.String()
	if scan.Err() != nil || !finished || tr.Reply == "" {
		return errors.New("模型流意外中断")
	}
	return nil
}

type decisionOutput struct {
	w      http.ResponseWriter
	issued *aiCommand
}

func (out *decisionOutput) fail(message string, status int) {
	if out.issued == nil {
		http.Error(out.w, message, status)
		return
	}
	_ = json.NewEncoder(out.w).Encode(map[string]any{"type": "error", "status": status, "message": message})
}

func (out *decisionOutput) finish(data any) {
	if out.issued == nil {
		respond(out.w, data)
		return
	}
	_ = json.NewEncoder(out.w).Encode(map[string]any{"type": "done", "data": data})
}

// Keep database commits and ResponseWriter access on the handler goroutine,
// including when ADK cancels the HTTP generator before its goroutine exits.
func (out *decisionOutput) run(ctx context.Context, c modelConfig, tr *traveller.Trace, prompt, state string, stream bool, epoch int64, reserve func(aiCommand) error) (string, error) {
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	controls := make(chan aiCommand, 1)
	var push func(aiCommand)
	if stream {
		push = func(cmd aiCommand) { controls <- cmd }
	}
	generate, finish := agentModel(c, tr, push)
	defer finish()
	if !stream {
		return playeragent.Run(ctx, prompt, state, generate)
	}
	type result struct {
		reply string
		err   error
	}
	done := make(chan result, 1)
	go func() {
		reply, err := playeragent.Run(ctx, prompt, state, generate)
		done <- result{reply, err}
	}()
	for {
		select {
		case <-ctx.Done():
			return "", ctx.Err()
		case got := <-done:
			return got.reply, got.err
		case cmd := <-controls:
			if ctx.Err() != nil {
				return "", ctx.Err()
			}
			if err := reserve(cmd); err != nil {
				return "", err
			}
			out.w.Header().Set("Content-Type", "application/x-ndjson")
			out.w.Header().Set("X-Accel-Buffering", "no")
			out.issued = &cmd
			tr.FirstActionMS = time.Since(tr.Started).Milliseconds()
			if err := json.NewEncoder(out.w).Encode(map[string]any{"type": "action", "data": struct {
				aiCommand
				ID    string `json:"id"`
				Epoch int64  `json:"contextEpoch"`
			}{cmd, tr.ID, epoch}}); err != nil {
				return "", err
			}
			if err := http.NewResponseController(out.w).Flush(); err != nil {
				return "", err
			}
		}
	}
}
