package admin

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"github.com/cloudwego/eino/schema"
	"inkbloom/internal/playeragent"
	"inkbloom/internal/traveller"
	"io"
	"net"
	"net/http"
	"strings"
)

// Keep provider configuration, credentials and existing audit traces in the
// backend. Eino controls the turn; this adapter only performs its model call.
func agentModel(c modelConfig, trace *traveller.Trace, early func(aiCommand)) (playeragent.Generate, func()) {
	initial := *trace
	completed := make(chan traveller.Trace, 1)
	generate := func(ctx context.Context, messages []*schema.Message) (*schema.Message, error) {
		tr := initial
		defer func() { completed <- tr }()
		params := map[string]any{"model": c.Model, "messages": messages}
		if early != nil {
			params["stream"] = true
			params["stream_options"] = map[string]bool{"include_usage": true}
		}
		request := func() (*http.Response, error) {
			payload, err := json.Marshal(params)
			if err != nil {
				return nil, err
			}
			req, err := http.NewRequestWithContext(ctx, "POST", c.BaseURL+"/chat/completions", bytes.NewReader(payload))
			if err != nil {
				return nil, err
			}
			req.Header.Set("Content-Type", "application/json")
			if c.Key != "" {
				req.Header.Set("Authorization", "Bearer "+c.Key)
			}
			client := http.Client{CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
			return client.Do(req)
		}
		resp, err := request()
		// Retry only a rejected capability, never a partial/completed generation.
		if err == nil && early != nil && (resp.StatusCode == 400 || resp.StatusCode == 422 || resp.StatusCode == 415) {
			reason, _ := io.ReadAll(io.LimitReader(resp.Body, 8192))
			if strings.Contains(strings.ToLower(string(reason)), "stream") || resp.StatusCode == 415 {
				resp.Body.Close()
				delete(params, "stream_options")
				if !strings.Contains(strings.ToLower(string(reason)), "stream_options") {
					delete(params, "stream")
				}
				resp, err = request()
			}
		}
		if err != nil {
			var timeout net.Error
			var dns *net.DNSError
			switch {
			case errors.Is(err, context.Canceled):
				tr.Status = "请求已取消"
			case errors.Is(err, context.DeadlineExceeded) || (errors.As(err, &timeout) && timeout.Timeout()):
				tr.Status = "模型请求超时"
			case errors.As(err, &dns):
				tr.Status = "模型域名解析失败"
			default:
				tr.Status = "模型连接失败"
			}
			return nil, errors.New(tr.Status)
		}
		defer resp.Body.Close()
		tr.HTTP = resp.StatusCode
		if resp.StatusCode == http.StatusTooManyRequests {
			readModelLimit(resp, &tr)
			return nil, errors.New(tr.Status)
		}
		if resp.StatusCode < 200 || resp.StatusCode >= 300 {
			tr.Status = "模型返回 " + resp.Status
			return nil, errors.New(tr.Status)
		}
		if early != nil && strings.HasPrefix(strings.ToLower(resp.Header.Get("Content-Type")), "text/event-stream") {
			if err := readAIStream(resp.Body, &tr, early); err != nil {
				tr.Status = err.Error()
				return nil, err
			}
			return schema.AssistantMessage(tr.Reply, nil), nil
		}
		var out struct {
			Model   string
			Usage   *traveller.ModelUsage
			Choices []struct{ Message struct{ Content string } }
		}
		if json.NewDecoder(io.LimitReader(resp.Body, 1<<20)).Decode(&out) != nil || len(out.Choices) == 0 {
			tr.Status = "模型回复为空或无法解析"
			return nil, errors.New(tr.Status)
		}
		if out.Model != "" {
			tr.Model = out.Model
		}
		tr.Usage = out.Usage
		tr.Reply = out.Choices[0].Message.Content
		return schema.AssistantMessage(tr.Reply, nil), nil
	}
	// Eino may return cancellation before the HTTP goroutine unwinds. Transfer a
	// finished trace rather than sharing mutable fields with that goroutine.
	return generate, func() {
		select {
		case result := <-completed:
			result.FirstActionMS = trace.FirstActionMS
			*trace = result
		default:
		}
	}
}
