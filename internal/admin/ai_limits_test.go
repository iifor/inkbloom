package admin

import (
	"inkbloom/internal/traveller"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func TestModelLimitScopeAndQuota(t *testing.T) {
	var limits modelLimits
	c := modelConfig{BaseURL: "https://example.invalid", Model: "one", Key: "test"}
	resp := &http.Response{Header: make(http.Header)}
	resp.Header.Set("Retry-After", time.Now().Add(90*time.Second).UTC().Format(http.TimeFormat))
	resp.Body = io.NopCloser(strings.NewReader(`{"error":{"type":"rate_limit_exceeded","message":"private"}}`))
	tr := &traveller.Trace{}
	readModelLimit(resp, tr)
	if tr.Status != modelLimited || tr.RetryAfterSeconds < 89 || tr.RetryAfterSeconds > 90 {
		t.Fatal("invalid date or reason", tr)
	}
	limits.reject(httptest.NewRecorder(), c, tr)
	limits.reject(httptest.NewRecorder(), c, &traveller.Trace{Status: modelLimited})
	rec := httptest.NewRecorder()
	if !limits.blocked(rec, c) || rec.Header().Get("Retry-After") == "5" {
		t.Fatal("a shorter backoff replaced a longer one")
	}
	other := c
	other.Model = "two"
	if limits.blocked(httptest.NewRecorder(), other) {
		t.Fatal("different model blocked")
	}
	other = c
	other.Key = "another"
	if limits.blocked(httptest.NewRecorder(), other) {
		t.Fatal("different credential blocked")
	}
	limits.until[limitKey(c)] = time.Now().Add(-time.Second)
	if limits.blocked(httptest.NewRecorder(), c) {
		t.Fatal("expired limit kept blocking")
	}
	resp.Body = io.NopCloser(strings.NewReader(`{"error":{"code":"insufficient_quota","message":"private"}}`))
	rec = httptest.NewRecorder()
	readModelLimit(resp, tr)
	limits.reject(rec, c, tr)
	if rec.Code != 429 || rec.Header().Get("X-AI-Limit") != "quota" || rec.Header().Get("Retry-After") != "" || strings.Contains(rec.Body.String(), "private") {
		t.Fatal("invalid quota response", rec.Code, rec.Header(), rec.Body.String())
	}
}
