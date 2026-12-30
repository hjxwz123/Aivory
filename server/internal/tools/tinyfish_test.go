package tools

import (
	"fmt"
	"net/http"
	"path/filepath"
	"strings"
	"testing"

	"aivory/server/internal/llm"
	"aivory/server/internal/store"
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

func TestTinyfishWithoutAKeyIsNotConfigured(t *testing.T) {
	t.Setenv("TINYFISH_API_KEY", "")
	if s := newSearcher("tinyfish", "", "", "", ""); s != nil {
		t.Fatalf("newSearcher without a key = %T, want nil", s)
	}
	mockYouComHTTP(t, func(w http.ResponseWriter, r *http.Request) {
		t.Error("no request may be sent without a key")
	})
	text, citations, err := newSettingsSearcher(nil, "tinyfish", "", "").Search(t.Context(), "q", 5)
	if err != nil || len(citations) != 0 || !llm.IsSearchNotConfiguredNotice(text) {
		t.Fatalf("text=%q citations=%d err=%v; want the not-configured notice", text, len(citations), err)
	}
}

func TestTinyfishSettingsKeyChangesApplyImmediately(t *testing.T) {
	t.Setenv("TINYFISH_API_KEY", "tinyfish-env-key")
	store.InvalidateConfig()
	t.Cleanup(store.InvalidateConfig)
	db, err := store.Open(filepath.Join(t.TempDir(), "tinyfish-settings.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = db.Close() })
	if err := store.Migrate(db); err != nil {
		t.Fatal(err)
	}
	if err := store.SetSetting(db, "search_provider", "tinyfish"); err != nil {
		t.Fatal(err)
	}
	searcher := newSettingsSearcher(db, "", "", "")
	var requests int
	var key string
	mockYouComHTTP(t, func(w http.ResponseWriter, r *http.Request) {
		requests++
		key = r.Header.Get("X-API-Key")
		fmt.Fprint(w, tinyfishFixture)
	})
	check := func(wantKey string) {
		t.Helper()
		before := requests
		text, _, err := searcher.Search(t.Context(), "query", 1)
		if err != nil {
			t.Fatal(err)
		}
		if wantKey == "" {
			if requests != before || !llm.IsSearchNotConfiguredNotice(text) {
				t.Fatalf("cleared key: requests=%d text=%q; want no request and the notice", requests-before, text)
			}
			return
		}
		if requests != before+1 || key != wantKey {
			t.Fatalf("requests=%d keyMatches=%t", requests-before, key == wantKey)
		}
	}
	// No saved row: TINYFISH_API_KEY is the fallback.
	check("tinyfish-env-key")
	for _, savedKey := range []string{"saved-key", "", "new-saved-key"} {
		if err := store.SetSetting(db, "search_api_key", savedKey); err != nil {
			t.Fatal(err)
		}
		// A cleared saved key overrides the env key: search reads as unconfigured.
		check(savedKey)
	}
}

func TestTinyfishErrors(t *testing.T) {
	for status, want := range map[int]string{
		http.StatusUnauthorized:    "was rejected",
		http.StatusPaymentRequired: "out of credits",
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
	t.Setenv("TINYFISH_API_KEY", "tf-env-key")
	for _, provider := range []string{"", "auto"} {
		if _, ok := newSearcher(provider, "tf-key", "", "", "").(*tinyfishSearcher); ok {
			t.Fatalf("provider %q must not pick TinySearch", provider)
		}
	}
}
