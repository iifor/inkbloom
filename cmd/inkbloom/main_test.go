package main

import (
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
)

func TestFrontend(t *testing.T) {
	dir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, "index.html"), []byte("inkbloom"), 0600); err != nil {
		t.Fatal(err)
	}
	handler, err := frontend(dir)
	if err != nil {
		t.Fatal(err)
	}
	for path, status := range map[string]int{"/?world=test": 200, "/ai": 200, "/multiplayer": 404, "/missing.png": 404} {
		w := httptest.NewRecorder()
		handler.ServeHTTP(w, httptest.NewRequest("GET", path, nil))
		if w.Code != status {
			t.Errorf("%s: got %d, want %d", path, w.Code, status)
		}
		if status == 200 && w.Body.String() != "inkbloom" {
			t.Errorf("unexpected entry body %q", w.Body)
		}
	}
}

func TestPackedFiles(t *testing.T) {
	dir := t.TempDir()
	if err := os.Mkdir(filepath.Join(dir, "assets"), 0700); err != nil {
		t.Fatal(err)
	}
	for name, body := range map[string]string{
		"index.html": "page", "index.html.br": "page-br",
		"assets/a.js": "code", "assets/a.js.br": "code-br", "assets/a.js.gz": "code-gz",
		"assets/b.woff2": "font", "models.bin": "model",
	} {
		if err := os.WriteFile(filepath.Join(dir, name), []byte(body), 0600); err != nil {
			t.Fatal(err)
		}
	}
	handler, err := frontend(dir)
	if err != nil {
		t.Fatal(err)
	}
	const forever = "public, max-age=31536000, immutable"
	for _, c := range []struct{ path, accept, span, body, coding, kind, cache string }{
		{"/", "gzip, deflate, br", "", "page-br", "br", "text/html; charset=utf-8", "no-cache"},
		{"/ai", "gzip", "", "page", "", "text/html; charset=utf-8", "no-cache"},
		{"/assets/a.js", "gzip, deflate, br, zstd", "", "code-br", "br", "text/javascript; charset=utf-8", forever},
		{"/assets/a.js", "gzip, deflate", "", "code-gz", "gzip", "text/javascript; charset=utf-8", forever},
		{"/assets/a.js", "br;q=0, gzip;q=0.5", "", "code-gz", "gzip", "text/javascript; charset=utf-8", forever},
		{"/assets/a.js", "", "", "code", "", "text/javascript; charset=utf-8", forever},
		{"/assets/a.js", "br", "bytes=0-1", "co", "", "text/javascript; charset=utf-8", forever},
		{"/assets/b.woff2", "br", "", "font", "", "font/woff2", forever},
		{"/models.bin", "br", "", "model", "", "application/octet-stream", ""},
	} {
		r := httptest.NewRequest("GET", c.path, nil)
		r.Header.Set("Accept-Encoding", c.accept)
		if c.span != "" {
			r.Header.Set("Range", c.span)
		}
		w := httptest.NewRecorder()
		handler.ServeHTTP(w, r)
		h := w.Header()
		if w.Body.String() != c.body || h.Get("Content-Encoding") != c.coding ||
			h.Get("Cache-Control") != c.cache || (c.kind != "application/octet-stream" && h.Get("Content-Type") != c.kind) {
			t.Errorf("%s (%s %s): %d %q %v", c.path, c.accept, c.span, w.Code, w.Body, h)
		}
	}
}
