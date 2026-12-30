package tools

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"regexp"
	"strings"

	"aivory/server/internal/llm"
	"aivory/server/internal/tooldiagnostics"
)

// Searcher is the pluggable web-search backend abstraction (§4.4). Swap Serper
// for Brave/Tavily/AnySearch/SearXNG by providing another implementation — the tool
// code is backend-agnostic.
type Searcher interface {
	Search(ctx context.Context, query string, topK int) (text string, citations []llm.Citation, err error)
}

// newSearcher builds the configured searcher. Serper/Brave/Tavily/TinySearch require a
// key, DeepSeek an API key, SearXNG a base URL, and Yuanbao a Tencent Cloud SecretId/SecretKey pair.
// DuckDuckGo needs no configuration; AnySearch supports anonymous requests
// through its fixed official endpoint. You.com uses the resolved API key when
// present and its keyless endpoint otherwise. Keenable and Firecrawl do the same.
func newSearcher(provider, apiKey, baseURL, secretID, secretKey string, selectedEngines ...[]string) Searcher {
	switch strings.ToLower(provider) {
	case "serper":
		if apiKey == "" {
			return nil
		}
		return &serperSearcher{apiKey: apiKey}
	case "brave":
		if apiKey == "" {
			return nil
		}
		return &braveSearcher{apiKey: apiKey}
	case "tavily":
		if apiKey == "" {
			return nil
		}
		return &tavilySearcher{apiKey: apiKey}
	case "yuanbao":
		secretID, secretKey = strings.TrimSpace(secretID), strings.TrimSpace(secretKey)
		if secretID == "" || secretKey == "" {
			return nil
		}
		return &yuanbaoSearcher{secretID: secretID, secretKey: secretKey}
	case "deepseek":
		if strings.TrimSpace(apiKey) == "" {
			return nil
		}
		return &deepSeekSearcher{apiKey: strings.TrimSpace(apiKey)}
	case "anysearch":
		return &anySearchSearcher{apiKey: strings.TrimSpace(apiKey)}
	case "youcom", "you":
		// Opt-in only (never chosen by auto). Keyless when no key is set.
		return newYouComSearcher(apiKey)
	case "keenable":
		// Opt-in only (never chosen by auto). Keyless when no key is set.
		return newKeenableSearcher(apiKey)
	case "firecrawl":
		// Opt-in only (never chosen by auto). Keyless when no key is set.
		return newFirecrawlSearcher(apiKey)
	case "tinyfish":
		// Opt-in only (never chosen by auto). No keyless tier, so unset means unconfigured.
		if strings.TrimSpace(apiKey) == "" {
			return nil
		}
		return newTinyfishSearcher(apiKey)
	case "searxng":
		if baseURL == "" {
			return nil
		}
		return &searxngSearcher{baseURL: strings.TrimRight(baseURL, "/"), engines: firstEngineSelection(selectedEngines)}
	case "duckduckgo", "ddg":
		// Free, keyless scraping of DuckDuckGo's public HTML endpoints.
		return &duckduckgoSearcher{}
	case "", "auto":
		if apiKey != "" {
			return &serperSearcher{apiKey: apiKey}
		}
		if baseURL != "" {
			return &searxngSearcher{baseURL: strings.TrimRight(baseURL, "/"), engines: firstEngineSelection(selectedEngines)}
		}
		// DuckDuckGo deliberately stays OUT of auto: silently sending user
		// queries to a third-party scraper target is an admin privacy call,
		// and the free endpoints are unstable from datacenter IPs.
		return nil
	default:
		return nil
	}
}

// serperSearcher hits https://google.serper.dev/search.
type serperSearcher struct{ apiKey string }

func (s *serperSearcher) Search(ctx context.Context, query string, topK int) (string, []llm.Citation, error) {
	results, err := s.search(ctx, query, topK, webSearchOptions{})
	text, citations := results.output()
	return text, citations, err
}

