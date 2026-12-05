package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"
)

// ErrBuiltinConnector rejects deleting a connector that ships with Aivory.
// Administrators disable built-ins instead, so seeding never brings one back.
var ErrBuiltinConnector = errors.New("builtin_connector")

// ConnectorField is one value a member supplies to connect. Target "url" makes
// the value the service URL itself (personal links such as DingTalk's), "header"
// sends it as the named header after Prefix, and "query" appends it to URL as the
// named parameter.
type ConnectorField struct {
	Key         string `json:"key"`
	Label       string `json:"label"`
	Target      string `json:"target"`
	Name        string `json:"name,omitempty"`
	Prefix      string `json:"prefix,omitempty"`
	Placeholder string `json:"placeholder,omitempty"`
	Help        string `json:"help,omitempty"`
	Default     string `json:"default,omitempty"`
	Secret      bool   `json:"secret"`
	Optional    bool   `json:"optional,omitempty"`
}

// MCPConnector is a remote MCP service template. Members connect it with their
// own credentials, which creates a personal MCP service used in chat mode.
// Desktop work mode does not read connectors.
type MCPConnector struct {
	ID          string           `json:"id"`
	Name        string           `json:"name"`
	Icon        string           `json:"icon"`
	Color       string           `json:"color"`
	Description string           `json:"description"`
	Category    string           `json:"category"`
	URL         string           `json:"url"`
	URLPrefix   string           `json:"url_prefix"`
	Fields      []ConnectorField `json:"fields"`
	SetupURL    string           `json:"setup_url"`
	DocsURL     string           `json:"docs_url"`
	Builtin     bool             `json:"builtin"`
	Enabled     bool             `json:"enabled"`
	SortOrder   int              `json:"sort_order"`
	CreatedAt   int64            `json:"created_at"`
	UpdatedAt   int64            `json:"updated_at"`
}

const connectorColumns = `id, name, icon, color, description, category, url, url_prefix, fields, setup_url, docs_url, builtin, enabled, sort_order, created_at, updated_at`

type rowScanner interface{ Scan(dest ...any) error }

func scanMCPConnector(row rowScanner) (*MCPConnector, error) {
	var connector MCPConnector
	var fields string
	var builtin, enabled int
	if err := row.Scan(&connector.ID, &connector.Name, &connector.Icon, &connector.Color, &connector.Description,
		&connector.Category, &connector.URL, &connector.URLPrefix, &fields, &connector.SetupURL, &connector.DocsURL,
		&builtin, &enabled, &connector.SortOrder, &connector.CreatedAt, &connector.UpdatedAt); err != nil {
		return nil, err
	}
	connector.Builtin, connector.Enabled = builtin != 0, enabled != 0
	if err := json.Unmarshal([]byte(fields), &connector.Fields); err != nil || connector.Fields == nil {
		connector.Fields = []ConnectorField{}
	}
	return &connector, nil
}

