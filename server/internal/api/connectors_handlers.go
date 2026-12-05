package api

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"time"
	"unicode/utf8"

	"aivory/server/internal/fileguard"
	"aivory/server/internal/llm"
	"aivory/server/internal/mcp"
	"aivory/server/internal/store"
)

// Connectors are remote MCP service templates. Aivory ships a few vendor
// endpoints (Tencent Docs, DingTalk, Feishu, WeCom…) and administrators add
// more. A member connects one with their own token or personal link, which
// creates a personal MCP service: chat mode uses it like any other user MCP
// service, and desktop work mode reaches it through /api/work/tools.

var (
	errConnectorField    = errors.New("connector_field_required")
	errConnectorURL      = errors.New("connector_url_invalid")
	errConnectorDisabled = errors.New("connector_disabled")
	errWorkToolNotFound  = errors.New("work_tool_not_found")
)

const (
	connectorFieldsMax     = 8
	connectorValueMaxBytes = 4 << 10
	workToolCallTimeout    = 3 * time.Minute
	workSkillFileMaxBytes  = 2 << 20
	workSkillFilesMaxBytes = 8 << 20
	workSkillFilesMaxCount = 200
)

// ---------------------------------------------------------------- admin

type connectorPayload struct {
	Name        *string                 `json:"name"`
	Icon        *string                 `json:"icon"`
	Color       *string                 `json:"color"`
	Description *string                 `json:"description"`
	Category    *string                 `json:"category"`
	URL         *string                 `json:"url"`
	URLPrefix   *string                 `json:"url_prefix"`
	Fields      *[]store.ConnectorField `json:"fields"`
	SetupURL    *string                 `json:"setup_url"`
	DocsURL     *string                 `json:"docs_url"`
	Enabled     *bool                   `json:"enabled"`
	SortOrder   *int                    `json:"sort_order"`
}

func (p connectorPayload) apply(connector *store.MCPConnector) {
	set := func(dst *string, src *string) {
		if src != nil {
			*dst = strings.TrimSpace(*src)
		}
	}
	set(&connector.Name, p.Name)
	set(&connector.Icon, p.Icon)
	set(&connector.Color, p.Color)
	set(&connector.Description, p.Description)
	set(&connector.Category, p.Category)
	set(&connector.URL, p.URL)
	set(&connector.URLPrefix, p.URLPrefix)
	set(&connector.SetupURL, p.SetupURL)
	set(&connector.DocsURL, p.DocsURL)
	if p.Fields != nil {
		connector.Fields = *p.Fields
	}
	if p.Enabled != nil {
		connector.Enabled = *p.Enabled
	}
	if p.SortOrder != nil {
		connector.SortOrder = *p.SortOrder
	}
}

func validHTTPSURL(raw string, allowEmpty bool) bool {
	if raw == "" {
		return allowEmpty
	}
	if len(raw) > mcpURLMaxBytes {
		return false
	}
	parsed, err := url.Parse(raw)
	return err == nil && parsed.Scheme == "https" && parsed.Host != "" && parsed.User == nil
}

