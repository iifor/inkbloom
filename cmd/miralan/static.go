package main

import (
	"io/fs"
	"mime"
	"net/http"
	"path"
	"strconv"
	"strings"
)

// Types fixed here rather than read from the machine's own table, which may lack them.
var packedTypes = map[string]string{
	".js":   "text/javascript; charset=utf-8",
	".css":  "text/css; charset=utf-8",
	".html": "text/html; charset=utf-8",
	".svg":  "image/svg+xml",
	".json": "application/json",
}

func init() { _ = mime.AddExtensionType(".woff2", "font/woff2") }

// accepts reports whether an Accept-Encoding header names a coding without refusing it (q=0).
func accepts(header, coding string) bool {
	for _, part := range strings.Split(header, ",") {
		name, params, _ := strings.Cut(part, ";")
		if !strings.EqualFold(strings.TrimSpace(name), coding) {
			continue
		}
		q, found := strings.CutPrefix(strings.ReplaceAll(strings.ToLower(params), " ", ""), "q=")
		if !found {
			return true
		}
		value, err := strconv.ParseFloat(q, 64)
		return err == nil && value > 0
	}
	return false
}

// serveFile sends a release file, as the copy the build packed beside it when the browser takes
// one (scripts/compress-text.ts). Names under assets/ carry a hash of their content, so those
// never need asking for again; the page and the offline worker name them, so they always do.
func serveFile(w http.ResponseWriter, r *http.Request, files fs.FS, name string) {
	h := w.Header()
	switch {
	case strings.HasPrefix(name, "assets/"):
		h.Set("Cache-Control", "public, max-age=31536000, immutable")
	case path.Ext(name) == ".html" || name == "offline-worker.js":
		h.Set("Cache-Control", "no-cache")
	}
	if kind := packedTypes[path.Ext(name)]; kind != "" {
		h.Set("Content-Type", kind)
		h.Set("Vary", "Accept-Encoding")
		// A byte range would be one of the packed bytes: those get the plain file.
		if r.Header.Get("Range") == "" {
			for _, c := range [...]struct{ coding, ext string }{{"br", ".br"}, {"gzip", ".gz"}} {
				if !accepts(r.Header.Get("Accept-Encoding"), c.coding) {
					continue
				}
				if info, err := fs.Stat(files, name+c.ext); err != nil || !info.Mode().IsRegular() {
					continue
				}
				h.Set("Content-Encoding", c.coding)
				http.ServeFileFS(w, r, files, name+c.ext)
				return
			}
		}
	}
	http.ServeFileFS(w, r, files, name)
}