func (s *serperSearcher) search(ctx context.Context, query string, topK int, _ webSearchOptions) (webSearchResults, error) {
	body, _ := json.Marshal(map[string]any{"q": query, "num": topK})
	req, _ := http.NewRequestWithContext(ctx, "POST", "https://google.serper.dev/search", strings.NewReader(string(body)))
	req.Header.Set("x-api-key", s.apiKey)
	req.Header.Set("content-type", "application/json")
	resp, err := tooldiagnostics.Do(toolHTTPClient, req)
	if err != nil {
		return webSearchResults{}, err
	}
	defer resp.Body.Close()
	if resp.StatusCode >= 400 {
		// Bounded read: a provider error page must not enter the model context whole.
		b, _ := io.ReadAll(io.LimitReader(resp.Body, 4096))
		return webSearchResults{}, fmt.Errorf("serper: HTTP %d: %s", resp.StatusCode, strings.TrimSpace(string(b)))
	}
	var parsed map[string]any
	if err := json.NewDecoder(resp.Body).Decode(&parsed); err != nil {
		return webSearchResults{}, err
	}
	organic, _ := parsed["organic"].([]any)
	results := webSearchResults{items: make([]webSearchResultItem, 0, len(organic))}
	for _, r := range organic {
		rm, _ := r.(map[string]any)
		title, _ := rm["title"].(string)
		link, _ := rm["link"].(string)
		snippetRaw, _ := rm["snippet"].(string)
		snippet := cleanSnippet(snippetRaw)
		content, _ := rm["raw_content"].(string)
		if content == "" {
			content, _ = rm["content"].(string)
		}
		date, _ := rm["date"].(string)
		imageURL, _ := rm["imageUrl"].(string)
		thumbnailURL, _ := rm["thumbnailUrl"].(string)
		imageURL, thumbnailURL = searchImageURL(imageURL), searchImageURL(thumbnailURL)
		results.items = append(results.items, webSearchResultItem{
			citation: llm.Citation{Title: title, URL: link, Snippet: snippet, Source: "web", ImageURL: imageURL, ThumbnailURL: thumbnailURL},
			content:  content,
			date:     date,
		})
	}
	return results, nil
}

// braveSearcher hits https://api.search.brave.com/res/v1/web/search.
type braveSearcher struct{ apiKey string }

func (b *braveSearcher) Search(ctx context.Context, query string, topK int) (string, []llm.Citation, error) {
	results, err := b.search(ctx, query, topK, webSearchOptions{})
	text, citations := results.output()
	return text, citations, err
}

func (b *braveSearcher) search(ctx context.Context, query string, topK int, _ webSearchOptions) (webSearchResults, error) {
	u := fmt.Sprintf("https://api.search.brave.com/res/v1/web/search?q=%s&count=%d", url.QueryEscape(query), topK)
	req, _ := http.NewRequestWithContext(ctx, "GET", u, nil)
	req.Header.Set("X-Subscription-Token", b.apiKey)
	req.Header.Set("Accept", "application/json")
	resp, err := tooldiagnostics.Do(toolHTTPClient, req)
	if err != nil {
		return webSearchResults{}, err
	}
	defer resp.Body.Close()
	if resp.StatusCode >= 400 {
		bd, _ := io.ReadAll(resp.Body)
		return webSearchResults{}, fmt.Errorf("brave: %s", string(bd))
	}
	var parsed struct {
		Web struct {
			Results []struct {
				Title       string `json:"title"`
				URL         string `json:"url"`
				Description string `json:"description"`
				Content     string `json:"content"`
				RawContent  string `json:"raw_content"`
				PageAge     string `json:"page_age"`
				Thumbnail   struct {
					Src      string `json:"src"`
					Original string `json:"original"`
				} `json:"thumbnail"`
			} `json:"results"`
		} `json:"web"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&parsed); err != nil {
		return webSearchResults{}, err
	}
	results := webSearchResults{items: make([]webSearchResultItem, 0, len(parsed.Web.Results))}
	for _, r := range parsed.Web.Results {
		snippet := cleanSnippet(r.Description)
		content := r.RawContent
		if content == "" {
			content = r.Content
		}
		imageURL, thumbnailURL := searchImageURL(r.Thumbnail.Original), searchImageURL(r.Thumbnail.Src)
		results.items = append(results.items, webSearchResultItem{
			citation: llm.Citation{Title: r.Title, URL: r.URL, Snippet: snippet, Source: "web", ImageURL: imageURL, ThumbnailURL: thumbnailURL},
			content:  content,
			date:     r.PageAge,
		})
	}
	return results, nil
}

// tavilySearcher hits https://api.tavily.com/search.
type tavilySearcher struct{ apiKey string }

func (t *tavilySearcher) Search(ctx context.Context, query string, topK int) (string, []llm.Citation, error) {
	results, err := t.search(ctx, query, topK, webSearchOptions{})
	text, citations := results.output()
	return text, citations, err
}

func (t *tavilySearcher) search(ctx context.Context, query string, topK int, _ webSearchOptions) (webSearchResults, error) {
	body, _ := json.Marshal(map[string]any{
		"query":               query,
		"max_results":         topK,
		"search_depth":        "basic",
		"include_answer":      false,
		"include_raw_content": "markdown",
		"topic":               "general",
	})
	req, _ := http.NewRequestWithContext(ctx, "POST", "https://api.tavily.com/search", strings.NewReader(string(body)))
	req.Header.Set("Authorization", "Bearer "+t.apiKey)
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", "application/json")
	resp, err := tooldiagnostics.Do(toolHTTPClient, req)
	if err != nil {
		return webSearchResults{}, err
	}
	defer resp.Body.Close()
	if resp.StatusCode >= 400 {
		bd, _ := io.ReadAll(io.LimitReader(resp.Body, 4096))
		return webSearchResults{}, fmt.Errorf("tavily: HTTP %d: %s", resp.StatusCode, string(bd))
	}
	var parsed struct {
		Results []struct {
			Title         string  `json:"title"`
			URL           string  `json:"url"`
			Content       string  `json:"content"`
			RawContent    string  `json:"raw_content"`
			Score         float64 `json:"score"`
			PublishedDate string  `json:"published_date"`
		} `json:"results"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&parsed); err != nil {
		return webSearchResults{}, err
	}
	if len(parsed.Results) == 0 {
		return webSearchResults{notice: "No web results found for this query."}, nil
	}
	results := webSearchResults{items: make([]webSearchResultItem, 0, len(parsed.Results))}
	for _, r := range parsed.Results {
		snippet := cleanSnippet(r.Content)
		results.items = append(results.items, webSearchResultItem{
			citation: llm.Citation{Title: r.Title, URL: r.URL, Snippet: snippet, Source: "web"},
			content:  r.RawContent,
			date:     r.PublishedDate,
		})
	}
	return results, nil
}

