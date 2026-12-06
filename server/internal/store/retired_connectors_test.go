package store

import (
	"path/filepath"
	"testing"
)

// A database from a build that had account connectors loses the connector
// tables on upgrade, while the personal MCP services made through them stay.
func TestMigrateDropsRetiredConnectorTables(t *testing.T) {
	db, err := Open(filepath.Join(t.TempDir(), "connectors.db"))
	if err != nil {
		t.Fatalf("open: %v", err)
	}
	defer db.Close()
	if err := Migrate(db); err != nil {
		t.Fatalf("migrate: %v", err)
	}
	for _, statement := range []string{
		`CREATE TABLE mcp_connectors (id TEXT PRIMARY KEY, name TEXT NOT NULL)`,
		`CREATE TABLE user_connectors (
			user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
			connector_id TEXT NOT NULL REFERENCES mcp_connectors(id) ON DELETE CASCADE,
			server_id TEXT NOT NULL REFERENCES user_mcp_servers(id) ON DELETE CASCADE,
			PRIMARY KEY (user_id, connector_id))`,
		`INSERT INTO users(id,email,password_hash,role,status) VALUES('u1','u1@example.test','h','user','active')`,
		`INSERT INTO user_mcp_servers(id,user_id,name,url,enabled) VALUES('s1','u1','Amap','https://mcp.example.test/sse',1)`,
		`INSERT INTO mcp_connectors(id,name) VALUES('amap','Amap')`,
		`INSERT INTO user_connectors(user_id,connector_id,server_id) VALUES('u1','amap','s1')`,
	} {
		if _, err := db.Exec(statement); err != nil {
			t.Fatalf("seed legacy connector state: %v\n%s", err, statement)
		}
	}

	if err := Migrate(db); err != nil {
		t.Fatalf("migrate again: %v", err)
	}
	var tables int
	if err := db.QueryRow(`SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name IN ('mcp_connectors','user_connectors')`).Scan(&tables); err != nil {
		t.Fatalf("list tables: %v", err)
	}
	if tables != 0 {
		t.Fatalf("connector tables still present: %d", tables)
	}
	var name string
	if err := db.QueryRow(`SELECT name FROM user_mcp_servers WHERE id='s1' AND user_id='u1'`).Scan(&name); err != nil || name != "Amap" {
		t.Fatalf("personal MCP service lost: %q %v", name, err)
	}
}
