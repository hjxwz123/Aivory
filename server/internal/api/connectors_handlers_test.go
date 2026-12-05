package api

import (
	"encoding/json"
	"io"
	"log"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"sync"
	"testing"

	"aivory/server/internal/config"
	"aivory/server/internal/llm"
	"aivory/server/internal/mcp"
	"aivory/server/internal/store"
	toolregistry "aivory/server/internal/tools"
)

type connectorBridge struct {
	*httptest.Server
	mu      sync.Mutex
	queries []string
	auth    []string
	calls   []string
}

func startConnectorBridge(t *testing.T) *connectorBridge {
	t.Helper()
	bridge := &connectorBridge{}
	bridge.Server = httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var request struct {
			ID     json.RawMessage `json:"id"`
			Method string          `json:"method"`
			Params struct {
				Name      string          `json:"name"`
				Arguments json.RawMessage `json:"arguments"`
			} `json:"params"`
		}
		if err := json.NewDecoder(r.Body).Decode(&request); err != nil {
			http.Error(w, "invalid request", http.StatusBadRequest)
			return
		}
		bridge.mu.Lock()
		bridge.queries = append(bridge.queries, r.URL.RawQuery)
		bridge.auth = append(bridge.auth, r.Header.Get("Authorization")+"|"+r.Header.Get(mcp.QueryHeader))
		bridge.mu.Unlock()
		switch request.Method {
		case "server/discover":
			writeMCPAdminRPCResult(t, w, request.ID, map[string]any{
				"protocolVersion": "2026-07-28",
				"serverInfo":      map[string]any{"name": "connector-bridge"},
				"capabilities":    map[string]any{"tools": map[string]any{}},
			})
		case "tools/list":
			writeMCPAdminRPCResult(t, w, request.ID, map[string]any{"tools": []any{map[string]any{
				"name": "fetch-doc", "description": "Fetch a document",
				"inputSchema": map[string]any{"type": "object", "properties": map[string]any{"id": map[string]any{"type": "string"}}},
			}}})
		case "tools/call":
			bridge.mu.Lock()
			bridge.calls = append(bridge.calls, request.Params.Name+" "+string(request.Params.Arguments))
			bridge.mu.Unlock()
			writeMCPAdminRPCResult(t, w, request.ID, map[string]any{"content": []any{map[string]any{"type": "text", "text": "Quarterly plan"}}})
		default:
			http.Error(w, "unexpected method", http.StatusBadRequest)
		}
	}))
	t.Cleanup(bridge.Close)
	return bridge
}

