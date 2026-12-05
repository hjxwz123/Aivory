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
	mx.handle(http.MethodPost, "/api/work/tools/call", wrap(d, callWorkToolHandler))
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

	// Work mode sees the connected service and calls it through the registry.
	var catalog struct {
		Servers []workServerResponse `json:"servers"`
	}
	catalogRecorder := request(http.MethodGet, "/api/work/tools", "", "u1")
	if err := json.Unmarshal(catalogRecorder.Body.Bytes(), &catalog); err != nil || catalogRecorder.Code != http.StatusOK {
		t.Fatalf("catalog: %d %s", catalogRecorder.Code, catalogRecorder.Body.String())
	}
	if len(catalog.Servers) != 1 || catalog.Servers[0].ConnectorID != created.ID || catalog.Servers[0].Kind != "usermcp" ||
		len(catalog.Servers[0].Tools) != 1 || catalog.Servers[0].Tools[0].Title != "fetch-doc" {
		t.Fatalf("catalog servers: %+v", catalog.Servers)
	}
	if strings.Contains(catalogRecorder.Body.String(), "secret-1") {
		t.Fatal("catalog leaked a credential")
	}
	toolName := catalog.Servers[0].Tools[0].Name
	callRecorder := request(http.MethodPost, "/api/work/tools/call", `{"name":"`+toolName+`","arguments":{"id":"doc-7"}}`, "u1")
	if callRecorder.Code != http.StatusOK || !strings.Contains(callRecorder.Body.String(), `"output":"Quarterly plan"`) {
		t.Fatalf("call: %d %s", callRecorder.Code, callRecorder.Body.String())
	}
	bridge.mu.Lock()
	if len(bridge.calls) != 1 || bridge.calls[0] != `fetch-doc {"id":"doc-7"}` {
		t.Fatalf("bridge calls: %v", bridge.calls)
	}
	bridge.mu.Unlock()
	if recorder := request(http.MethodPost, "/api/work/tools/call", `{"name":"`+toolName+`","arguments":{}}`, "u2"); recorder.Code != http.StatusNotFound {
		t.Fatalf("another member called the tool: %d %s", recorder.Code, recorder.Body.String())
	}
	if recorder := request(http.MethodPost, "/api/work/tools/call", `{"name":"`+toolName+`","arguments":[1]}`, "u1"); recorder.Code != http.StatusBadRequest {
		t.Fatalf("non-object arguments: %d", recorder.Code)
	}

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

// Personal MCP services and skills added in chat mode's library are the same
// rows work mode reads: nothing has to be configured twice.
func TestWorkToolsShareTheMembersOwnMCPAndSkills(t *testing.T) {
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

	var catalog struct {
		Servers []workServerResponse `json:"servers"`
		Skills  []workSkillResponse  `json:"skills"`
	}
	recorder := request(http.MethodGet, "/api/work/tools", "", "u1")
	if err := json.Unmarshal(recorder.Body.Bytes(), &catalog); err != nil || recorder.Code != http.StatusOK {
		t.Fatalf("catalog: %d %s", recorder.Code, recorder.Body.String())
	}
	if len(catalog.Servers) != 1 || catalog.Servers[0].Name != "My Notes" || catalog.Servers[0].Kind != "usermcp" ||
		catalog.Servers[0].ConnectorID != "" || len(catalog.Servers[0].Tools) != 1 {
		t.Fatalf("personal MCP missing from work mode: %+v", catalog.Servers)
	}
	if strings.Contains(recorder.Body.String(), "Bearer mine") {
		t.Fatal("catalog leaked a personal MCP header")
	}
	// Desktop work mode runs the service itself: the address and the header's
	// name come along, never its value.
	if connection := catalog.Servers[0].Connection; connection == nil || connection.URL != bridge.URL+"/mcp" ||
		len(connection.Fields) != 1 || connection.Fields[0] != (workServerField{Kind: "header", Name: "Authorization"}) {
		t.Fatalf("connection = %+v", catalog.Servers[0].Connection)
	}
	if len(catalog.Skills) != 1 || catalog.Skills[0].Source != "user" || catalog.Skills[0].Name != "weekly-report" ||
		catalog.Skills[0].Instructions != "Group by project." {
		t.Fatalf("personal skill missing from work mode: %+v", catalog.Skills)
	}

	// Another member sees none of it.
	other := request(http.MethodGet, "/api/work/tools", "", "u2")
	if other.Code != http.StatusOK || strings.Contains(other.Body.String(), "My Notes") || strings.Contains(other.Body.String(), "weekly-report") {
		t.Fatalf("another member saw personal items: %s", other.Body.String())
	}
}
