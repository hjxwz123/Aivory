package tools

import (
	"fmt"
	"net/http"
	"strings"
	"testing"
)

const tinyfishFixture = `{"query":"go release","results":[{"position":1,"site_name":"go.dev","title":"Go release notes","url":"https://go.dev/doc/go1.26","snippet":"Release   summary","date":"2026-02-11"},{"title":"No link","url":"","snippet":"dropped"},{"title":"Docs","url":"https://go.dev/doc/","snippet":"Only a snippet."}],"total_results":3,"page":0}`

func TestTinyfishRequest(t *testing.T) {
	mockYouComHTTP(t, func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet || "https://"+r.Host+r.URL.Path != tinyfishSearchEndpoint {
			t.Errorf("request = %s %s", r.Method, r.URL)
		}
		if got := r.URL.Query().Get("query"); got != "go release" {
			t.Errorf("query = %q", got)
		}
		if got := r.Header.Get("X-API-Key"); got != "tf-key" {
			t.Errorf("X-API-Key = %q", got)
		}
		if got := r.Header.Get("X-TF-Client-Name"); got != tinyfishClientName {
			t.Errorf("X-TF-Client-Name = %q", got)
		}
		fmt.Fprint(w, tinyfishFixture)
	})
	text, citations, err := newSearcher("tinyfish", "tf-key", "", "", "").Search(t.Context(), "go release", 5)
	if err != nil {
		t.Fatal(err)
	}
	if len(citations) != 2 || citations[0].Snippet != "Release summary" || citations[1].URL != "https://go.dev/doc/" {
		t.Fatalf("citations = %#v", citations)
	}
	if !strings.Contains(text, "Go release notes") {
		t.Fatalf("output missing title:\n%s", text)
	}
}

func TestTinyfishTopKIsClamped(t *testing.T) {
	var many strings.Builder
	many.WriteString(`{"results":[`)
	for i := 0; i < 15; i++ {
		if i > 0 {
			many.WriteString(",")
		}
		fmt.Fprintf(&many, `{"title":"r%d","url":"https://example.com/%d","snippet":"s"}`, i, i)
	}
	many.WriteString(`]}`)
	mockYouComHTTP(t, func(w http.ResponseWriter, r *http.Request) { fmt.Fprint(w, many.String()) })
	_, citations, err := newSearcher("tinyfish", "tf-key", "", "", "").Search(t.Context(), "q", 500)
	if err != nil {
		t.Fatal(err)
	}
	if len(citations) != tinyfishMaxResults {
		t.Fatalf("got %d citations, want %d", len(citations), tinyfishMaxResults)
	}
}

func TestTinyfishKeyResolution(t *testing.T) {
	for name, tc := range map[string]struct{ fallback, env, want string }{
		"search_env":   {"search-env-key", "env-key", "search-env-key"},
		"tinyfish_env": {"", "env-key", "env-key"},
	} {
		t.Run(name, func(t *testing.T) {
			t.Setenv("TINYFISH_API_KEY", tc.env)
			mockYouComHTTP(t, func(w http.ResponseWriter, r *http.Request) {
				if got := r.Header.Get("X-API-Key"); got != tc.want {
					t.Errorf("X-API-Key = %q, want %q", got, tc.want)
				}
				fmt.Fprint(w, tinyfishFixture)
			})
			if _, _, err := newSettingsSearcher(nil, "tinyfish", tc.fallback, "").Search(t.Context(), "q", 5); err != nil {
				t.Fatal(err)
			}
		})
	}
}

func TestTinyfishWithoutAKeySendsNothing(t *testing.T) {
	t.Setenv("TINYFISH_API_KEY", "")
	mockYouComHTTP(t, func(w http.ResponseWriter, r *http.Request) {
		t.Error("no request may be sent without a key")
	})
	_, _, err := newSearcher("tinyfish", "", "", "", "").Search(t.Context(), "q", 5)
	if err == nil || !strings.Contains(err.Error(), "TINYFISH_API_KEY") {
		t.Fatalf("err = %v, want a hint to set a key", err)
	}
}

func TestTinyfishErrors(t *testing.T) {
	for status, want := range map[int]string{
		http.StatusUnauthorized:    "was rejected",
		http.StatusTooManyRequests: "429",
		http.StatusBadGateway:      "502",
	} {
		mockYouComHTTP(t, func(w http.ResponseWriter, r *http.Request) {
			w.WriteHeader(status)
			fmt.Fprint(w, `{"error":"x"}`)
		})
		_, _, err := newSearcher("tinyfish", "tf-key", "", "", "").Search(t.Context(), "q", 5)
		if err == nil || !strings.Contains(err.Error(), want) {
			t.Fatalf("status %d: err = %v, want %q", status, err, want)
		}
		if strings.Contains(err.Error(), "tf-key") {
			t.Fatalf("status %d: error leaks the key: %v", status, err)
		}
	}
}

func TestTinyfishIsOptInOnly(t *testing.T) {
	if s := newSearcher("", "", "", "", ""); s != nil {
		if _, ok := s.(*tinyfishSearcher); ok {
			t.Fatal("auto must not pick TinySearch")
		}
	}
}