func TestConnectorsSeedAdminManageAndMemberConnect(t *testing.T) {
	db := openMigrated(t, filepath.Join(t.TempDir(), "connectors.db"))
	t.Cleanup(func() { _ = db.Close() })
	mustExec(t, db, `INSERT INTO users(id,email,password_hash,role,status) VALUES
		('u1','u1@example.test','h','user','active'),('u2','u2@example.test','h','user','active')`)
	bridge := startConnectorBridge(t)
	registry := toolregistry.NewRegistry(db, config.Config{}, log.New(io.Discard, "", 0))
	registry.SetUserMCPHTTPClient(bridge.Client())
	d := Deps{DB: db, Tools: registry, UserMCPHTTPClient: bridge.Client()}
	mx := newMux()
	mx.handle(http.MethodGet, "/api/admin/connectors", wrap(d, listConnectorsAdmin))
	mx.handle(http.MethodPost, "/api/admin/connectors", wrap(d, createConnectorAdmin))
	mx.handle(http.MethodPatch, "/api/admin/connectors/:id", wrap(d, updateConnectorAdmin))
	mx.handle(http.MethodDelete, "/api/admin/connectors/:id", wrap(d, deleteConnectorAdmin))
	mx.handle(http.MethodGet, "/api/me/connectors", wrap(d, listMyConnectorsHandler))
	mx.handle(http.MethodPost, "/api/me/connectors/:id/connect", wrap(d, connectMyConnectorHandler))
	mx.handle(http.MethodDelete, "/api/me/connectors/:id", wrap(d, disconnectMyConnectorHandler))
	mx.handle(http.MethodGet, "/api/work/tools", wrap(d, listWorkToolsHandler))
	request := func(method, path, body, userID string) *httptest.ResponseRecorder {
		recorder := httptest.NewRecorder()
		mx.ServeHTTP(recorder, libraryRequest(t, method, path, body, userID))
		return recorder
	}

	// Built-ins are seeded once and survive a second migration unchanged.
	if err := store.Migrate(db); err != nil {
		t.Fatal(err)
	}
	seeded := decodeMCPAdminResponse[[]store.MCPConnector](t, request(http.MethodGet, "/api/admin/connectors", "", "admin"), http.StatusOK)
	names := []string{}
	for _, connector := range seeded {
		names = append(names, connector.Name)
	}
	if got := strings.Join(names, ","); got != "腾讯文档,钉钉,飞书,企业微信,高德地图,GitHub" {
		t.Fatalf("seeded connectors = %s", got)
	}
	if recorder := request(http.MethodDelete, "/api/admin/connectors/builtin-feishu", "", "admin"); recorder.Code != http.StatusConflict {
		t.Fatalf("deleting a built-in: %d %s", recorder.Code, recorder.Body.String())
	}
	disabled := decodeMCPAdminResponse[store.MCPConnector](t, request(http.MethodPatch, "/api/admin/connectors/builtin-github", `{"enabled":false}`, "admin"), http.StatusOK)
	if disabled.Enabled || !disabled.Builtin {
		t.Fatalf("disable built-in: %+v", disabled)
	}

	for _, body := range []string{
		`{"name":"Docs","description":"d","url":"http://plain.example.test/mcp","fields":[{"key":"t","label":"T","target":"header","name":"Authorization","secret":true}]}`,
		`{"name":"Docs","description":"d","url":"https://x.example.test/mcp","fields":[]}`,
		`{"name":"Docs","description":"d","fields":[{"key":"t","label":"T","target":"header","name":"Authorization"}]}`,
		`{"name":"Docs","description":"d","url":"https://x.example.test/mcp","fields":[{"key":"t","label":"T","target":"header","name":"Bad Header"}]}`,
		`{"name":"Docs","description":"d","url":"https://x.example.test/mcp","color":"blue","fields":[{"key":"t","label":"T","target":"query","name":"key"}]}`,
	} {
		if recorder := request(http.MethodPost, "/api/admin/connectors", body, "admin"); recorder.Code != http.StatusBadRequest {
			t.Fatalf("body=%s status=%d %s", body, recorder.Code, recorder.Body.String())
		}
	}
	created := decodeMCPAdminResponse[store.MCPConnector](t, request(http.MethodPost, "/api/admin/connectors", `{
		"name":"Team Docs","description":"Company documents","icon":"FileText","color":"#112233","url":"`+bridge.URL+`/mcp",
		"fields":[
			{"key":"token","label":"Token","target":"header","name":"Authorization","prefix":"Bearer ","secret":true},
			{"key":"key","label":"Key","target":"query","name":"key","secret":true,"default":"admin-default"}
		]}`, "admin"), http.StatusCreated)
	if created.Builtin || !created.Enabled || len(created.Fields) != 2 {
		t.Fatalf("created connector: %+v", created)
	}

	listed := decodeMCPAdminResponse[[]memberConnector](t, request(http.MethodGet, "/api/me/connectors", "", "u1"), http.StatusOK)
	var member *memberConnector
	for index := range listed {
		if listed[index].ID == "builtin-github" {
			t.Fatal("a disabled connector is listed to members")
		}
		if listed[index].ID == created.ID {
			member = &listed[index]
		}
	}
	if member == nil || member.Connection != nil || member.Fields[0].Name != "" || member.Fields[0].Prefix != "" || member.Fields[1].Default != "" {
		t.Fatalf("member view leaks configuration: %+v", member)
	}

	if recorder := request(http.MethodPost, "/api/me/connectors/"+created.ID+"/connect", `{"values":{}}`, "u1"); recorder.Code != http.StatusBadRequest {
		t.Fatalf("missing token: %d %s", recorder.Code, recorder.Body.String())
	}
	connected := decodeMCPAdminResponse[memberConnector](t, request(http.MethodPost, "/api/me/connectors/"+created.ID+"/connect", `{"values":{"token":"secret-1","key":"k 1"}}`, "u1"), http.StatusOK)
	if connected.Connection == nil || connected.Connection.ToolCount != 1 || connected.Connection.LastError != "" {
		t.Fatalf("connect: %+v", connected.Connection)
	}
	server, err := store.GetUserMCPServerScoped(t.Context(), db, connected.Connection.ServerID, "u1", "")
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(server.URL, "?") || server.Headers["Authorization"] != "Bearer secret-1" || server.Headers[mcp.QueryHeader] != "key=k+1" {
		t.Fatalf("stored endpoint: url=%s headers=%v", server.URL, server.Headers)
	}
	bridge.mu.Lock()
	if bridge.queries[0] != "key=k+1" || bridge.auth[0] != "Bearer secret-1|" {
		t.Fatalf("bridge saw query=%q auth=%q", bridge.queries[0], bridge.auth[0])
	}
	bridge.mu.Unlock()

	// Work mode receives none of it: connectors stay in chat mode.
	catalogRecorder := request(http.MethodGet, "/api/work/tools", "", "u1")
	if catalogRecorder.Code != http.StatusOK || strings.Contains(catalogRecorder.Body.String(), created.ID) ||
		strings.Contains(catalogRecorder.Body.String(), "servers") || strings.Contains(catalogRecorder.Body.String(), "secret-1") {
		t.Fatalf("work catalog: %d %s", catalogRecorder.Code, catalogRecorder.Body.String())
	}
	// Chat still executes the connector through the server's tool registry.
	tools := registry.ListMCP("", "u1", "")
	if len(tools) != 1 {
		t.Fatalf("chat MCP tools: %+v", tools)
	}
	name := tools[0].Name
	tc := &llm.ToolContext{UserID: "u1", DB: db, BuiltinTools: map[string]bool{name: true}}
	output, _, err := registry.Run(t.Context(), name, []byte(`{"id":"doc-7"}`), tc)
	if err != nil || output != "Quarterly plan" {
		t.Fatalf("chat tool output=%q err=%v", output, err)
	}
	bridge.mu.Lock()
	if len(bridge.calls) != 1 || bridge.calls[0] != `fetch-doc {"id":"doc-7"}` {
		t.Fatalf("bridge calls: %v", bridge.calls)
	}
	bridge.mu.Unlock()

	// Reconnecting replaces the service; disconnecting removes it.
	again := decodeMCPAdminResponse[memberConnector](t, request(http.MethodPost, "/api/me/connectors/"+created.ID+"/connect", `{"values":{"token":"secret-2"}}`, "u1"), http.StatusOK)
	if again.Connection == nil || again.Connection.ServerID == connected.Connection.ServerID {
		t.Fatalf("reconnect: %+v", again.Connection)
	}
	if _, err := store.GetUserMCPServerScoped(t.Context(), db, connected.Connection.ServerID, "u1", ""); err == nil {
		t.Fatal("the replaced service still exists")
	}
	if recorder := request(http.MethodDelete, "/api/me/connectors/"+created.ID, "", "u1"); recorder.Code != http.StatusOK {
		t.Fatalf("disconnect: %d", recorder.Code)
	}
	servers, _ := store.ListUserMCPServersScoped(t.Context(), db, "u1", "")
	if len(servers) != 0 {
		t.Fatalf("services after disconnect: %d", len(servers))
	}
	if recorder := request(http.MethodDelete, "/api/admin/connectors/"+created.ID, "", "admin"); recorder.Code != http.StatusOK {
		t.Fatalf("delete custom connector: %d", recorder.Code)
	}
}

