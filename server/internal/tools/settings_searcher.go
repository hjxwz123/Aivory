package tools

import (
	"context"
	"database/sql"
	"encoding/json"
	"os"
	"strings"

	"aivory/server/internal/llm"
	"aivory/server/internal/store"
)

// settingsSearcher is a thin Searcher that re-resolves provider + base URL +
// credentials + optional SearXNG engine selection from admin settings on every
// call (§4.4). Mirrors settingsSandbox: admin edits take effect on the very next
// aivory_web_search invocation, no restart.
//
// Resolution priority:
//  1. admin settings (`search_provider` / `search_base_url` / `search_api_key` /
//     `search_secret_id` / `search_secret_key`)
//  2. env-derived fallback values supplied to the constructor
//  3. nil — webSearchTool then returns its polite no-op placeholder
//
// DuckDuckGo is the free channel and needs nothing. SearXNG (self-hosted)
// needs only `search_base_url`; `search_api_key` is optional. Serper / Brave
// both require an API key. AnySearch also supports anonymous calls. Yuanbao
// requires the Tencent Cloud SecretId/SecretKey pair. `newSearcher` enforces
// those provider-specific requirements so we don't duplicate the rules here.
type settingsSearcher struct {
	db          *sql.DB
	fallbackPv  string
	fallbackKey string
	fallbackURL string
	// Yuanbao credentials. Registry-supplied env values remain the fallback when
	// the settings row has never been written, like every other search field.
	fallbackSecretID  string
	fallbackSecretKey string
}

func newSettingsSearcher(db *sql.DB, provider, apiKey, baseURL string) *settingsSearcher {
	return &settingsSearcher{
		db:          db,
		fallbackPv:  provider,
		fallbackKey: apiKey,
		fallbackURL: baseURL,
	}
}

// Search resolves the live backend, delegates, and returns the placeholder
// when nothing is configured anywhere. Errors from the backend bubble up
// untouched.
func (s *settingsSearcher) Search(ctx context.Context, query string, topK int) (string, []llm.Citation, error) {
	return s.SearchWithOptions(ctx, query, topK, webSearchOptions{})
}

func (s *settingsSearcher) backend() Searcher {
	provider := s.settingString("search_provider", s.fallbackPv)
	baseURL := s.settingString("search_base_url", s.fallbackURL)
	fallbackKey := s.fallbackKey
	if (strings.EqualFold(provider, "youcom") || strings.EqualFold(provider, "you")) && strings.TrimSpace(fallbackKey) == "" {
		// Resolve You.com's environment alias before consulting the saved row.
		// A present empty search_api_key must override both environment keys.
		fallbackKey = strings.TrimSpace(os.Getenv("YDC_API_KEY"))
	}
	if strings.EqualFold(provider, "keenable") && strings.TrimSpace(fallbackKey) == "" {
		// Same rule for Keenable's own environment key.
		fallbackKey = strings.TrimSpace(os.Getenv("KEENABLE_API_KEY"))
	}
	if strings.EqualFold(provider, "firecrawl") && strings.TrimSpace(fallbackKey) == "" {
		// Same rule for Firecrawl's own environment key.
		fallbackKey = strings.TrimSpace(os.Getenv("FIRECRAWL_API_KEY"))
	}
	if strings.EqualFold(provider, "tinyfish") && strings.TrimSpace(fallbackKey) == "" {
		// Same rule for TinySearch's own environment key.
		fallbackKey = strings.TrimSpace(os.Getenv("TINYFISH_API_KEY"))
	}
	apiKey := s.settingString("search_api_key", fallbackKey)
	secretID := s.settingString("search_secret_id", s.fallbackSecretID)
	secretKey := s.settingString("search_secret_key", s.fallbackSecretKey)
	engines := parseSearchEngines(s.settingString("search_engines", ""))
	backend := newSearcher(provider, apiKey, baseURL, secretID, secretKey, engines)
	if searxng, ok := backend.(*searxngSearcher); ok && s.db != nil {
		if raw, err := store.GetSetting(s.db, "search_result_count"); err == nil {
			var count int
			if json.Unmarshal(raw, &count) == nil && count >= 1 && count <= 50 {
				searxng.resultCount = count
			}
		}
	}
	return backend
}

func (s *settingsSearcher) searchOptionsProperties() map[string]any {
	if configurable, ok := s.backend().(searcherWithOptions); ok {
		return configurable.searchOptionsProperties()
	}
	return nil
}

func (s *settingsSearcher) SearchWithOptions(ctx context.Context, query string, topK int, options webSearchOptions) (string, []llm.Citation, error) {
	b := s.backend()
	if b == nil {
		// Same notice the tool returns when its searcher is nil, so the model
		// sees one consistent reply no matter which leg of the resolver gave up.
		return llm.SearchNotConfiguredNotice, nil, nil
	}
	return searchWithOptions(ctx, b, query, topK, options)
}

func (s *settingsSearcher) settingString(key, fallback string) string {
	if s.db == nil {
		return fallback
	}
	raw, err := store.GetSetting(s.db, key)
	if err != nil {
		// Row absent → fall back to the boot-time env value. This is the
		// "admin never touched this key" path.
		return fallback
	}
	// Row PRESENT. Decode and honour whatever the admin saved, INCLUDING an
	// empty string — that's an explicit "clear / disable" gesture from the
	// UI, not a "use env" gesture. Without this distinction, deleting the
	// API key in the admin UI would silently keep the env key live.
	var v string
	if json.Unmarshal(raw, &v) != nil {
		return fallback
	}
	return strings.TrimSpace(v)
}
