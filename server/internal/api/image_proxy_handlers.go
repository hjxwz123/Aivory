package api

import (
	"bytes"
	"errors"
	"io"
	"net/http"
	"net/url"
	"strings"
	"time"

	"aivory/server/internal/netsafe"
)

const (
	imageProxyMaxBytes = 12 << 20
	imageProxyTimeout  = 15 * time.Second
	// Search galleries load a dozen thumbnails at once and may be revisited, so the
	// ceiling is generous; it only stops one account from turning the server into
	// a bulk downloader.
	imageProxyPerMinute = 300
)

// imageProxyClient fetches remote images: public addresses and web ports only,
// re-checked on every redirect hop. Tests replace it to reach a local server.
var imageProxyClient = func() *http.Client { return netsafe.SafeClient(imageProxyTimeout) }

var errImageProxyNotImage = errors.New("the address did not return an image")

// meImageProxyHandler serves a public web image through the server for signed-in
// members. Many sites refuse images embedded on other origins (hotlink protection
// keyed on the Referer, or cross-origin resource policies), so search results and
// answer images that fail to load directly are retried here. The request carries
// no cookies and no Referer, the bytes must sniff as a raster image (never SVG or
// HTML, which could run script on this origin), and the response is cacheable by
// the browser only.
func meImageProxyHandler(d Deps, w http.ResponseWriter, r *http.Request) {
	u := authUser(r)
	target, ok := imageProxyTarget(r.URL.Query().Get("url"))
	if !ok {
		writeError(w, http.StatusBadRequest, errInvalidInput)
		return
	}
	if d.Cache != nil && !rateLimitUser(d, u.ID, "image-proxy", imageProxyPerMinute, time.Minute) {
		writeError(w, http.StatusTooManyRequests, errors.New("too many image requests — try again shortly"))
		return
	}
	req, err := http.NewRequestWithContext(r.Context(), http.MethodGet, target, nil)
	if err != nil {
		writeError(w, http.StatusBadRequest, errInvalidInput)
		return
	}
	req.Header.Set("User-Agent", "Mozilla/5.0 (compatible; AivoryImageProxy/1.0)")
	req.Header.Set("Accept", "image/avif,image/webp,image/apng,image/*;q=0.9,*/*;q=0.5")
	resp, err := imageProxyClient().Do(req)
	if err != nil {
		writeError(w, http.StatusBadGateway, errors.New("the image could not be fetched"))
		return
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode > 299 {
		writeError(w, http.StatusBadGateway, errors.New("the image host refused the request"))
		return
	}
	if resp.ContentLength > imageProxyMaxBytes {
		writeError(w, http.StatusBadGateway, errors.New("the image is too large"))
		return
	}
	raw, err := io.ReadAll(io.LimitReader(resp.Body, imageProxyMaxBytes+1))
	if err != nil {
		writeError(w, http.StatusBadGateway, errors.New("the image could not be fetched"))
		return
	}
	if len(raw) > imageProxyMaxBytes {
		writeError(w, http.StatusBadGateway, errors.New("the image is too large"))
		return
	}
	contentType := sniffRasterImage(raw)
	if contentType == "" {
		writeError(w, http.StatusUnsupportedMediaType, errImageProxyNotImage)
		return
	}
	h := w.Header()
	h.Set("Content-Type", contentType)
	h.Set("Cache-Control", "private, max-age=86400")
	h.Set("X-Content-Type-Options", "nosniff")
	h.Set("Content-Security-Policy", "default-src 'none'; sandbox")
	h.Set("Cross-Origin-Resource-Policy", "same-origin")
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write(raw)
}

// imageProxyTarget accepts absolute http(s) URLs without credentials, on the
// default web ports (the dialer enforces the same rule for redirects).
func imageProxyTarget(raw string) (string, bool) {
	raw = strings.TrimSpace(raw)
	if raw == "" || len(raw) > 4096 {
		return "", false
	}
	parsed, err := url.Parse(raw)
	if err != nil || (parsed.Scheme != "http" && parsed.Scheme != "https") || parsed.Hostname() == "" || parsed.User != nil {
		return "", false
	}
	if port := parsed.Port(); port != "" && port != "80" && port != "443" {
		return "", false
	}
	parsed.Fragment = ""
	return parsed.String(), true
}

// sniffRasterImage names the image type from the bytes themselves; the remote
// Content-Type is not trusted. SVG is refused because it is a script-capable
// document when opened directly.
func sniffRasterImage(data []byte) string {
	if len(data) == 0 {
		return ""
	}
	detected := strings.ToLower(http.DetectContentType(data))
	switch detected {
	case "image/jpeg", "image/png", "image/gif", "image/webp", "image/bmp", "image/x-icon", "image/vnd.microsoft.icon":
		return detected
	}
	head := data
	if len(head) > 64 {
		head = head[:64]
	}
	if len(head) >= 12 && bytes.Equal(head[4:8], []byte("ftyp")) {
		brands := head[8:]
		if bytes.Contains(brands, []byte("avif")) || bytes.Contains(brands, []byte("avis")) {
			return "image/avif"
		}
	}
	return ""
}
