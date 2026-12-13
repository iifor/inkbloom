package admin

import (
	"crypto/sha256"
	"encoding/json"
	"inkbloom/internal/traveller"
	"io"
	"math"
	"net/http"
	"strconv"
	"strings"
	"sync"
	"time"
)

const (
	modelLimited = "模型服务暂时限流（429）"
	modelQuota   = "模型服务额度不足（429），请检查服务商配额或账单"
)

// Never forward or log provider response text. It can contain credentials,
// other tenants' details or internal endpoints.
func readModelLimit(resp *http.Response, tr *traveller.Trace) {
	tr.Status = modelLimited
	value := strings.TrimSpace(resp.Header.Get("Retry-After"))
	if seconds, err := strconv.ParseUint(value, 10, 31); err == nil {
		tr.RetryAfterSeconds = int64(seconds)
	} else if until, err := http.ParseTime(value); err == nil {
		tr.RetryAfterSeconds = max(0, int64(math.Ceil(time.Until(until).Seconds())))
	}
	var body struct {
		Error struct{ Code, Type string }
	}
	if json.NewDecoder(io.LimitReader(resp.Body, 16<<10)).Decode(&body) == nil {
		for _, code := range []string{body.Error.Code, body.Error.Type} {
			switch strings.ToLower(code) {
			case "insufficient_quota", "billing_hard_limit_reached", "insufficient_balance":
				tr.Status = modelQuota
				return
			}
		}
	}
}

// Profiles sharing an endpoint, credential and model must respect the same
// cooldown. Different models at a gateway may have separate limits.
type modelLimits struct {
	mu    sync.Mutex
	until map[[32]byte]time.Time
}

func limitKey(c modelConfig) [32]byte {
	return sha256.Sum256([]byte(c.BaseURL + "\x00" + c.Model + "\x00" + c.Key))
}

func writeLimit(w http.ResponseWriter, seconds int64) {
	w.Header().Set("X-AI-Limit", "provider")
	w.Header().Set("Retry-After", strconv.FormatInt(seconds, 10))
	http.Error(w, modelLimited, http.StatusTooManyRequests)
}

func (l *modelLimits) reject(w http.ResponseWriter, c modelConfig, tr *traveller.Trace) {
	if tr.Status == modelQuota {
		w.Header().Set("X-AI-Limit", "quota")
		http.Error(w, modelQuota, http.StatusTooManyRequests)
		return
	}
	seconds := max(int64(5), tr.RetryAfterSeconds)
	if l != nil {
		key := limitKey(c)
		now := time.Now()
		l.mu.Lock()
		if l.until == nil {
			l.until = make(map[[32]byte]time.Time)
		}
		for k, end := range l.until {
			if !end.After(now) {
				delete(l.until, k)
			}
		}
		until := now.Add(time.Duration(seconds) * time.Second)
		if existing := l.until[key]; existing.After(until) {
			seconds = int64(math.Ceil(existing.Sub(now).Seconds()))
		} else {
			l.until[key] = until
		}
		l.mu.Unlock()
	}
	writeLimit(w, seconds)
}

func (l *modelLimits) blocked(w http.ResponseWriter, c modelConfig) bool {
	l.mu.Lock()
	until := l.until[limitKey(c)]
	l.mu.Unlock()
	if left := time.Until(until); left > 0 {
		writeLimit(w, int64(math.Ceil(left.Seconds())))
		return true
	}
	return false
}