// searxngSearcher queries a self-hosted SearXNG instance over JSON.
type searxngSearcher struct {
	baseURL     string
	engines     []string
	resultCount int // Explicit admin setting; zero preserves legacy top_k/single-page behavior.
}

type searxngResult struct {
	Title        string `json:"title"`
	URL          string `json:"url"`
	Content      string `json:"content"`
	PublishedAt  string `json:"publishedDate"`
	ImageURL     string `json:"img_src"`
	ThumbnailURL string `json:"thumbnail_src"`
	Thumbnail    string `json:"thumbnail"`
}

type searxngPage struct {
	Results []searxngResult `json:"results"`
	// Failed engines explain an empty response on self-hosted instances.
	UnresponsiveEngines [][]any `json:"unresponsive_engines"`
}

func firstEngineSelection(selections [][]string) []string {
	if len(selections) == 0 || len(selections[0]) == 0 {
		return nil
	}
	return append([]string(nil), selections[0]...)
}

// parseSearchEngines accepts the compact value used by the administrator
// settings page. SearXNG accepts engine names and shortcuts (for example
// "bing" or "ddg"), so Aivory deliberately does not maintain a fixed engine
// catalog. An empty value leaves SearXNG's own enabled-engine set untouched.
func parseSearchEngines(value string) []string {
	parts := strings.Split(value, ",")
	seen := make(map[string]struct{}, len(parts))
	engines := make([]string, 0, len(parts))
	for _, part := range parts {
		part = strings.TrimSpace(part)
		if part == "" {
			continue
		}
		part = strings.ToLower(part)
		if _, exists := seen[part]; exists {
			continue
		}
		seen[part] = struct{}{}
		engines = append(engines, part)
	}
	return engines
}

func (s *searxngSearcher) Search(ctx context.Context, query string, topK int) (string, []llm.Citation, error) {
	return s.SearchWithOptions(ctx, query, topK, webSearchOptions{})
}