func validateConnector(connector *store.MCPConnector) error {
	text := func(value string, max int) bool { return utf8.ValidString(value) && len(value) <= max }
	switch {
	case connector.Name == "" || !text(connector.Name, mcpNameMaxBytes):
		return errors.New("name required")
	case connector.Description == "" || !text(connector.Description, mcpDescriptionMaxBytes):
		return errors.New("description required")
	case !text(connector.Icon, mcpIconMaxBytes) || !text(connector.Category, 64):
		return errInvalidInput
	case connector.Color != "" && !validHexColor(connector.Color):
		return errors.New("color must be #RRGGBB")
	case !validHTTPSURL(connector.URL, true) || !validHTTPSURL(connector.URLPrefix, true):
		return errConnectorURL
	case !validHTTPSURL(connector.SetupURL, true) || !validHTTPSURL(connector.DocsURL, true):
		return errConnectorURL
	case len(connector.Fields) == 0 || len(connector.Fields) > connectorFieldsMax:
		return errors.New("one to eight fields required")
	}
	keys := map[string]bool{}
	hasURL := false
	for index := range connector.Fields {
		field := &connector.Fields[index]
		field.Key, field.Label, field.Target = strings.TrimSpace(field.Key), strings.TrimSpace(field.Label), strings.TrimSpace(field.Target)
		field.Name, field.Placeholder, field.Help = strings.TrimSpace(field.Name), strings.TrimSpace(field.Placeholder), strings.TrimSpace(field.Help)
		if field.Key == "" || len(field.Key) > 64 || keys[field.Key] || field.Label == "" || !text(field.Label, 200) ||
			!store.ConnectorTargetValid(field.Target) || !text(field.Placeholder, 300) || !text(field.Help, 1000) ||
			!text(field.Prefix, 64) || !text(field.Default, connectorValueMaxBytes) {
			return errors.New("invalid connector field")
		}
		keys[field.Key] = true
		switch field.Target {
		case "url":
			if hasURL {
				return errors.New("only one url field allowed")
			}
			hasURL = true
			field.Name, field.Prefix = "", ""
		case "header":
			if _, err := normalizeMCPHeaderName(field.Name); err != nil {
				return errors.New("invalid connector header name")
			}
		case "query":
			if field.Name == "" || len(field.Name) > 64 || strings.ContainsAny(field.Name, "&=?#/ ") {
				return errors.New("invalid connector query parameter")
			}
		}
	}
	if !hasURL && connector.URL == "" {
		return errors.New("url required when no field supplies it")
	}
	return nil
}

func validHexColor(value string) bool {
	if len(value) != 7 || value[0] != '#' {
		return false
	}
	for _, char := range value[1:] {
		if !(char >= '0' && char <= '9' || char >= 'a' && char <= 'f' || char >= 'A' && char <= 'F') {
			return false
		}
	}
	return true
}

func writeConnectorError(w http.ResponseWriter, err error) {
	switch {
	case errors.Is(err, store.ErrNotFound):
		writeError(w, http.StatusNotFound, errNotFound)
	case errors.Is(err, store.ErrBuiltinConnector):
		writeError(w, http.StatusConflict, err)
	default:
		writeError(w, http.StatusInternalServerError, err)
	}
}

func listConnectorsAdmin(d Deps, w http.ResponseWriter, r *http.Request) {
	connectors, err := store.ListMCPConnectors(r.Context(), d.DB, false)
	if err != nil {
		writeConnectorError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, connectors)
}

func createConnectorAdmin(d Deps, w http.ResponseWriter, r *http.Request) {
	var body connectorPayload
	if err := decodeJSON(r, &body); err != nil {
		writeError(w, http.StatusBadRequest, errInvalidInput)
		return
	}
	connector := store.MCPConnector{Enabled: true, Category: "custom", SortOrder: 100}
	body.apply(&connector)
	if err := validateConnector(&connector); err != nil {
		writeError(w, http.StatusBadRequest, err)
		return
	}
	created, err := store.CreateMCPConnector(r.Context(), d.DB, connector)
	if err != nil {
		writeConnectorError(w, err)
		return
	}
	writeJSON(w, http.StatusCreated, created)
}

func updateConnectorAdmin(d Deps, w http.ResponseWriter, r *http.Request) {
	var body connectorPayload
	if err := decodeJSON(r, &body); err != nil {
		writeError(w, http.StatusBadRequest, errInvalidInput)
		return
	}
	current, err := store.GetMCPConnector(r.Context(), d.DB, pathParam(r, "id"))
	if err != nil {
		writeConnectorError(w, err)
		return
	}
	body.apply(current)
	if err := validateConnector(current); err != nil {
		writeError(w, http.StatusBadRequest, err)
		return
	}
	updated, err := store.UpdateMCPConnector(r.Context(), d.DB, *current)
	if err != nil {
		writeConnectorError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, updated)
}

