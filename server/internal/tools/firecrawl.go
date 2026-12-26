package tools

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strings"
	"time"

	"aivory/server/internal/llm"
	"aivory/server/internal/tooldiagnostics"
)

// Firecrawl Search (POST https://api.firecrawl.dev/v2/search). The settings
// resolver supplies the effective API key after applying saved settings over
// environment defaults. A key is sent as "Authorization: Bearer <key>". Without
// one the request goes out keyless, which Firecrawl answers within a rate limit
// but refuses from addresses it takes for a VPN or proxy, including most server
// and cloud addresses; deployments should set a key.
const (
	firecrawlSearchEndpoint = "https://api.firecrawl.dev/v2/search"
	firecrawlResponseLimit  = 4 << 20
	firecrawlMaxResults     = 20
)

type firecrawlSearcher struct{ apiKey string }

func newFirecrawlSearcher(apiKey string) *firecrawlSearcher {
	return &firecrawlSearcher{apiKey: strings.TrimSpace(apiKey)}
}

func (f *firecrawlSearcher) Search(ctx context.Context, query string, topK int) (string, []llm.Citation, error) {
	results, err := f.search(ctx, query, topK, webSearchOptions{})
	text, citations := results.output()
	return text, citations, err
}

func (f *firecrawlSearcher) newRequest(ctx context.Context, query string, count int) (*http.Request, error) {
	body, _ := json.Marshal(map[string]any{
		"query": query,
		"limit": count,
	})
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, firecrawlSearchEndpoint, bytes.NewReader(body))
	if err != nil {
		return nil, err
	}
	if f.apiKey != "" {
		req.Header.Set("Authorization", "Bearer "+f.apiKey)
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", "application/json")
	return req, nil
}

func (f *firecrawlSearcher) search(ctx context.Context, query string, topK int, _ webSearchOptions) (webSearchResults, error) {
	query = strings.TrimSpace(query)
	if query == "" {
		return webSearchResults{}, &llm.ToolUserError{Message: "query is required"}
	}
	if topK <= 0 {
		topK = defaultWebSearchResults
	}
	if topK > firecrawlMaxResults {
		topK = firecrawlMaxResults
	}
	req, err := f.newRequest(ctx, query, topK)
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
		if f.apiKey == "" {
			// Firecrawl refuses keyless requests from addresses it takes for a
			// VPN or proxy, which includes most server and cloud addresses.
			return webSearchResults{}, fmt.Errorf("firecrawl: HTTP %d: Firecrawl refused a request without an API key; set search_api_key or FIRECRAWL_API_KEY", resp.StatusCode)
		}
		return webSearchResults{}, fmt.Errorf("firecrawl: HTTP %d: the API key was rejected; check search_api_key or FIRECRAWL_API_KEY", resp.StatusCode)
	case http.StatusPaymentRequired:
		return webSearchResults{}, fmt.Errorf("firecrawl: HTTP 402: the account is out of credits")
	case http.StatusTooManyRequests:
		msg := "firecrawl: HTTP 429: rate limited"
		if wait, ok := parseRetryAfter(resp.Header.Get("Retry-After")); ok {
			msg += fmt.Sprintf("; retry after %s", wait.Round(time.Second))
		}
		if f.apiKey == "" {
			msg += ". Keyless requests are rate limited per IP; configure an API key for more"
		}
		return webSearchResults{}, fmt.Errorf("%s", msg)
	}
	if resp.StatusCode >= 400 {
		b, _ := io.ReadAll(io.LimitReader(resp.Body, 4096))
		return webSearchResults{}, fmt.Errorf("firecrawl: HTTP %d: %s", resp.StatusCode, strings.TrimSpace(string(b)))
	}
	var parsed struct {
		Data struct {
			Web []struct {
				Title       string `json:"title"`
				URL         string `json:"url"`
				Description string `json:"description"`
			} `json:"web"`
		} `json:"data"`
	}
	if err := json.NewDecoder(io.LimitReader(resp.Body, firecrawlResponseLimit)).Decode(&parsed); err != nil {
		return webSearchResults{}, err
	}
	results := webSearchResults{items: make([]webSearchResultItem, 0, len(parsed.Data.Web))}
	for _, r := range parsed.Data.Web {
		if len(results.items) >= topK {
			break
		}
		if strings.TrimSpace(r.URL) == "" {
			continue
		}
		results.items = append(results.items, webSearchResultItem{
			citation: llm.Citation{Title: r.Title, URL: r.URL, Snippet: cleanSnippet(r.Description), Source: "web"},
			content:  r.Description,
		})
	}
	if len(results.items) == 0 {
		return webSearchResults{notice: "No web results found for this query."}, nil
	}
	return results, nil
}