func (s *searxngSearcher) SearchWithOptions(ctx context.Context, query string, topK int, options webSearchOptions) (string, []llm.Citation, error) {
	options, err := normalizeWebSearchOptions(options)
	if err != nil {
		return "", nil, err
	}
	// baseURL is used verbatim (an instance may legitimately be MOUNTED under a
	// /search subpath, so stripping the suffix would break it); an admin who
	// pasted the endpoint by mistake gets a targeted hint on the resulting 404.
	params := url.Values{
		"q":          []string{query},
		"format":     []string{"json"},
		"safesearch": []string{"1"},
	}
	if len(s.engines) > 0 {
		params.Set("engines", strings.Join(s.engines, ","))
	}
	if len(options.Engines) > 0 {
		// A per-call choice may narrow the administrator's configured engine
		// set, but must never replace it with an unconfigured engine. When the
		// administrator configured no set, the instance's own enabled engines
		// remain the boundary and a per-call choice only narrows those.
		if len(s.engines) > 0 {
			for _, requested := range options.Engines {
				allowed := false
				for _, configured := range s.engines {
					if requested == strings.ToLower(strings.Join(strings.Fields(configured), " ")) {
						allowed = true
						break
					}
				}
				if !allowed {
					return "", nil, &llm.ToolUserError{Message: "requested engine is outside the administrator's configured search engines; choose from the tool schema or omit engines"}
				}
			}
		}
		params.Set("engines", strings.Join(options.Engines, ","))
	}
	if len(options.Categories) > 0 {
		params.Set("categories", strings.Join(options.Categories, ","))
	}
	if options.TimeRange != "" {
		params.Set("time_range", options.TimeRange)
	}
	if options.Language != "" {
		params.Set("language", options.Language)
	}
	if options.PageNo != nil {
		params.Set("pageno", fmt.Sprint(*options.PageNo))
	}
	if options.SafeSearch != nil {
		params.Set("safesearch", fmt.Sprint(*options.SafeSearch))
	}
	if s.resultCount > 0 {
		topK = s.resultCount
	}
	if topK <= 0 {
		topK = 5
	}
	pageNo := 1
	if options.PageNo != nil {
		pageNo = *options.PageNo
	}
	results := make([]searxngResult, 0, topK)
	seen := make(map[string]bool, topK)
	partialReason := ""
	for {
		page, err := s.searchPage(ctx, params, options.Language)
		if err != nil {
			tooldiagnostics.Note(ctx, query, err)
			if len(results) == 0 || ctx.Err() == context.Canceled {
				return "", nil, err
			}
			partialReason = "a later results page could not be fetched"
			break
		}
		if failed := formatUnresponsiveEngines(page.UnresponsiveEngines); failed != "" {
			tooldiagnostics.Note(ctx, query, fmt.Errorf("searxng unresponsive engines: %s", failed))
		}
		if len(page.Results) == 0 && len(results) == 0 {
			if failed := formatUnresponsiveEngines(page.UnresponsiveEngines); failed != "" {
				return "", nil, fmt.Errorf("searxng: 0 results because its search engines did not respond: %s. The instance reached its engines but they failed — commonly the upstream engine (Google/Bing/…) blocks the server's IP, the engine is rate-limited, or it's misconfigured. Check the instance's outbound network and engine settings; try a different engine in settings.yml", failed)
			}
			if len(options.Categories) > 0 || options.TimeRange != "" || options.Language != "" || len(options.Engines) > 0 {
				return "No web results found for this query with the selected filters. If another search is needed, refine the keywords or broaden optional categories/language/engine filters while preserving the user's explicit source and date constraints. Do not present older sources as current news.", nil, nil
			}
			return "No web results found for this query.", nil, nil
		}
		added := 0
		for _, result := range page.Results {
			key := canonicalBatchURL(result.URL)
			// Multiple images may legitimately share one source page.
			if imageURL := searchImageURL(result.ImageURL); imageURL != "" {
				key += "|image:" + canonicalBatchURL(imageURL)
			} else if thumbnailURL := searchImageURL(result.ThumbnailURL); thumbnailURL != "" {
				key += "|image:" + canonicalBatchURL(thumbnailURL)
			} else if thumbnailURL := searchImageURL(result.Thumbnail); thumbnailURL != "" {
				key += "|image:" + canonicalBatchURL(thumbnailURL)
			}
			if strings.TrimSpace(result.URL) == "" && strings.TrimSpace(result.ImageURL) == "" {
				key = result.Title + "|" + result.Content
			}
			if seen[key] {
				continue
			}
			seen[key] = true
			results = append(results, result)
			added++
			if len(results) == topK {
				break
			}
		}
		// Only an explicitly configured count enables automatic pagination.
		// Never retry empty/repeated pages or escape the existing call deadline.
		if len(results) >= topK || s.resultCount == 0 {
			break
		}
		if added == 0 {
			partialReason = "the instance returned no more unique results"
			break
		}
		if pageNo >= 10 {
			partialReason = "the search reached the page limit"
			break
		}
		if ctx.Err() != nil {
			if ctx.Err() == context.Canceled {
				return "", nil, ctx.Err()
			}
			partialReason = "the search time budget was reached"
			break
		}
		pageNo++
		params.Set("pageno", fmt.Sprint(pageNo))
	}
	citations := make([]llm.Citation, 0, len(results))
	var out strings.Builder
	for i, r := range results {
		// Preserve the full engine-provided excerpt; this is still a search
		// snippet, not a fetched page body.
		snippet := normalizeSnippet(r.Content)
		imageURL := searchImageURL(r.ImageURL)
		thumbnailURL := searchImageURL(r.ThumbnailURL)
		if thumbnailURL == "" {
			thumbnailURL = searchImageURL(r.Thumbnail)
		}
		citations = append(citations, llm.Citation{
			ID: fmt.Sprintf("w_%d", i+1), Index: i + 1,
			Title: r.Title, URL: r.URL, Snippet: snippet, Source: "web",
			ImageURL: imageURL, ThumbnailURL: thumbnailURL,
		})
		fmt.Fprintf(&out, "[%d] %s\n%s\n%s\n", i+1, r.Title, r.URL, snippet)
		writeSearchImageURLs(&out, imageURL, thumbnailURL)
		if r.PublishedAt != "" {
			fmt.Fprintf(&out, "(date: %s)\n", r.PublishedAt)
		}
		out.WriteString("\n")
	}
	if partialReason != "" {
		fmt.Fprintf(&out, "Returned %d of %d requested results: %s.\n", len(results), topK, partialReason)
	}
	return out.String(), citations, nil
}