func deleteConnectorAdmin(d Deps, w http.ResponseWriter, r *http.Request) {
	if err := store.DeleteMCPConnector(r.Context(), d.DB, pathParam(r, "id")); err != nil {
		writeConnectorError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

// ---------------------------------------------------------------- members

type connectorConnection struct {
	ServerID     string `json:"server_id"`
	Enabled      bool   `json:"enabled"`
	ToolCount    int    `json:"tool_count"`
	LastError    string `json:"last_error,omitempty"`
	LastSyncedAt int64  `json:"last_synced_at"`
}

type memberConnector struct {
	ID          string                 `json:"id"`
	Name        string                 `json:"name"`
	Icon        string                 `json:"icon"`
	Color       string                 `json:"color"`
	Description string                 `json:"description"`
	Category    string                 `json:"category"`
	Fields      []store.ConnectorField `json:"fields"`
	SetupURL    string                 `json:"setup_url"`
	DocsURL     string                 `json:"docs_url"`
	Builtin     bool                   `json:"builtin"`
	Connection  *connectorConnection   `json:"connection"`
}

func discoveredToolCount(raw json.RawMessage) int {
	var tools []json.RawMessage
	if json.Unmarshal(raw, &tools) != nil {
		return 0
	}
	return len(tools)
}

// memberConnectorJSON hides secret defaults and the endpoint itself: members
// only need to know what to paste, not where the credential goes.
func memberConnectorJSON(connector store.MCPConnector, server *store.UserMCPServer) memberConnector {
	fields := make([]store.ConnectorField, 0, len(connector.Fields))
	for _, field := range connector.Fields {
		item := field
		item.Name, item.Prefix = "", ""
		if item.Secret {
			item.Default = ""
		}
		fields = append(fields, item)
	}
	result := memberConnector{
		ID: connector.ID, Name: connector.Name, Icon: connector.Icon, Color: connector.Color,
		Description: connector.Description, Category: connector.Category, Fields: fields,
		SetupURL: connector.SetupURL, DocsURL: connector.DocsURL, Builtin: connector.Builtin,
	}
	if server != nil {
		result.Connection = &connectorConnection{
			ServerID: server.ID, Enabled: server.Enabled, ToolCount: discoveredToolCount(server.DiscoveredTools),
			LastError: server.LastError, LastSyncedAt: server.LastSyncedAt,
		}
	}
	return result
}

func memberConnectorServers(d Deps, ctx context.Context, userID string) (map[string]*store.UserMCPServer, error) {
	links, err := store.UserConnectorLinks(ctx, d.DB, userID)
	if err != nil {
		return nil, err
	}
	servers, err := store.ListUserMCPServersScoped(ctx, d.DB, userID, "")
	if err != nil {
		return nil, err
	}
	byID := make(map[string]*store.UserMCPServer, len(servers))
	for index := range servers {
		byID[servers[index].ID] = &servers[index]
	}
	result := map[string]*store.UserMCPServer{}
	for connectorID, serverID := range links {
		if server := byID[serverID]; server != nil {
			result[connectorID] = server
		}
	}
	return result, nil
}

func listMyConnectorsHandler(d Deps, w http.ResponseWriter, r *http.Request) {
	if !requireLibraryGroupCapability(d, w, r, libraryCapabilityMCP) {
		return
	}
	connectors, err := store.ListMCPConnectors(r.Context(), d.DB, true)
	if err != nil {
		writeConnectorError(w, err)
		return
	}
	servers, err := memberConnectorServers(d, r.Context(), authUser(r).ID)
	if err != nil {
		writeConnectorError(w, err)
		return
	}
	result := make([]memberConnector, 0, len(connectors))
	for _, connector := range connectors {
		result = append(result, memberConnectorJSON(connector, servers[connector.ID]))
	}
	writeJSON(w, http.StatusOK, result)
}

// connectorEndpoint applies the member's values to the template: the service
// URL (fixed, personal, or with a query credential) and its request headers.
func connectorEndpoint(connector store.MCPConnector, values map[string]string) (string, map[string]string, error) {
	endpoint := connector.URL
	headers := map[string]string{}
	query := url.Values{}
	for _, field := range connector.Fields {
		value := strings.TrimSpace(values[field.Key])
		if value == "" {
			value = strings.TrimSpace(field.Default)
		}
		if value == "" {
			if field.Optional {
				continue
			}
			return "", nil, fmt.Errorf("%w: %s", errConnectorField, field.Key)
		}
		if len(value) > connectorValueMaxBytes || strings.ContainsAny(value, "\r\n\x00") || !utf8.ValidString(value) {
			return "", nil, fmt.Errorf("%w: %s", errConnectorField, field.Key)
		}
		switch field.Target {
		case "url":
			endpoint = value
		case "header":
			headers[field.Name] = field.Prefix + value
		case "query":
			query.Set(field.Name, value)
		}
	}
	if !validHTTPSURL(endpoint, false) {
		return "", nil, errConnectorURL
	}
	if connector.URLPrefix != "" && !strings.HasPrefix(endpoint, connector.URLPrefix) {
		return "", nil, errConnectorURL
	}
	// A key in the URL (a personal link, or a query field) moves into the
	// write-only query credential so the stored URL itself carries no secret.
	parsed, _ := url.Parse(endpoint)
	if parsed.Fragment != "" {
		return "", nil, errConnectorURL
	}
	merged := parsed.Query()
	for key, list := range query {
		merged[key] = list
	}
	parsed.RawQuery, parsed.ForceQuery = "", false
	if len(merged) > 0 {
		headers[mcp.QueryHeader] = merged.Encode()
	}
	return parsed.String(), headers, nil
}

func connectMyConnectorHandler(d Deps, w http.ResponseWriter, r *http.Request) {
	if !authorizeLibraryWorkspaceCapability(d, w, r, "", libraryCapabilityMCP, true) {
		return
	}
	var body struct {
		Values map[string]string `json:"values"`
	}
	if err := decodeJSON(r, &body); err != nil || len(body.Values) > connectorFieldsMax {
		writeError(w, http.StatusBadRequest, errInvalidInput)
		return
	}
	user := authUser(r)
	connector, err := store.GetMCPConnector(r.Context(), d.DB, pathParam(r, "id"))
	if err != nil {
		writeConnectorError(w, err)
		return
	}
	if !connector.Enabled {
		writeError(w, http.StatusConflict, errConnectorDisabled)
		return
	}
	endpoint, rawHeaders, err := connectorEndpoint(*connector, body.Values)
	if err != nil {
		writeError(w, http.StatusBadRequest, err)
		return
	}
	headers, err := normalizeMCPHeaders(rawHeaders, nil)
	if err != nil {
		writeError(w, http.StatusBadRequest, err)
		return
	}
	icon := connector.Icon
	if icon == "" {
		icon = "Blocks"
	}
	server := store.UserMCPServer{
		UserID: user.ID, Icon: icon, Description: connector.Description, URL: endpoint, Headers: headers, Enabled: true,
	}
	if err := validateUserMCPServerMetadata(store.UserMCPServer{Name: connector.Name, Icon: icon, Description: connector.Description, URL: endpoint}); err != nil {
		writeError(w, http.StatusBadRequest, err)
		return
	}
	// Reconnecting replaces the earlier service, so a fresh credential never
	// sits beside a stale one.
	previous, err := memberConnectorServers(d, r.Context(), user.ID)
	if err != nil {
		writeConnectorError(w, err)
		return
	}
	if old := previous[connector.ID]; old != nil {
		if err := store.DeleteUserMCPServer(r.Context(), d.DB, old.ID, user.ID, ""); err != nil && !errors.Is(err, store.ErrNotFound) {
			writeUserMCPServerError(w, err)
			return
		}
		if d.Tools != nil {
			d.Tools.InvalidateMCPServer(old.ID)
		}
	}
	var created *store.UserMCPServer
	for attempt := 1; attempt <= 5; attempt++ {
		server.Name = connector.Name
		if attempt > 1 {
			server.Name = fmt.Sprintf("%s (%d)", connector.Name, attempt)
		}
		created, err = store.CreateUserMCPServer(r.Context(), d.DB, server)
		if !errors.Is(err, store.ErrUserMCPNameExists) {
			break
		}
	}
	if err != nil {
		writeUserMCPServerError(w, err)
		return
	}
	if err := store.LinkUserConnector(r.Context(), d.DB, user.ID, connector.ID, created.ID); err != nil {
		_ = store.DeleteUserMCPServer(r.Context(), d.DB, created.ID, user.ID, "")
		writeConnectorError(w, err)
		return
	}
	final := created
	permissions, permissionErr := requestPermissions(d, r)
	if permissionErr == nil && toolPolicyAllowsID(permissions, userMCPToolIDPrefix+created.ID) {
		if synced, _ := runUserMCPDiscovery(d, r.Context(), *created, user.ID, true); synced != nil {
			final = synced
		}
	}
	writeJSON(w, http.StatusOK, memberConnectorJSON(*connector, final))
}

func disconnectMyConnectorHandler(d Deps, w http.ResponseWriter, r *http.Request) {
	user := authUser(r)
	connectorID := pathParam(r, "id")
	servers, err := memberConnectorServers(d, r.Context(), user.ID)
	if err != nil {
		writeConnectorError(w, err)
		return
	}
	if server := servers[connectorID]; server != nil {
		if err := store.DeleteUserMCPServer(r.Context(), d.DB, server.ID, user.ID, ""); err != nil && !errors.Is(err, store.ErrNotFound) {
			writeUserMCPServerError(w, err)
			return
		}
		if d.Tools != nil {
			d.Tools.InvalidateMCPServer(server.ID)
		}
	}
	if err := store.UnlinkUserConnector(r.Context(), d.DB, user.ID, connectorID); err != nil {
		writeConnectorError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

// ---------------------------------------------------------------- work mode

type workToolResponse struct {
	Name        string          `json:"name"`
	Title       string          `json:"title"`
	Description string          `json:"description"`
	InputSchema json.RawMessage `json:"input_schema"`
}

type workServerResponse struct {
	ID          string             `json:"id"`
	Kind        string             `json:"kind"`
	Name        string             `json:"name"`
	Icon        string             `json:"icon"`
	Description string             `json:"description"`
	ConnectorID string             `json:"connector_id,omitempty"`
	Tools       []workToolResponse `json:"tools"`
	// How the desktop reaches the service itself, without credentials.
	Connection *workServerConnection `json:"connection,omitempty"`
}

type workSkillResponse struct {
	ID           string `json:"id"`
	Source       string `json:"source"`
	Name         string `json:"name"`
	Description  string `json:"description"`
	Icon         string `json:"icon"`
	Instructions string `json:"instructions"`
	Files        int    `json:"files"`
	Version      int64  `json:"version"`
}

func workToolCatalogID(definition llm.MCPToolDef) string {
	if definition.UserOwned {
		return userMCPToolIDPrefix + definition.ServerID
	}
	return "mcp:" + definition.ServerID
}

// workMCPTools lists the MCP functions this member may call in the personal
// space: the same administrator and personal services chat mode offers,
// filtered by the member's group tool policy.
func workMCPTools(d Deps, r *http.Request) ([]llm.MCPToolDef, error) {
	if d.Tools == nil {
		return nil, nil
	}
	permissions, err := requestPermissions(d, r)
	if err != nil {
		return nil, errPermissionDenied
	}
	definitions := d.Tools.ListMCP("", authUser(r).ID, "")
	allowed := make([]llm.MCPToolDef, 0, len(definitions))
	for _, definition := range definitions {
		if toolPolicyAllowsID(permissions, workToolCatalogID(definition)) {
			allowed = append(allowed, definition)
		}
	}
	return allowed, nil
}

func workSkillAssets(ctx context.Context, d Deps, skillID string) []store.SkillAsset {
	assets, _ := store.ListSkillAssets(ctx, d.DB, skillID)
	return assets
}

// workSkills lists the administrator skills the member's group allows plus the
// member's own skills. A personal copy of an administrator skill replaces it.
func workSkills(d Deps, r *http.Request) ([]workSkillResponse, map[string]string, error) {
	permissions, err := requestPermissions(d, r)
	if err != nil || !permissions.AllowSkills {
		return []workSkillResponse{}, map[string]string{}, nil
	}
	ctx := r.Context()
	userSkills, err := store.ListUserSkills(ctx, d.DB, authUser(r).ID)
	if err != nil {
		return nil, nil, err
	}
	adminSkills, err := store.ListSkills(ctx, d.DB, true)
	if err != nil {
		return nil, nil, err
	}
	copied := map[string]bool{}
	assetSource := map[string]string{}
	result := []workSkillResponse{}
	for _, skill := range userSkills {
		files := 0
		if skill.SourceSkillID != "" {
			copied[skill.SourceSkillID] = true
			if assets := workSkillAssets(ctx, d, skill.SourceSkillID); len(assets) > 0 {
				files = len(assets)
				assetSource[skill.ID] = skill.SourceSkillID
			}
		}
		result = append(result, workSkillResponse{
			ID: skill.ID, Source: "user", Name: skill.Name, Description: skill.Description, Icon: skill.Icon,
			Instructions: skill.Instructions, Files: files, Version: skill.UpdatedAt,
		})
	}
	for _, skill := range adminSkills {
		if copied[skill.ID] || !store.ResourcePolicyAllows(permissions.Skills, skill.ID) {
			continue
		}
		files := len(workSkillAssets(ctx, d, skill.ID))
		if files > 0 {
			assetSource[skill.ID] = skill.ID
		}
		result = append(result, workSkillResponse{
			ID: skill.ID, Source: "admin", Name: skill.Name, Description: skill.Description, Icon: skill.Icon,
			Instructions: skill.Instructions, Files: files, Version: skill.UpdatedAt,
		})
	}
	return result, assetSource, nil
}

func listWorkToolsHandler(d Deps, w http.ResponseWriter, r *http.Request) {
	definitions, err := workMCPTools(d, r)
	if err != nil {
		writeError(w, http.StatusForbidden, err)
		return
	}
	links, _ := store.UserConnectorLinks(r.Context(), d.DB, authUser(r).ID)
	connectorByServer := map[string]string{}
	for connectorID, serverID := range links {
		connectorByServer[serverID] = connectorID
	}
	servers := []workServerResponse{}
	index := map[string]int{}
	for _, definition := range definitions {
		position, ok := index[definition.ServerID]
		if !ok {
			kind := "mcp"
			if definition.UserOwned {
				kind = "usermcp"
			}
			servers = append(servers, workServerResponse{
				ID: definition.ServerID, Kind: kind, Name: definition.DisplayName, Icon: definition.Icon,
				Description: definition.DisplayDescription, ConnectorID: connectorByServer[definition.ServerID],
				Tools: []workToolResponse{},
			})
			position = len(servers) - 1
			index[definition.ServerID] = position
		}
		title, _ := d.Tools.MCPRemoteName(definition.Name)
		if title == "" {
			title = definition.Name
		}
		servers[position].Tools = append(servers[position].Tools, workToolResponse{
			Name: definition.Name, Title: title, Description: definition.Description, InputSchema: definition.InputSchema,
		})
	}
	workServerConnections(r.Context(), d, authUser(r).ID, servers)
	skills, _, err := workSkills(d, r)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"servers": servers, "skills": skills, "features": workFeatures(r.Context(), d, authUser(r).ID)})
}

// callWorkToolHandler runs one MCP function for the desktop agent. The tool
// must be in the member's current catalog; Registry.Run then re-checks the
// service row, its owner and the group policy before any network request.
func callWorkToolHandler(d Deps, w http.ResponseWriter, r *http.Request) {
	var body struct {
		Name      string          `json:"name"`
		Arguments json.RawMessage `json:"arguments"`
	}
	if err := decodeJSON(r, &body); err != nil || strings.TrimSpace(body.Name) == "" {
		writeError(w, http.StatusBadRequest, errInvalidInput)
		return
	}
	arguments := body.Arguments
	if len(arguments) == 0 || string(arguments) == "null" {
		arguments = json.RawMessage(`{}`)
	}
	var object map[string]json.RawMessage
	if json.Unmarshal(arguments, &object) != nil {
		writeError(w, http.StatusBadRequest, errInvalidInput)
		return
	}
	definitions, err := workMCPTools(d, r)
	if err != nil {
		writeError(w, http.StatusForbidden, err)
		return
	}
	found := false
	for _, definition := range definitions {
		if definition.Name == body.Name {
			found = true
			break
		}
	}
	if !found {
		writeError(w, http.StatusNotFound, errWorkToolNotFound)
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), workToolCallTimeout)
	defer cancel()
	tc := &llm.ToolContext{UserID: authUser(r).ID, DB: d.DB, BuiltinTools: map[string]bool{body.Name: true}}
	output, _, err := d.Tools.Run(ctx, body.Name, arguments, tc)
	if err != nil {
		// A failed remote call is a normal tool result for the agent, not an HTTP
		// failure: report it so the model can react.
		message, _ := truncateRunes(err.Error(), 4000)
		writeJSON(w, http.StatusOK, map[string]any{"ok": false, "error": message})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "output": output})
}

