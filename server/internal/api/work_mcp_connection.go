package api

import (
	"context"
	"net/url"
	"regexp"
	"sort"
	"strconv"
	"strings"

	"aivory/server/internal/store"
)

// Desktop work mode runs MCP services on the member's computer. The catalog
// therefore carries how to reach each service, without any credential: every
// header value, every query value and any path segment that looks like a key
// are withheld, and only their names are listed so the member can enter their
// own values on the desktop. Userinfo and fragments are dropped.

// workServerField is one credential the desktop asks the member for.
type workServerField struct {
	// header, query or path.
	Kind string `json:"kind"`
	// The header or query parameter name, or the path placeholder.
	Name string `json:"name"`
}

type workServerConnection struct {
	// Streamable HTTP endpoint; path secrets appear as {{pathN}}.
	URL    string            `json:"url"`
	Fields []workServerField `json:"fields"`
}

const maxWorkServerFields = 32

var (
	// Long random-looking segments (API keys embedded in the path) and key prefixes.
	workPathSecret = regexp.MustCompile(`^[A-Za-z0-9_.~-]{20,}$`)
	workKeyPrefix  = regexp.MustCompile(`^(sk|pk|ak|rk|key|tok|token|api)[-_]`)
	workHasDigit   = regexp.MustCompile(`[0-9]`)
	workHasLetter  = regexp.MustCompile(`[A-Za-z]`)
	workHeaderName = regexp.MustCompile("^[!#$%&'*+.^_`|~0-9A-Za-z-]{1,128}$")
)

func looksLikePathSecret(segment string) bool {
	if workKeyPrefix.MatchString(strings.ToLower(segment)) && len(segment) >= 12 {
		return true
	}
	return workPathSecret.MatchString(segment) && workHasDigit.MatchString(segment) && workHasLetter.MatchString(segment)
}

// workConnection describes a service for the desktop, or nil when its address
// is not an absolute http(s) URL.
func workConnection(raw string, headers map[string]string) *workServerConnection {
	parsed, err := url.Parse(strings.TrimSpace(raw))
	if err != nil || (parsed.Scheme != "https" && parsed.Scheme != "http") || parsed.Host == "" {
		return nil
	}
	fields := []workServerField{}
	parsed.User = nil
	parsed.Fragment = ""
	parsed.RawFragment = ""

	if parsed.Path != "" {
		segments := strings.Split(parsed.Path, "/")
		n := 0
		for i, segment := range segments {
			if !looksLikePathSecret(segment) {
				continue
			}
			n++
			name := "path" + strconv.Itoa(n)
			segments[i] = "{{" + name + "}}"
			fields = append(fields, workServerField{Kind: "path", Name: name})
		}
		parsed.Path = strings.Join(segments, "/")
		parsed.RawPath = ""
	}

	if parsed.RawQuery != "" {
		names := []string{}
		seen := map[string]bool{}
		for name := range parsed.Query() {
			if name != "" && !seen[name] {
				seen[name] = true
				names = append(names, name)
			}
		}
		sort.Strings(names)
		for _, name := range names {
			fields = append(fields, workServerField{Kind: "query", Name: name})
		}
		parsed.RawQuery = ""
	}

	headerNames := make([]string, 0, len(headers))
	for name := range headers {
		if workHeaderName.MatchString(name) {
			headerNames = append(headerNames, name)
		}
	}
	sort.Strings(headerNames)
	for _, name := range headerNames {
		fields = append(fields, workServerField{Kind: "header", Name: name})
	}
	if len(fields) > maxWorkServerFields {
		fields = fields[:maxWorkServerFields]
	}
	// {{ and }} would be escaped by String(); keep the placeholders readable.
	address := strings.NewReplacer("%7B%7B", "{{", "%7D%7D", "}}").Replace(parsed.String())
	return &workServerConnection{URL: address, Fields: fields}
}

// workServerConnections looks up the address of each service in the catalog:
// administrator services by id, the member's own in their personal scope.
func workServerConnections(ctx context.Context, d Deps, userID string, servers []workServerResponse) {
	if d.DB == nil {
		return
	}
	for i := range servers {
		switch servers[i].Kind {
		case "usermcp":
			if row, err := store.GetUserMCPServerScoped(ctx, d.DB, servers[i].ID, userID, ""); err == nil && row != nil {
				servers[i].Connection = workConnection(row.URL, row.Headers)
			}
		default:
			if row, err := store.GetMCPServer(ctx, d.DB, servers[i].ID); err == nil && row != nil && row.Enabled {
				servers[i].Connection = workConnection(row.URL, row.Headers)
			}
		}
	}
}
