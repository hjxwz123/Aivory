package tools

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"time"

	"aivory/server/internal/llm"
	"aivory/server/internal/tooldiagnostics"
)

// TinySearch (GET https://api.search.tinyfish.ai/?query=...), TinyFish's web
// search API for agents. The settings resolver supplies the effective API key
// after applying saved settings over environment defaults; it is sent as
// X-API-Key. TinySearch has no keyless tier, so no request is sent without a key.
const (
	tinyfishSearchEndpoint = "https://api.search.tinyfish.ai/"
	tinyfishClientName     = "Aivory"
	tinyfishResponseLimit  = 4 << 20
	tinyfishMaxResults     = 10
	tinyfishMaxQueryChars  = 500 // Keeps the GET URL small; CJK triples once encoded.
)

type tinyfishSearcher struct{ apiKey string }

func newTinyfishSearcher(apiKey string) *tinyfishSearcher {
	return &tinyfishSearcher{apiKey: strings.TrimSpace(apiKey)}
}

func (f *tinyfishSearcher) Search(ctx context.Context, query string, topK int) (string, []llm.Citation, error) {
	results, err := f.search(ctx, query, topK, webSearchOptions{})
	text, citations := results.output()
	return text, citations, err
}

func (f *tinyfishSearcher) newRequest(ctx context.Context, query string) (*http.Request, error) {
	endpoint := tinyfishSearchEndpoint + "?" + url.Values{"query": {query}}.Encode()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, endpoint, nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("X-API-Key", f.apiKey)
	req.Header.Set("Accept", "application/json")
	// Names the app, carries no user identifier.
	req.Header.Set("X-TF-Client-Name", tinyfishClientName)
	return req, nil
}

func (f *tinyfishSearcher) search(ctx context.Context, query string, topK int, _ webSearchOptions) (webSearchResults, error) {
	query = strings.TrimSpace(query)
	if query == "" {
		return webSearchResults{}, &llm.ToolUserError{Message: "query is required"}
	}
	if f.apiKey == "" {
		return webSearchResults{}, fmt.Errorf("tinyfish: no API key; set search_api_key or TINYFISH_API_KEY")
	}
	if r := []rune(query); len(r) > tinyfishMaxQueryChars {
		query = string(r[:tinyfishMaxQueryChars])
	}
	if topK <= 0 {
		topK = defaultWebSearchResults
	}
	if topK > tinyfishMaxResults {
		topK = tinyfishMaxResults
	}
	req, err := f.newRequest(ctx, query)
	if err != nil {
		return webSearchResults{}, err
	}
	resp, err := tooldiagnostics.Do(toolHTTPClient, req)
	if err != nil {
		return webSearchResults{}, err
	}
	defer resp.Body.Close()
	switch resp.StatusCode {
	case http.StatusUnauthorized, http.StatusForbidden:
		return webSearchResults{}, fmt.Errorf("tinyfish: HTTP %d: the API key was rejected; check search_api_key or TINYFISH_API_KEY", resp.StatusCode)
	case http.StatusPaymentRequired:
		return webSearchResults{}, fmt.Errorf("tinyfish: HTTP 402: the account is out of credits")
	case http.StatusTooManyRequests:
		msg := "tinyfish: HTTP 429: rate limited"
		if wait, ok := parseRetryAfter(resp.Header.Get("Retry-After")); ok {
			msg += fmt.Sprintf("; retry after %s", wait.Round(time.Second))
		}
		return webSearchResults{}, fmt.Errorf("%s", msg)
	}
	if resp.StatusCode >= 400 {
		b, _ := io.ReadAll(io.LimitReader(resp.Body, 4096))
		return webSearchResults{}, fmt.Errorf("tinyfish: HTTP %d: %s", resp.StatusCode, strings.TrimSpace(string(b)))
	}
	var parsed struct {
		Results []struct {
			Title   string `json:"title"`
			URL     string `json:"url"`
			Snippet string `json:"snippet"`
			Date    string `json:"date"`
		} `json:"results"`
	}
	if err := json.NewDecoder(io.LimitReader(resp.Body, tinyfishResponseLimit)).Decode(&parsed); err != nil {
		return webSearchResults{}, err
	}
	results := webSearchResults{items: make([]webSearchResultItem, 0, len(parsed.Results))}
	for _, r := range parsed.Results {
		if len(results.items) >= topK {
			break
		}
		if strings.TrimSpace(r.URL) == "" {
			continue
		}
		results.items = append(results.items, webSearchResultItem{
			citation: llm.Citation{Title: r.Title, URL: r.URL, Snippet: cleanSnippet(r.Snippet), Source: "web"},
			content:  r.Snippet,
			date:     r.Date,
		})
	}
	if len(results.items) == 0 {
		return webSearchResults{notice: "No web results found for this query."}, nil
	}
	return results, nil
}