type workSkillFile struct {
	Path string `json:"path"`
	Data string `json:"data"`
}

// workSkillFilesHandler returns a skill's packaged files so the desktop can
// stage them beside SKILL.md. Images and oversized files are left out.
func workSkillFilesHandler(d Deps, w http.ResponseWriter, r *http.Request) {
	_, assetSource, err := workSkills(d, r)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err)
		return
	}
	sourceID, ok := assetSource[pathParam(r, "id")]
	if !ok {
		writeJSON(w, http.StatusOK, map[string]any{"files": []workSkillFile{}, "truncated": false})
		return
	}
	base := filepath.Join(d.Config.UploadDir, skillAssetsSubdir)
	files := []workSkillFile{}
	total := 0
	truncated := false
	for _, asset := range workSkillAssets(r.Context(), d, sourceID) {
		if len(files) >= workSkillFilesMaxCount {
			truncated = true
			break
		}
		rel, ok := fileguard.SanitizeRelPath(asset.Filename)
		if !ok || strings.HasPrefix(strings.ToLower(asset.MimeType), "image/") {
			continue
		}
		safe, err := fileguard.ResolveExisting(asset.StoragePath, base)
		if err != nil {
			continue
		}
		info, err := os.Stat(safe)
		if err != nil || info.Size() > workSkillFileMaxBytes || total+int(info.Size()) > workSkillFilesMaxBytes {
			truncated = true
			continue
		}
		data, err := os.ReadFile(safe)
		if err != nil {
			continue
		}
		total += len(data)
		files = append(files, workSkillFile{Path: filepath.ToSlash(rel), Data: base64.StdEncoding.EncodeToString(data)})
	}
	writeJSON(w, http.StatusOK, map[string]any{"files": files, "truncated": truncated})
}
