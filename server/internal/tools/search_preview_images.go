package tools

import (
	"context"
	"html"
	"io"
	"net/http"
	"regexp"
	"strings"
	"sync"
	"time"

	"aivory/server/internal/llm"
	"aivory/server/internal/netsafe"
)

const (
	// A gallery reads well with about six pictures; stop looking once that many
	// results carry one.
	searchPreviewImageTarget = 6
	// Pages are probed in parallel and the whole step is bounded, so a slow site
	// delays the answer by at most this much.
	searchPreviewTimeout   = 4 * time.Second
	searchPreviewMaxPages  = 6
	searchPreviewHeadBytes = 192 << 10
)

// searchPreviewHTTPClient reads result pages chosen by the search backend, so it
// uses the strict public-address client. Tests replace it.
var searchPreviewHTTPClient = func() *http.Client { return netsafe.SafeClient(searchPreviewTimeout) }

var (
	searchPreviewMetaRe = regexp.MustCompile(`(?is)<meta\b[^>]*>`)
	searchPreviewLinkRe = regexp.MustCompile(`(?is)<link\b[^>]*\brel\s*=\s*["']?image_src["']?[^>]*>`)
	searchPreviewAttrRe = regexp.MustCompile(`(?is)\b(property|name|content|href|itemprop)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))`)
)

// searchPreviewKeys ranks the page's own sharing image declarations.
var searchPreviewKeys = map[string]int{
	"og:image:secure_url": 1, "og:image:url": 2, "og:image": 2,
	"twitter:image": 3, "twitter:image:src": 3, "image": 4, "thumbnailurl": 4,
}

// enrichSearchPreviewImages gives image-less results the preview picture their
// page declares for link sharing (Open Graph / Twitter card), when the model
// asked to show images. Many search backends return text-only results, which
// otherwise leaves the answer without any pictures. Only the page head is read.
func enrichSearchPreviewImages(ctx context.Context, citations []llm.Citation) {
	have := 0
	var pending []int
	for i := range citations {
		if citations[i].ImageURL != "" || citations[i].ThumbnailURL != "" {
			have++
			continue
		}
		if citations[i].Source == "web" && searchImageURL(citations[i].URL) != "" && len(pending) < searchPreviewMaxPages {
			pending = append(pending, i)
		}
	}
	if have >= searchPreviewImageTarget || len(pending) == 0 {
		return
	}
	ctx, cancel := context.WithTimeout(ctx, searchPreviewTimeout)
	defer cancel()
	client := searchPreviewHTTPClient()
	found := make([]string, len(pending))
	var wg sync.WaitGroup
	for slot, index := range pending {
		wg.Add(1)
		go func(slot int, pageURL string) {
			defer wg.Done()
			defer func() { _ = recover() }()
			found[slot] = fetchSearchPreviewImage(ctx, client, pageURL)
		}(slot, citations[index].URL)
	}
	wg.Wait()
	seen := map[string]bool{}
	for i := range citations {
		if citations[i].ImageURL != "" {
			seen[citations[i].ImageURL] = true
		}
	}
	for slot, index := range pending {
		image := found[slot]
		if image == "" || seen[image] || have >= searchPreviewImageTarget {
			continue
		}
		seen[image] = true
		citations[index].ImageURL = image
		have++
	}
}

func fetchSearchPreviewImage(ctx context.Context, client *http.Client, pageURL string) string {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, pageURL, nil)
	if err != nil {
		return ""
	}
	req.Header.Set("User-Agent", "Mozilla/5.0 (compatible; AivorySearchPreview/1.0)")
	req.Header.Set("Accept", "text/html,application/xhtml+xml;q=0.9,*/*;q=0.1")
	resp, err := client.Do(req)
	if err != nil {
		return ""
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode > 299 {
		return ""
	}
	if contentType := strings.ToLower(resp.Header.Get("Content-Type")); contentType != "" && !strings.Contains(contentType, "html") {
		return ""
	}
	raw, err := io.ReadAll(io.LimitReader(resp.Body, searchPreviewHeadBytes))
	if err != nil && len(raw) == 0 {
		return ""
	}
	base := pageURL
	if resp.Request != nil && resp.Request.URL != nil {
		base = resp.Request.URL.String()
	}
	return searchPreviewImageFromHTML(string(raw), base)
}

// searchPreviewImageFromHTML returns the best sharing image declared in the
// page head, resolved against the page address; logos and icons are skipped.
func searchPreviewImageFromHTML(body, pageURL string) string {
	if end := strings.Index(strings.ToLower(body), "</head>"); end >= 0 {
		body = body[:end]
	}
	best, bestRank := "", 99
	consider := func(raw string, rank int) {
		if rank >= bestRank {
			return
		}
		image := pageImageURL(raw, pageURL)
		if image == "" || decorativePageImage(image, "", "") || strings.HasSuffix(strings.ToLower(strings.SplitN(image, "?", 2)[0]), ".svg") {
			return
		}
		best, bestRank = image, rank
	}
	for _, tag := range searchPreviewMetaRe.FindAllString(body, 256) {
		attributes := searchPreviewAttributes(tag)
		key := strings.ToLower(strings.TrimSpace(attributes["property"]))
		if key == "" {
			key = strings.ToLower(strings.TrimSpace(attributes["name"]))
		}
		if key == "" {
			key = strings.ToLower(strings.TrimSpace(attributes["itemprop"]))
		}
		if rank, ok := searchPreviewKeys[key]; ok {
			consider(attributes["content"], rank)
		}
	}
	for _, tag := range searchPreviewLinkRe.FindAllString(body, 4) {
		consider(searchPreviewAttributes(tag)["href"], 5)
	}
	return best
}

func searchPreviewAttributes(tag string) map[string]string {
	attributes := map[string]string{}
	for _, match := range searchPreviewAttrRe.FindAllStringSubmatch(tag, -1) {
		value := match[2]
		if value == "" {
			value = match[3]
		}
		if value == "" {
			value = match[4]
		}
		attributes[strings.ToLower(match[1])] = html.UnescapeString(value)
	}
	return attributes
}