func (s *searxngSearcher) searchPage(ctx context.Context, params url.Values, language string) (searxngPage, error) {
	var parsed searxngPage
	u := fmt.Sprintf("%s/search?%s", s.baseURL, params.Encode())
	req, err := http.NewRequestWithContext(ctx, "GET", u, nil)
	if err != nil {
		return parsed, err
	}
	req.Header.Set("Accept", "application/json")
	// SearXNG's default bot limiter blocks user agents that match bot/crawler
	// patterns and requests without an Accept-Language — identify plainly but
	// without tripping either check.
	req.Header.Set("User-Agent", "Mozilla/5.0 (compatible; Aivory/1.0)")
	req.Header.Set("Accept-Language", "en")
	if language != "" && !strings.EqualFold(language, "all") {
		req.Header.Set("Accept-Language", language)
	}
	resp, err := tooldiagnostics.Do(toolHTTPClient, req)
	if err != nil {
		return parsed, err
	}
	defer resp.Body.Close()
	if resp.StatusCode >= 400 {
		bd, _ := io.ReadAll(io.LimitReader(resp.Body, 4096))
		body := string(bd)
		// Map the classic self-hosted misconfigurations to actionable errors
		// instead of an opaque HTML error page:
		//  403 + Cloudflare challenge markers → the domain sits behind a
		//        Cloudflare JS challenge no server-side client can pass;
		//  403 otherwise → the JSON output format is disabled (SearXNG ships
		//        with search.formats: [html] only);
		//  429 → the bot limiter is rejecting server-side requests.
		switch resp.StatusCode {
		case http.StatusForbidden:
			// Challenge detection keys on challenge-specific markers only — a
			// bare "Server: cloudflare" header just means the domain is proxied
			// and would misdiagnose the far more common formats-disabled 403.
			if strings.Contains(body, "challenges.cloudflare.com") || strings.Contains(body, "Just a moment") ||
				strings.EqualFold(resp.Header.Get("cf-mitigated"), "challenge") {
				return parsed, fmt.Errorf("searxng: HTTP 403 — the domain is behind a Cloudflare challenge that server-side requests cannot pass; point search_base_url at the origin directly (internal address), set the DNS record to DNS-only, or add a Cloudflare WAF skip rule for this host")
			}
			return parsed, fmt.Errorf("searxng: HTTP 403 — the instance likely has the JSON API disabled; add \"json\" to search.formats in settings.yml (formats: [html, json]) and restart SearXNG")
		case http.StatusTooManyRequests:
			return parsed, fmt.Errorf("searxng: HTTP 429 — the instance's bot limiter is blocking server-side requests; disable the limiter or allowlist this server in limiter.toml")
		case http.StatusNotFound:
			return parsed, fmt.Errorf("searxng: HTTP 404 — check that search_base_url points at the instance root (it should not include the /search path itself)")
		}
		return parsed, fmt.Errorf("searxng: HTTP %d: %s", resp.StatusCode, body)
	}
	if err := json.NewDecoder(resp.Body).Decode(&parsed); err != nil {
		// A 200 with a non-JSON body means the instance answered with an HTML
		// page (JSON format disabled, or a reverse proxy error page).
		return parsed, fmt.Errorf("searxng: response was not JSON (%v) — verify format=json is enabled on the instance (search.formats in settings.yml)", err)
	}
	return parsed, nil
}