func ListMCPConnectors(ctx context.Context, db *sql.DB, onlyEnabled bool) ([]MCPConnector, error) {
	query := `SELECT ` + connectorColumns + ` FROM mcp_connectors`
	if onlyEnabled {
		query += ` WHERE enabled=1`
	}
	rows, err := db.QueryContext(ctx, query+` ORDER BY sort_order, created_at, id`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []MCPConnector{}
	for rows.Next() {
		connector, err := scanMCPConnector(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, *connector)
	}
	return out, rows.Err()
}

func GetMCPConnector(ctx context.Context, db *sql.DB, id string) (*MCPConnector, error) {
	connector, err := scanMCPConnector(db.QueryRowContext(ctx, `SELECT `+connectorColumns+` FROM mcp_connectors WHERE id=?`, id))
	if errors.Is(err, sql.ErrNoRows) {
		return nil, ErrNotFound
	}
	return connector, err
}

func encodeConnectorFields(fields []ConnectorField) (string, error) {
	if fields == nil {
		fields = []ConnectorField{}
	}
	raw, err := json.Marshal(fields)
	if err != nil {
		return "", fmt.Errorf("encode connector fields: %w", err)
	}
	return string(raw), nil
}

func CreateMCPConnector(ctx context.Context, db *sql.DB, connector MCPConnector) (*MCPConnector, error) {
	if connector.ID == "" {
		connector.ID = genID("conn")
	}
	fields, err := encodeConnectorFields(connector.Fields)
	if err != nil {
		return nil, err
	}
	now := time.Now().Unix()
	if connector.CreatedAt <= 0 {
		connector.CreatedAt = now
	}
	connector.UpdatedAt = now
	if _, err := db.ExecContext(ctx, `INSERT INTO mcp_connectors(`+connectorColumns+`) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		connector.ID, connector.Name, connector.Icon, connector.Color, connector.Description, connector.Category, connector.URL,
		connector.URLPrefix, fields, connector.SetupURL, connector.DocsURL, boolInt(connector.Builtin), boolInt(connector.Enabled),
		connector.SortOrder, connector.CreatedAt, connector.UpdatedAt); err != nil {
		return nil, err
	}
	return GetMCPConnector(ctx, db, connector.ID)
}

// UpdateMCPConnector saves every editable column; the builtin flag is fixed.
func UpdateMCPConnector(ctx context.Context, db *sql.DB, connector MCPConnector) (*MCPConnector, error) {
	fields, err := encodeConnectorFields(connector.Fields)
	if err != nil {
		return nil, err
	}
	result, err := db.ExecContext(ctx, `UPDATE mcp_connectors SET name=?, icon=?, color=?, description=?, category=?, url=?,
		url_prefix=?, fields=?, setup_url=?, docs_url=?, enabled=?, sort_order=?, updated_at=? WHERE id=?`,
		connector.Name, connector.Icon, connector.Color, connector.Description, connector.Category, connector.URL,
		connector.URLPrefix, fields, connector.SetupURL, connector.DocsURL, boolInt(connector.Enabled), connector.SortOrder,
		time.Now().Unix(), connector.ID)
	if err != nil {
		return nil, err
	}
	if affected, _ := result.RowsAffected(); affected == 0 {
		return nil, ErrNotFound
	}
	return GetMCPConnector(ctx, db, connector.ID)
}

// DeleteMCPConnector removes an administrator-added connector. Members keep the
// personal MCP services they connected through it; only the link goes.
func DeleteMCPConnector(ctx context.Context, db *sql.DB, id string) error {
	current, err := GetMCPConnector(ctx, db, id)
	if err != nil {
		return err
	}
	if current.Builtin {
		return ErrBuiltinConnector
	}
	if _, err := db.ExecContext(ctx, `DELETE FROM user_connectors WHERE connector_id=?`, id); err != nil {
		return err
	}
	_, err = db.ExecContext(ctx, `DELETE FROM mcp_connectors WHERE id=?`, id)
	return err
}

// UserConnectorLinks maps the member's connected connector IDs to the personal
// MCP service each one created.
func UserConnectorLinks(ctx context.Context, db *sql.DB, userID string) (map[string]string, error) {
	rows, err := db.QueryContext(ctx, `SELECT connector_id, server_id FROM user_connectors WHERE user_id=?`, userID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	links := map[string]string{}
	for rows.Next() {
		var connectorID, serverID string
		if err := rows.Scan(&connectorID, &serverID); err != nil {
			return nil, err
		}
		links[connectorID] = serverID
	}
	return links, rows.Err()
}

func LinkUserConnector(ctx context.Context, db *sql.DB, userID, connectorID, serverID string) error {
	_, err := db.ExecContext(ctx, `INSERT INTO user_connectors(user_id, connector_id, server_id, created_at) VALUES(?, ?, ?, ?)
		ON CONFLICT(user_id, connector_id) DO UPDATE SET server_id=excluded.server_id, created_at=excluded.created_at`,
		userID, connectorID, serverID, time.Now().Unix())
	return err
}

func UnlinkUserConnector(ctx context.Context, db *sql.DB, userID, connectorID string) error {
	_, err := db.ExecContext(ctx, `DELETE FROM user_connectors WHERE user_id=? AND connector_id=?`, userID, connectorID)
	return err
}

// BuiltinMCPConnectors are the connectors Aivory ships. Each one is a remote
// MCP endpoint published by the vendor; the member brings their own token or
// personal link. Seeded once by ID, so administrator edits persist.
func BuiltinMCPConnectors() []MCPConnector {
	return []MCPConnector{
		{
			ID: "builtin-tencent-docs", Icon: "FileText", Name: "腾讯文档", Color: "#1E6FFF", Category: "docs", SortOrder: 10,
			Description: "读取、创建和编辑腾讯文档中的在线文档与表格。",
			URL:         "https://docs.qq.com/openapi/mcp",
			SetupURL:    "https://docs.qq.com/open/auth/mcp.html",
			DocsURL:     "https://docs.qq.com/open/auth/mcp.html",
			Fields: []ConnectorField{{
				Key: "token", Label: "MCP 授权码", Target: "header", Name: "Authorization", Secret: true,
				Placeholder: "粘贴腾讯文档 MCP 授权码", Help: "登录腾讯文档后在 MCP 授权页生成。",
			}},
		},
		{
			ID: "builtin-dingtalk", Icon: "MessageSquare", Name: "钉钉", Color: "#1677FF", Category: "office", SortOrder: 20,
			Description: "连接钉钉 MCP 广场中的服务，例如待办、日程、通讯录和钉钉文档。",
			URLPrefix:   "https://mcp-gw.dingtalk.com/",
			SetupURL:    "https://mcp.dingtalk.com/",
			Fields: []ConnectorField{{
				Key: "url", Label: "服务地址（StreamableHTTP）", Target: "url", Secret: true,
				Placeholder: "https://mcp-gw.dingtalk.com/…", Help: "在钉钉 MCP 广场打开服务详情，复制 StreamableHTTP 地址。地址含个人密钥，请勿分享。",
			}},
		},
		{
			ID: "builtin-feishu", Icon: "Feather", Name: "飞书", Color: "#3370FF", Category: "office", SortOrder: 30,
			Description: "以你的身份搜索、读取和创建飞书云文档，并查询联系人。",
			URL:         "https://mcp.feishu.cn/mcp",
			SetupURL:    "https://open.feishu.cn/app",
			DocsURL:     "https://open.feishu.cn/document/mcp_open_tools/developers-call-remote-mcp-server?lang=zh-CN",
			Fields: []ConnectorField{
				{
					Key: "uat", Label: "用户访问凭证（user_access_token）", Target: "header", Name: "X-Lark-MCP-UAT", Secret: true,
					Placeholder: "u-…", Help: "在飞书开放平台创建自建应用、开通云文档权限后获取。",
				},
				{
					Key: "tools", Label: "允许的工具", Target: "header", Name: "X-Lark-MCP-Allowed-Tools",
					Default: "search-doc,fetch-doc,list-docs,create-doc,update-doc,get-comments,add-comments,search-user,get-user,fetch-file",
					Help:    "逗号分隔。飞书只向 AI 暴露这里列出的工具。",
				},
			},
		},
		{
			ID: "builtin-wecom", Icon: "MessagesSquare", Name: "企业微信", Color: "#0082EF", Category: "office", SortOrder: 40,
			Description: "通过 API 模式智能机器人使用企业微信文档、智能表格、日程和待办。",
			SetupURL:    "https://developer.work.weixin.qq.com/document/path/101468",
			DocsURL:     "https://developer.work.weixin.qq.com/document/path/101806",
			Fields: []ConnectorField{{
				Key: "url", Label: "MCP 服务地址", Target: "url", Secret: true,
				Placeholder: "https://…", Help: "在企业微信中授权智能机器人后，复制它提供的 MCP 地址。",
			}},
		},
		{
			ID: "builtin-amap", Icon: "MapPin", Name: "高德地图", Color: "#00A6FB", Category: "life", SortOrder: 50,
			Description: "地点搜索、地理编码、路线规划、天气与周边查询。",
			URL:         "https://mcp.amap.com/mcp",
			SetupURL:    "https://lbs.amap.com/api/mcp-server/create-project-and-key",
			DocsURL:     "https://lbs.amap.com/api/mcp-server/gettingstarted",
			Fields: []ConnectorField{{
				Key: "key", Label: "Web 服务 Key", Target: "query", Name: "key", Secret: true,
				Placeholder: "高德开放平台应用 Key",
			}},
		},
		{
			ID: "builtin-github", Icon: "Github", Name: "GitHub", Color: "#24292F", Category: "dev", SortOrder: 60,
			Description: "浏览仓库、Issue 和 Pull Request，搜索代码。",
			URL:         "https://api.githubcopilot.com/mcp/",
			SetupURL:    "https://github.com/settings/personal-access-tokens",
			DocsURL:     "https://github.com/github/github-mcp-server",
			Fields: []ConnectorField{{
				Key: "token", Label: "个人访问令牌", Target: "header", Name: "Authorization", Prefix: "Bearer ", Secret: true,
				Placeholder: "github_pat_…",
			}},
		},
	}
}

// SeedBuiltinMCPConnectors inserts any built-in connector whose ID is missing.
func SeedBuiltinMCPConnectors(ctx context.Context, db *sql.DB) error {
	for _, connector := range BuiltinMCPConnectors() {
		fields, err := encodeConnectorFields(connector.Fields)
		if err != nil {
			return err
		}
		now := time.Now().Unix()
		if _, err := db.ExecContext(ctx, `INSERT INTO mcp_connectors(`+connectorColumns+`) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 1, ?, ?, ?)
			ON CONFLICT(id) DO NOTHING`,
			connector.ID, connector.Name, connector.Icon, connector.Color, connector.Description, connector.Category, connector.URL,
			connector.URLPrefix, fields, connector.SetupURL, connector.DocsURL, connector.SortOrder, now, now); err != nil {
			return fmt.Errorf("seed connector %s: %w", connector.ID, err)
		}
	}
	return nil
}

// ConnectorTargetValid reports whether a field target is one the connect flow
// knows how to apply.
func ConnectorTargetValid(target string) bool {
	switch strings.TrimSpace(target) {
	case "url", "header", "query":
		return true
	}
	return false
}
