package tools

import (
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strings"
	"testing"
)

const firecrawlFixture = `{"success":true,"data":{"web":[{"title":"Go release notes","url":"https://go.dev/doc/go1.26","description":"Release   summary","position":1},{"title":"No link","url":"","description":"dropped"},{"title":"Docs","url":"https://go.dev/doc/","description":"Only a description."}]}}`

func firecrawlRequestBody(t *testing.T, r *http.Request) map[string]any {
	t.Helper()
	raw, _ := io.ReadAll(r.Body)
	var body map[string]any
	if err := json.Unmarshal(raw, &body); err != nil {
		t.Fatalf("body = %s: %v", raw, err)
	}
	return body
}

func TestFirecrawlKeylessRequest(t *testing.T) {
	mockYouComHTTP(t, func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost || r.URL.String() != firecrawlSearchEndpoint {
			t.Errorf("keyless request = %s %s", r.Method, r.URL)
		}
		if r.Header.Get("Authorization") != "" {
			t.Error("keyless request must not send Authorization")
		}
		body := firecrawlRequestBody(t, r)
		if body["query"] != "go release" || body["limit"] != float64(5) {
			t.Errorf("body = %v", body)
		}
		fmt.Fprint(w, firecrawlFixture)
	})
	text, citations, err := newSearcher("firecrawl", "", "", "", "").Search(t.Context(), "go release", 5)
	if err != nil {
		t.Fatal(err)
	}
	if len(citations) != 2 || citations[0].Snippet != "Release summary" || citations[1].Snippet != "Only a description." {
		t.Fatalf("citations = %#v", citations)
	}
	if !strings.Contains(text, "Go release notes") {
		t.Fatalf("output missing title:\n%s", text)
	}
}

func TestFirecrawlKeyedRequest(t *testing.T) {
	for name, tc := range map[string]struct{ fallback, env, want string }{
		"search_env":    {"search-env-key", "env-key", "search-env-key"},
		"firecrawl_env": {"", "env-key", "env-key"},
	} {
		t.Run(name, func(t *testing.T) {
			t.Setenv("FIRECRAWL_API_KEY", tc.env)
			mockYouComHTTP(t, func(w http.ResponseWriter, r *http.Request) {
				if got := r.Header.Get("Authorization"); got != "Bearer "+tc.want {
					t.Errorf("Authorization = %q, want bearer %q", got, tc.want)
				}
				if body := firecrawlRequestBody(t, r); body["limit"] != float64(firecrawlMaxResults) {
					t.Errorf("limit = %v, want clamp to %d", body["limit"], firecrawlMaxResults)
				}
				fmt.Fprint(w, firecrawlFixture)
			})
			if _, _, err := newSettingsSearcher(nil, "firecrawl", tc.fallback, "").Search(t.Context(), "q", 500); err != nil {
				t.Fatal(err)
			}
		})
	}
}

func TestFirecrawlErrors(t *testing.T) {
	mockYouComHTTP(t, func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusTooManyRequests)
		fmt.Fprint(w, `{"error":"rate limited"}`)
	})
	if _, _, err := newSearcher("firecrawl", "", "", "", "").Search(t.Context(), "q", 5); err == nil || !strings.Contains(err.Error(), "429") {
		t.Fatalf("err = %v, want 429", err)
	}
}

func TestFirecrawlExplainsARefusedKeylessRequest(t *testing.T) {
	mockYouComHTTP(t, func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusForbidden)
		fmt.Fprint(w, `{"success":false,"error":"Unfortunately, your IP address looks like a VPN or proxy"}`)
	})
	_, _, err := newSearcher("firecrawl", "", "", "", "").Search(t.Context(), "q", 5)
	if err == nil || !strings.Contains(err.Error(), "without an API key") || strings.Contains(err.Error(), "was rejected") {
		t.Fatalf("keyless 403 err = %v, want a hint to set a key", err)
	}
	_, _, err = newSearcher("firecrawl", "fc-key", "", "", "").Search(t.Context(), "q", 5)
	if err == nil || !strings.Contains(err.Error(), "was rejected") {
		t.Fatalf("keyed 403 err = %v, want the rejected-key message", err)
	}
}

func TestFirecrawlIsOptInOnly(t *testing.T) {
	if s := newSearcher("", "", "", "", ""); s != nil {
		if _, ok := s.(*firecrawlSearcher); ok {
			t.Fatal("auto must not pick Firecrawl")
		}
	}
}