// Image URLs are rendered by the client, never fetched by the search server.
// Accept only absolute web URLs, excluding credentials and active/local schemes.
func searchImageURL(raw string) string {
	raw = strings.TrimSpace(raw)
	parsed, err := url.Parse(raw)
	if err != nil || parsed.Hostname() == "" || parsed.User != nil || parsed.Opaque != "" {
		return ""
	}
	if parsed.Scheme != "https" && parsed.Scheme != "http" {
		return ""
	}
	return raw
}

func writeSearchImageURLs(out *strings.Builder, imageURL, thumbnailURL string) {
	if imageURL != "" {
		fmt.Fprintf(out, "image_url: %s\n", imageURL)
	}
	if thumbnailURL != "" {
		fmt.Fprintf(out, "thumbnail_url: %s\n", thumbnailURL)
	}
}

// --- DuckDuckGo (free, keyless) -------------------------------------------
//
// DuckDuckGo has no public search API, only the two server-rendered HTML
// endpoints below:
//
//	html.duckduckgo.com/html/  — full result cards with snippets
//	lite.duckduckgo.com/lite/  — a minimal table fallback
//
// The html endpoint is tried first; when it is bot-challenged, errored, or
// parsed to zero rows (layout shift), the request falls through to lite, whose
// independent markup confirms whether the query genuinely has no results.

const (
	ddgHTMLBase = "https://html.duckduckgo.com/html/"
	ddgLiteBase = "https://lite.duckduckgo.com/lite/"
	// ddgUserAgent: DuckDuckGo's bot filter trips on library-flavoured UAs, so
	// present a plain desktop browser one.
	ddgUserAgent = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36"
	ddgBodyCap   = 1 << 20 // result pages are ~100-400 KB; 1 MiB bounds a misbehaving endpoint
	// ddgMaxResults: one DDG result page carries at most 10 rows, so a larger
	// top_k cannot be served by the single request below.
	ddgMaxResults = 10
)

type duckduckgoSearcher struct {
	// Endpoint overrides exist for tests to serve fixtures; empty = the real
	// DuckDuckGo bases above.
	htmlEndpoint string
	liteEndpoint string
}

type ddgResult struct {
	title   string
	url     string
	snippet string
}

func (d *duckduckgoSearcher) html() string {
	if d.htmlEndpoint != "" {
		return d.htmlEndpoint
	}
	return ddgHTMLBase
}

func (d *duckduckgoSearcher) lite() string {
	if d.liteEndpoint != "" {
		return d.liteEndpoint
	}
	return ddgLiteBase
}

func (d *duckduckgoSearcher) Search(ctx context.Context, query string, topK int) (string, []llm.Citation, error) {
	if topK <= 0 {
		topK = defaultWebSearchResults
	}
	if topK > ddgMaxResults {
		topK = ddgMaxResults
	}
	htmlBody, htmlStatus, htmlErr := ddgGet(ctx, d.html(), query)
	htmlOK := htmlErr == nil && htmlStatus == http.StatusOK && !ddgBlockedPage(htmlBody)
	if htmlOK {
		if results := parseDDGHTML(htmlBody, topK); len(results) > 0 {
			return formatDDGResults(results)
		}
		// Zero parsed rows: confirm against lite (genuine miss or html layout shift).
	}

	liteBody, liteStatus, liteErr := ddgGet(ctx, d.lite(), query)
	liteOK := liteErr == nil && liteStatus == http.StatusOK && !ddgBlockedPage(liteBody)
	if liteOK {
		results := parseDDGLite(liteBody, topK)
		if len(results) == 0 {
			// An explicit empty message keeps the model from reading an empty
			// payload as a backend failure (same contract as SearXNG / Tavily).
			return "No web results found for this query.", nil, nil
		}
		return formatDDGResults(results)
	}

	// Both endpoints failed or were challenged. Surface why for each leg so the
	// admin sees the actual cause (403 vs challenge vs transport) plus the fix.
	reason := ddgEndpointProblem("lite.duckduckgo.com", liteStatus, liteBody, liteErr)
	if !htmlOK {
		reason += "; also " + ddgEndpointProblem("html.duckduckgo.com", htmlStatus, htmlBody, htmlErr)
	}
	return "", nil, fmt.Errorf(
		"duckduckgo: %s — DuckDuckGo's free endpoints rate-limit some server IPs (especially datacenter ranges); retry later or switch search_provider to Serper / Brave / Tavily / SearXNG",
		reason)
}

