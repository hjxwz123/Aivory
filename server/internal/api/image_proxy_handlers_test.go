package api

import (
	"context"
	"encoding/base64"
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"

	"aivory/server/internal/store"
)

// 1×1 transparent PNG.
var imageProxyPNG, _ = base64.StdEncoding.DecodeString("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=")

func TestImageProxyServesOnlyRasterImagesWithoutLeakingContext(t *testing.T) {
	var seenReferer, seenCookie string
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		seenReferer, seenCookie = r.Header.Get("Referer"), r.Header.Get("Cookie")
		switch r.URL.Path {
		case "/cat.png":
			w.Header().Set("Content-Type", "text/plain") // the remote type is not trusted
			_, _ = w.Write(imageProxyPNG)
		case "/page.html":
			w.Header().Set("Content-Type", "image/png")
			_, _ = w.Write([]byte("<!doctype html><script>alert(1)</script>"))
		case "/logo.svg":
			w.Header().Set("Content-Type", "image/svg+xml")
			_, _ = w.Write([]byte(`<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>`))
		default:
			http.Error(w, "forbidden", http.StatusForbidden)
		}
	}))
	defer upstream.Close()
	previous := imageProxyClient
	defer func() { imageProxyClient = previous }()

	// The test server listens on a random port; the handler accepts only web
	// ports, so route the default port to it through the transport.
	target := func(path string) string { return "http://images.example.test" + path }
	transport := &http.Transport{DialContext: func(ctx context.Context, network, _ string) (net.Conn, error) {
		return (&net.Dialer{}).DialContext(ctx, network, strings.TrimPrefix(upstream.URL, "http://"))
	}}
	imageProxyClient = func() *http.Client { return &http.Client{Transport: transport} }

	user := &store.User{ID: "viewer"}
	call := func(raw string) *httptest.ResponseRecorder {
		req := httptest.NewRequest(http.MethodGet, "/api/me/image-proxy?url="+url.QueryEscape(raw), nil)
		req.Header.Set("Referer", "https://aivory.example.test/chat/secret")
		req.Header.Set("Cookie", "auth_token=secret")
		req = req.WithContext(context.WithValue(req.Context(), userCtxKey{}, user))
		rec := httptest.NewRecorder()
		meImageProxyHandler(Deps{}, rec, req)
		return rec
	}

	rec := call(target("/cat.png"))
	if rec.Code != http.StatusOK || rec.Header().Get("Content-Type") != "image/png" || rec.Body.Len() != len(imageProxyPNG) {
		t.Fatalf("png: status=%d type=%q len=%d", rec.Code, rec.Header().Get("Content-Type"), rec.Body.Len())
	}
	if rec.Header().Get("X-Content-Type-Options") != "nosniff" || !strings.Contains(rec.Header().Get("Content-Security-Policy"), "sandbox") || !strings.HasPrefix(rec.Header().Get("Cache-Control"), "private") {
		t.Fatalf("missing safety headers: %v", rec.Header())
	}
	if seenReferer != "" || seenCookie != "" {
		t.Fatalf("forwarded referer=%q cookie=%q", seenReferer, seenCookie)
	}
	for _, path := range []string{"/page.html", "/logo.svg"} {
		if rec := call(target(path)); rec.Code != http.StatusUnsupportedMediaType {
			t.Fatalf("%s: status=%d, want 415", path, rec.Code)
		}
	}
	if rec := call(target("/missing.png")); rec.Code != http.StatusBadGateway {
		t.Fatalf("refused upstream: status=%d", rec.Code)
	}
	for _, raw := range []string{"", "ftp://images.example.test/a.png", "javascript:alert(1)", "http://user:pw@images.example.test/a.png", "http://images.example.test:8080/a.png", "/relative.png"} {
		if rec := call(raw); rec.Code != http.StatusBadRequest {
			t.Fatalf("%q: status=%d, want 400", raw, rec.Code)
		}
	}
}