func TestConnectorEndpointMovesURLKeysIntoTheQueryCredential(t *testing.T) {
	connector := store.MCPConnector{URLPrefix: "https://mcp-gw.example.test/", Fields: []store.ConnectorField{{Key: "url", Target: "url"}}}
	endpoint, headers, err := connectorEndpoint(connector, map[string]string{"url": "https://mcp-gw.example.test/server/abc?key=s3cret"})
	if err != nil || endpoint != "https://mcp-gw.example.test/server/abc" || headers[mcp.QueryHeader] != "key=s3cret" {
		t.Fatalf("endpoint=%s headers=%v err=%v", endpoint, headers, err)
	}
	for _, value := range []string{"https://evil.example.test/server/abc", "http://mcp-gw.example.test/x", "https://mcp-gw.example.test/x#frag"} {
		if _, _, err := connectorEndpoint(connector, map[string]string{"url": value}); err == nil {
			t.Fatalf("accepted %s", value)
		}
	}
}

// Personal MCP services and skills added in chat mode's library stay in chat
// mode: desktop work mode installs its own and is sent only feature switches.
func TestWorkToolsSendOnlyFeaturesNotTheMembersMCPOrSkills(t *testing.T) {
	db := openMigrated(t, filepath.Join(t.TempDir(), "work-tools.db"))
	t.Cleanup(func() { _ = db.Close() })
	mustExec(t, db, `INSERT INTO users(id,email,password_hash,role,status) VALUES
		('u1','u1@example.test','h','user','active'),('u2','u2@example.test','h','user','active')`)
	bridge := startConnectorBridge(t)
	registry := toolregistry.NewRegistry(db, config.Config{}, log.New(io.Discard, "", 0))
	registry.SetUserMCPHTTPClient(bridge.Client())
	d := Deps{DB: db, Tools: registry, UserMCPHTTPClient: bridge.Client()}
	mx := newMux()
	mx.handle(http.MethodPost, "/api/me/mcps", wrap(d, createMyMCPServerHandler))
	mx.handle(http.MethodPost, "/api/me/skills", wrap(d, createMySkillHandler))
	mx.handle(http.MethodGet, "/api/work/tools", wrap(d, listWorkToolsHandler))
	request := func(method, path, body, userID string) *httptest.ResponseRecorder {
		recorder := httptest.NewRecorder()
		mx.ServeHTTP(recorder, libraryRequest(t, method, path, body, userID))
		return recorder
	}

	if recorder := request(http.MethodPost, "/api/me/mcps", `{"name":"My Notes","icon":"NotebookPen","description":"Personal notes","url":"`+bridge.URL+`/mcp","headers":{"Authorization":"Bearer mine"}}`, "u1"); recorder.Code != http.StatusCreated {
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
	for _, private := range []string{"My Notes", "weekly-report", "Group by project.", "Bearer mine", bridge.URL} {
		if strings.Contains(recorder.Body.String(), private) {
			t.Fatalf("work catalog leaked %q: %s", private, recorder.Body.String())
		}
	}
	// Chat mode still offers the personal MCP service.
	if tools := registry.ListMCP("", "u1", ""); len(tools) != 1 {
		t.Fatalf("chat MCP tools: %+v", tools)
	}
}