// ddgGet issues one keyless GET against an endpoint for the query. kl=wt-wt is
// DuckDuckGo's "no region preference" value.
func ddgGet(ctx context.Context, endpoint, query string) (body string, status int, err error) {
	params := url.Values{"q": []string{query}, "kl": []string{"wt-wt"}}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, endpoint+"?"+params.Encode(), nil)
	if err != nil {
		return "", 0, err
	}
	req.Header.Set("User-Agent", ddgUserAgent)
	req.Header.Set("Accept", "text/html,application/xhtml+xml")
	resp, err := tooldiagnostics.Do(toolHTTPClient, req)
	if err != nil {
		return "", 0, err
	}
	defer resp.Body.Close()
	raw, err := io.ReadAll(io.LimitReader(resp.Body, ddgBodyCap))
	if err != nil {
		return "", 0, err
	}
	return string(raw), resp.StatusCode, nil
}

// ddgBlockedPage reports whether a 200 page is actually DuckDuckGo's anti-bot
// interstitial (anomaly / Cloudflare challenge) rather than a results page. The
// markers are structural — the challenge's own class and script names — because
// result text is not evidence: a query like "captcha bypass" legitimately puts
// that word in the page, and a query like "anomaly detection" returns snippets
// that mention it.
func ddgBlockedPage(body string) bool {
	if strings.Contains(body, "anomaly-modal") ||
		strings.Contains(body, "challenge-platform") ||
		strings.Contains(body, "challenge-form") {
		return true
	}
	// Fallback for a re-marked-up challenge: bot-check wording counts only when
	// the page carries no result container at all.
	hasResults := strings.Contains(body, "results_links") || strings.Contains(body, "result-link")
	return !hasResults && strings.Contains(strings.ToLower(body), "captcha")
}

// ddgEndpointProblem renders one endpoint's failure as a short clause.
func ddgEndpointProblem(host string, status int, body string, err error) string {
	switch {
	case err != nil:
		return fmt.Sprintf("%s unreachable: %v", host, err)
	case status == http.StatusForbidden, status == http.StatusTooManyRequests:
		return fmt.Sprintf("%s rate-limited this server (HTTP %d)", host, status)
	case ddgBlockedPage(body):
		return fmt.Sprintf("%s returned an anti-bot challenge page", host)
	case status >= 400:
		return fmt.Sprintf("%s returned HTTP %d", host, status)
	default:
		return fmt.Sprintf("%s returned an unrecognised page", host)
	}
}

var (
	// ddgBlockRe anchors on each html-endpoint result container; the captured
	// class tail lets ads (result--ad) be skipped before parsing their rows.
	ddgBlockRe   = regexp.MustCompile(`class="result results_links([^"]*)"`)
	ddgLinkRe    = regexp.MustCompile(`(?s)<a[^>]*class="result__a"[^>]*?href="([^"]*)"[^>]*>(.*?)</a>`)
	ddgSnippetRe = regexp.MustCompile(`(?s)class="result__snippet"[^>]*>(.*?)</a>`)

	ddgLiteLinkRe    = regexp.MustCompile(`(?s)<a[^>]*href="([^"]*)"[^>]*class=['"]result-link['"][^>]*>(.*?)</a>`)
	ddgLiteSnippetRe = regexp.MustCompile(`(?s)class=['"]result-snippet['"][^>]*>(.*?)</td>`)

	ddgTagRe = regexp.MustCompile(`<[^>]*>`)
)

