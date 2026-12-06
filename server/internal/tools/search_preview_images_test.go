package tools

import (
	"context"
	"net/http"
	"strings"
	"sync"
	"testing"

	"aivory/server/internal/llm"
)

func TestSearchPreviewImageFromHTMLPrefersSharingImages(t *testing.T) {
	for _, tc := range []struct{ body, want string }{
		{`<head><meta name="twitter:image" content="/t.jpg"><meta property="og:image" content="https://cdn.test/og.jpg?w=1200&amp;h=630"></head>`, "https://cdn.test/og.jpg?w=1200&h=630"},
		{`<head><meta content='/share.png' property='og:image:secure_url'></head>`, "https://site.test/share.png"},
		{`<head><link rel="image_src" href="//cdn.test/x.jpg"></head>`, "https://cdn.test/x.jpg"},
		{`<head><meta property="og:image" content="https://site.test/logo.png"><meta property="og:image" content="/icon.svg"></head>`, ""},
		{`<head></head><body><meta property="og:image" content="/late.jpg"></body>`, ""},
		{`<head><meta property="og:image" content="javascript:alert(1)"></head>`, ""},
	} {
		if got := searchPreviewImageFromHTML(tc.body, "https://site.test/article"); got != tc.want {
			t.Errorf("%s: got %q, want %q", tc.body, got, tc.want)
		}
	}
}

func TestEnrichSearchPreviewImagesFillsOnlyMissingPictures(t *testing.T) {
	var mu sync.Mutex
	var fetched []string
	previous := searchPreviewHTTPClient
	searchPreviewHTTPClient = func() *http.Client {
		return &http.Client{Transport: roundTripFunc(func(req *http.Request) (*http.Response, error) {
			mu.Lock()
			fetched = append(fetched, req.URL.String())
			mu.Unlock()
			body := `<html><head><meta property="og:image" content="/cover.jpg"></head></html>`
			if req.URL.Path == "/same" {
				body = `<head><meta property="og:image" content="https://images.test/have.jpg"></head>`
			}
			resp, err := statusTransport{code: 200, body: body}.RoundTrip(req)
			if resp != nil {
				resp.Header.Set("Content-Type", "text/html; charset=utf-8")
			}
			return resp, err
		})}
	}
	t.Cleanup(func() { searchPreviewHTTPClient = previous })
	citations := []llm.Citation{
		{URL: "https://a.test/post", Source: "web"},
		{URL: "https://b.test/page", Source: "web", ImageURL: "https://images.test/have.jpg"},
		{URL: "https://c.test/same", Source: "web"},
		{URL: "https://kb.test/doc", Source: "kb"},
	}
	enrichSearchPreviewImages(context.Background(), citations)
	if citations[0].ImageURL != "https://a.test/cover.jpg" || citations[1].ImageURL != "https://images.test/have.jpg" || citations[2].ImageURL != "" || citations[3].ImageURL != "" {
		t.Fatalf("unexpected enrichment: %+v", citations)
	}
	if len(fetched) != 2 || strings.Contains(strings.Join(fetched, " "), "kb.test") {
		t.Fatalf("fetched %v", fetched)
	}
}
