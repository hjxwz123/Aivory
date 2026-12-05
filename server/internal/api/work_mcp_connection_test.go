package api

import (
	"reflect"
	"strings"
	"testing"
)

func TestWorkConnectionWithholdsEveryCredential(t *testing.T) {
	got := workConnection(
		"https://user:pass@mcp.example.com/v1/sk-live-0123456789abcdef/mcp/AbCdEf0123456789XyZ0123?api_key=secret-1&config=eyJrZXkiOiJzZWNyZXQifQ&config=two#frag",
		map[string]string{"Authorization": "Bearer secret-2", "X-Api-Key": "secret-3", "bad header": "x"},
	)
	if got == nil {
		t.Fatal("expected a connection")
	}
	if got.URL != "https://mcp.example.com/v1/{{path1}}/mcp/{{path2}}" {
		t.Fatalf("url = %q", got.URL)
	}
	for _, secret := range []string{"secret", "pass", "user", "sk-live", "eyJ", "frag", "AbCdEf"} {
		if strings.Contains(got.URL, secret) {
			t.Fatalf("url leaks %q: %s", secret, got.URL)
		}
	}
	want := []workServerField{
		{Kind: "path", Name: "path1"}, {Kind: "path", Name: "path2"},
		{Kind: "query", Name: "api_key"}, {Kind: "query", Name: "config"},
		{Kind: "header", Name: "Authorization"}, {Kind: "header", Name: "X-Api-Key"},
	}
	if !reflect.DeepEqual(got.Fields, want) {
		t.Fatalf("fields = %#v", got.Fields)
	}
}

func TestWorkConnectionKeepsPlainAddresses(t *testing.T) {
	got := workConnection(" https://docs.example.com/mcp ", nil)
	if got == nil || got.URL != "https://docs.example.com/mcp" || len(got.Fields) != 0 {
		t.Fatalf("got %#v", got)
	}
	// Readable path words stay; a short or letter-only segment is not a key.
	got = workConnection("http://localhost:8080/servers/github-tools/mcp", nil)
	if got == nil || got.URL != "http://localhost:8080/servers/github-tools/mcp" {
		t.Fatalf("got %#v", got)
	}
	for _, raw := range []string{"", "ftp://x.example/mcp", "/relative/mcp", "https://", "javascript:alert(1)"} {
		if workConnection(raw, nil) != nil {
			t.Fatalf("%q should not produce a connection", raw)
		}
	}
}