func parseDDGHTML(body string, topK int) []ddgResult {
	blocks := ddgBlockRe.FindAllStringSubmatchIndex(body, -1)
	results := make([]ddgResult, 0, len(blocks))
	for i, m := range blocks {
		if strings.Contains(body[m[2]:m[3]], "result--ad") {
			continue
		}
		segEnd := len(body)
		if i+1 < len(blocks) {
			segEnd = blocks[i+1][0]
		}
		seg := body[m[1]:segEnd]
		link := ddgLinkRe.FindStringSubmatch(seg)
		if link == nil {
			continue
		}
		r := ddgResult{
			title: ddgText(link[2]),
			url:   ddgResolveURL(htmlEntities.Replace(link[1])),
		}
		if snip := ddgSnippetRe.FindStringSubmatch(seg); snip != nil {
			r.snippet = cleanSnippet(ddgText(snip[1]))
		}
		if r.title == "" || r.url == "" {
			continue
		}
		results = append(results, r)
		if len(results) >= topK {
			break
		}
	}
	return results
}

func parseDDGLite(body string, topK int) []ddgResult {
	links := ddgLiteLinkRe.FindAllStringSubmatch(body, -1)
	snips := ddgLiteSnippetRe.FindAllStringSubmatch(body, -1)
	results := make([]ddgResult, 0, len(links))
	for i, link := range links {
		r := ddgResult{
			title: ddgText(link[2]),
			url:   ddgResolveURL(htmlEntities.Replace(link[1])),
		}
		if i < len(snips) {
			r.snippet = cleanSnippet(ddgText(snips[i][1]))
		}
		if r.title == "" || r.url == "" {
			continue
		}
		results = append(results, r)
		if len(results) >= topK {
			break
		}
	}
	return results
}

// ddgText reduces a result fragment (titles and snippets carry <b> search-term
// highlighting) to a single plain-text line.
func ddgText(fragment string) string {
	plain := htmlEntities.Replace(ddgTagRe.ReplaceAllString(fragment, ""))
	return strings.Join(strings.Fields(plain), " ")
}

// ddgResolveURL unwraps DuckDuckGo's redirect links
// (//duckduckgo.com/l/?uddg=<encoded target>&rut=…) into the real destination;
// direct http(s) links pass through. Anything else (tracking link without a
// target, relative junk) yields "" and the row is dropped.
func ddgResolveURL(raw string) string {
	raw = strings.TrimSpace(raw)
	if strings.HasPrefix(raw, "//") {
		raw = "https:" + raw
	}
	u, err := url.Parse(raw)
	if err != nil {
		return ""
	}
	if strings.EqualFold(u.Host, "duckduckgo.com") && strings.HasPrefix(u.Path, "/l/") {
		// The unwrapped target is re-parsed, so it faces the same scheme check
		// as a direct link.
		if u, err = url.Parse(strings.TrimSpace(u.Query().Get("uddg"))); err != nil {
			return ""
		}
	}
	if u.Scheme == "http" || u.Scheme == "https" {
		return u.String()
	}
	return ""
}

func formatDDGResults(results []ddgResult) (string, []llm.Citation, error) {
	citations := make([]llm.Citation, 0, len(results))
	out := strings.Builder{}
	for i, r := range results {
		citations = append(citations, llm.Citation{
			ID: fmt.Sprintf("w_%d", i+1), Index: i + 1,
			Title: r.title, URL: r.url, Snippet: r.snippet, Source: "web",
		})
		fmt.Fprintf(&out, "[%d] %s\n%s\n%s\n\n", i+1, r.title, r.url, r.snippet)
	}
	return out.String(), citations, nil
}

// cleanSnippet normalizes whitespace without discarding any excerpt text.
func cleanSnippet(s string) string {
	return normalizeSnippet(s)
}

func normalizeSnippet(s string) string {
	return strings.Join(strings.Fields(s), " ")
}

// formatUnresponsiveEngines renders SearXNG's unresponsive_engines
// ([[engine, reason, …], …]) as "engine (reason), …". Returns "" when none
// failed. Tolerant of shape drift across SearXNG versions (2- or 3-element
// entries, string or bool members).
func formatUnresponsiveEngines(entries [][]any) string {
	parts := make([]string, 0, len(entries))
	for _, e := range entries {
		if len(e) == 0 {
			continue
		}
		name := fmt.Sprintf("%v", e[0])
		if len(e) >= 2 {
			if reason := strings.TrimSpace(fmt.Sprintf("%v", e[1])); reason != "" {
				parts = append(parts, fmt.Sprintf("%s (%s)", name, reason))
				continue
			}
		}
		parts = append(parts, name)
	}
	return strings.Join(parts, ", ")
}
