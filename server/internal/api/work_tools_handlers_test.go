package api

import (
	"encoding/json"
	"io"
	"log"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"

	"aivory/server/internal/config"
	toolregistry "aivory/server/internal/tools"
)

// startDiscoverableMCP serves just enough MCP for a personal service to be
// created and discovered.
func startDiscoverableMCP(t *testing.T) *httptest.Server {
	t.Helper()
	server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var request struct {
			ID     json.RawMessage `json:"id"`
			Method string          `json:"method"`
		}
		if err := json.NewDecoder(r.Body).Decode(&request); err != nil {
			http.Error(w, "invalid request", http.StatusBadRequest)
			return
		}
		switch request.Method {
		case "server/discover":
			writeMCPAdminRPCResult(t, w, request.ID, map[string]any{
				"protocolVersion": "2026-07-28",
				"serverInfo":      map[string]any{"name": "personal-notes"},
				"capabilities":    map[string]any{"tools": map[string]any{}},
			})
		case "tools/list":
			writeMCPAdminRPCResult(t, w, request.ID, map[string]any{"tools": []any{map[string]any{
				"name": "fetch-doc", "description": "Fetch a document",
				"inputSchema": map[string]any{"type": "object", "properties": map[string]any{"id": map[string]any{"type": "string"}}},
			}}})
		default:
			http.Error(w, "unexpected method", http.StatusBadRequest)
		}
	}))
	t.Cleanup(server.Close)
	return server
}

// Personal MCP services and skills added in chat mode's library stay in chat
// mode: desktop work mode installs its own and is sent only feature switches.
func TestWorkToolsSendOnlyFeaturesNotTheMembersMCPOrSkills(t *testing.T) {
	db := openMigrated(t, filepath.Join(t.TempDir(), "work-tools.db"))
	t.Cleanup(func() { _ = db.Close() })
	mustExec(t, db, `INSERT INTO users(id,email,password_hash,role,status) VALUES
		('u1','u1@example.test','h','user','active'),('u2','u2@example.test','h','user','active')`)
	mcpServer := startDiscoverableMCP(t)
	registry := toolregistry.NewRegistry(db, config.Config{}, log.New(io.Discard, "", 0))
	registry.SetUserMCPHTTPClient(mcpServer.Client())
	d := Deps{DB: db, Tools: registry, UserMCPHTTPClient: mcpServer.Client()}
	mx := newMux()
	mx.handle(http.MethodPost, "/api/me/mcps", wrap(d, createMyMCPServerHandler))
	mx.handle(http.MethodPost, "/api/me/skills", wrap(d, createMySkillHandler))
	mx.handle(http.MethodGet, "/api/work/tools", wrap(d, listWorkToolsHandler))
	request := func(method, path, body, userID string) *httptest.ResponseRecorder {
		recorder := httptest.NewRecorder()
		mx.ServeHTTP(recorder, libraryRequest(t, method, path, body, userID))
		return recorder
	}

	if recorder := request(http.MethodPost, "/api/me/mcps", `{"name":"My Notes","icon":"NotebookPen","description":"Personal notes","url":"`+mcpServer.URL+`/mcp","headers":{"Authorization":"Bearer mine"}}`, "u1"); recorder.Code != http.StatusCreated {
		t.Fatalf("create personal MCP: %d %s", recorder.Code, recorder.Body.String())
	}
	if recorder := request(http.MethodPost, "/api/me/skills", `{"name":"weekly-report","description":"Summarise the week","instructions":"Group by project."}`, "u1"); recorder.Code != http.StatusCreated {
		t.Fatalf("create personal skill: %d %s", recorder.Code, recorder.Body.String())
	}

	recorder := request(http.MethodGet, "/api/work/tools", "", "u1")
	var catalog map[string]json.RawMessage
	if err := json.Unmarshal(recorder.Body.Bytes(), &catalog); err != nil || recorder.Code != http.StatusOK {
		t.Fatalf("catalog: %d %s", recorder.Code, recorder.Body.String())
	}
	if _, ok := catalog["features"]; !ok || len(catalog) != 1 {
		t.Fatalf("work catalog carries more than features: %s", recorder.Body.String())
	}
	for _, private := range []string{"My Notes", "weekly-report", "Group by project.", "Bearer mine", mcpServer.URL} {
		if strings.Contains(recorder.Body.String(), private) {
			t.Fatalf("work catalog leaked %q: %s", private, recorder.Body.String())
		}
	}
	// Chat mode still offers the personal MCP service.
	if tools := registry.ListMCP("", "u1", ""); len(tools) != 1 {
		t.Fatalf("chat MCP tools: %+v", tools)
	}
}
