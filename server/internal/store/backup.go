// Backup support: a logical, engine-agnostic dump/restore of every table.
//
// Why logical (row JSON) rather than a native dump (sqlite .dump / pg_dump):
// the store runs on either SQLite or PostgreSQL, and a native dump from one
// engine does NOT load into the other. Exporting each row as engine-neutral
// JSON lets an admin migrate a deployment in either direction (and between
// machines) entirely through the API, no DB shell required.
//
// The format is one JSONL file per table inside a zip (assembled by the API
// layer). This file owns the per-row read/write and the FK-safe table order.
package store

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"strings"
)

// BackupVersion is the archive format version embedded in the manifest. Bump
// it only on a breaking change to the on-disk shape; the importer refuses
// archives newer than the version it understands.
const BackupVersion = 3

// backupTableOrder lists every table in FK-safe INSERT order (parents before
// children). Restore inserts in this order and wipes in reverse, so foreign
// keys hold without disabling constraints on Postgres. The lone self-reference
// (messages.parent_id) is satisfied by exporting messages in creation order —
// a reply is always created after the message it answers.
var backupTableOrder = []string{
	"settings", "users", "credit_adjustment_notifications", "login_histories", "user_groups", "workspaces", "workspace_members", "registration_domains", "registration_domain_matches", "domain_users", "credit_ledger", "credit_reservations", "quota_ledger", "billing_usage", "credit_packages",
	"payment_channels", "payment_methods", "payment_orders", "payment_order_attempts", "payment_events",
	"channels", "channel_models", "mcp_servers", "skills", "prompts", "user_skills", "user_prompts", "user_mcp_servers", "oauth_providers",
	"models", "model_channel_bindings", "model_group_quotas", "model_tags", "image_styles",
	"work_channels", "work_models", "work_model_channels", "work_channel_affinity",
	"redeem_codes", "redeem_redemptions",
	"model_skills", "knowledge_bases", "knowledge_base_shares", "workspace_kb_member_permissions", "projects", "conversations", "conversation_compaction_leases", "conversation_generation_leases", "messages", "message_feedback", "message_retrievals", "user_feedback",
	"conversation_shares", "work_shares", "html_preview_shares", "files", "web_artifacts", "web_artifact_files", "documents", "recording_jobs", "chat_upload_attempts", "chunks", "vector_points", "memories",
	// AI PPT decks reference users and (via file_id, without a FK) the mirrored
	// file above, so they restore after both.
	"aippt_decks",
	"usage_stats", "usage_logs", "work_usage_logs", "tool_call_logs", "artifacts", "refresh_tokens", "oauth_identities", "passkeys",
	"workspace_invites", "workspace_policies", "workspace_announcements", "workspace_audit_logs", "admin_audit_logs",
	"site_notifications", "site_notification_states", "pending_storage_cleanup", "pending_sandbox_cleanup",
	"avatar_objects", "pending_vector_cleanup", "document_vector_writes",
	"resource_lifecycle_migrations", "daily_checkins",
	// Desktop devices and their display-only work-session mirrors.
	"user_devices", "device_work_sessions",
}

// configTableOrder is the non-user, non-conversation admin configuration slice.
// Config imports UPSERT these tables instead of wiping the DB, so existing
// users, conversations, KBs, files, sessions, usage logs, and workspaces remain
// intact. The order still follows FK dependencies: groups/channels/skills before
// models, models before model join tables, groups before redeem codes.
var configTableOrder = []string{
	"site_notifications",
	"settings",
	"user_groups",
	"credit_packages",
	"payment_channels",
	"payment_methods",
	"channels",
	"channel_models",
	"mcp_servers",
	"skills",
	"prompts",
	"oauth_providers",
	"model_tags",
	"image_styles",
	"models",
	"model_channel_bindings",
	"model_group_quotas",
	"model_skills",
	"work_channels",
	"work_models",
	"work_model_channels",
	"redeem_codes",
}

var backupTableSet = func() map[string]bool {
	m := make(map[string]bool, len(backupTableOrder))
	for _, t := range backupTableOrder {
		m[t] = true
	}
	return m
}()

// BackupTableOrder returns a copy of the FK-safe insertion order.
func BackupTableOrder() []string {
	out := make([]string, len(backupTableOrder))
	copy(out, backupTableOrder)
	return out
}

// ConfigTableOrder returns the admin-configuration tables exported by the
// config archive. These are intentionally a subset of BackupTableOrder.
func ConfigTableOrder() []string {
	out := make([]string, len(configTableOrder))
	copy(out, configTableOrder)
	return out
}

// IsPostgres reports the active SQL dialect (set once by Open). The backup flow
// uses it to label the manifest and to reset serial sequences after a restore.
func IsPostgres() bool { return usePostgres }

// RowQuerier is the read surface export needs — satisfied by *sql.DB, *sql.Tx,
// and *sql.Conn.
type RowQuerier interface {
	QueryContext(ctx context.Context, query string, args ...any) (*sql.Rows, error)
}

// RowExecer is the read+write surface restore needs — satisfied by *sql.Tx,
// *sql.Conn, and *sql.DB.
type RowExecer interface {
	ExecContext(ctx context.Context, query string, args ...any) (sql.Result, error)
	QueryContext(ctx context.Context, query string, args ...any) (*sql.Rows, error)
	QueryRowContext(ctx context.Context, query string, args ...any) *sql.Row
}

// binCell is the JSON wrapper for binary column values (BLOB on SQLite / BYTEA
// on Postgres). Text columns are emitted as plain JSON strings; only true binary
// is base64-wrapped, so the importer can tell them apart from text that merely
// scanned as []byte.
type binCell struct {
	B64 string `json:"__b64__"`
}

// dbTypeIsBinary classifies a column as binary from its driver type name.
// go-sqlite3 reports the declared type ("BLOB"); pgx reports "BYTEA".
func dbTypeIsBinary(name string) bool {
	n := strings.ToUpper(name)
	return strings.Contains(n, "BLOB") || strings.Contains(n, "BYTEA")
}

// ExportTable streams every row of one table to w as JSONL (one JSON object per
// line). Returns the row count. The table name is validated against the known
// set, so it is safe to interpolate into the query.
func ExportTable(ctx context.Context, q RowQuerier, table string, w io.Writer) (int64, error) {
	if !backupTableSet[table] {
		return 0, fmt.Errorf("backup: unknown table %q", table)
	}
	if transientBackupTable(table) {
		// A compaction lease names a live worker, not user data. Exporting it could
		// leave a restored conversation blocked for its old TTL, so include the
		// table in the schema-aware order but always export an empty stream.
		return 0, nil
	}
	where := ""
	if table == "settings" {
		where = " WHERE key NOT IN ('summary_target_percent','summary_merge_max_tokens')"
	}
	order := ""
	if table == "messages" {
		order = " ORDER BY created_at, id"
	}
	rows, err := q.QueryContext(ctx, "SELECT * FROM "+table+where+order) //nolint:gosec // table is whitelisted above
	if err != nil {
		return 0, err
	}
	defer rows.Close()

	cols, err := rows.Columns()
	if err != nil {
		return 0, err
	}
	colTypes, err := rows.ColumnTypes()
	if err != nil {
		return 0, err
	}
	isBin := make([]bool, len(cols))
	for i := range cols {
		isBin[i] = dbTypeIsBinary(colTypes[i].DatabaseTypeName())
	}

	vals := make([]any, len(cols))
	ptrs := make([]any, len(cols))
	for i := range vals {
		ptrs[i] = &vals[i]
	}
	enc := json.NewEncoder(w)
	var n int64
	for rows.Next() {
		if err := rows.Scan(ptrs...); err != nil {
			return n, err
		}
		obj := make(map[string]any, len(cols))
		for i, c := range cols {
			if skipLogicalBackupColumn(table, c) {
				continue
			}
			switch v := vals[i].(type) {
			case nil:
				obj[c] = nil
			case []byte:
				if isBin[i] {
					obj[c] = binCell{B64: base64.StdEncoding.EncodeToString(v)}
				} else {
					obj[c] = string(v) // text that scanned as bytes
				}
			default:
				obj[c] = v // int64, float64, string, bool
			}
		}
		if err := enc.Encode(obj); err != nil { // Encode appends '\n'
			return n, err
		}
		n++
	}
	return n, rows.Err()
}

// tableColumns returns the live table's column order and which columns are
// binary, by inspecting an empty result set. Used by restore so it can insert
// only columns that exist in the current schema (resilient to version skew) and
// decode binary cells correctly.
func tableColumns(ctx context.Context, q RowQuerier, table string) (order []string, isBin map[string]bool, err error) {
	rows, err := q.QueryContext(ctx, "SELECT * FROM "+table+" LIMIT 0") //nolint:gosec // whitelisted
	if err != nil {
		return nil, nil, err
	}
	defer rows.Close()
	cols, err := rows.Columns()
	if err != nil {
		return nil, nil, err
	}
	cts, err := rows.ColumnTypes()
	if err != nil {
		return nil, nil, err
	}
	isBin = make(map[string]bool, len(cols))
	for i, c := range cols {
		isBin[c] = dbTypeIsBinary(cts[i].DatabaseTypeName())
	}
	return cols, isBin, nil
}

// RestoreTable inserts rows read from r (JSONL produced by ExportTable) into the
// table. Columns absent from the live schema are dropped (forward/backward
// version tolerance); columns present in the schema but missing from a row keep
// their DB default. Returns the inserted row count.
func RestoreTable(ctx context.Context, ex RowExecer, table string, r io.Reader) (int64, error) {
	if !backupTableSet[table] {
		return 0, fmt.Errorf("backup: unknown table %q", table)
	}
	if transientBackupTable(table) {
		// Full restore already wiped this table in reverse FK order. Ignore even a
		// hand-crafted old archive so only currently-running workers own leases.
		_, _ = io.Copy(io.Discard, r)
		return 0, nil
	}
	liveCols, isBin, err := tableColumns(ctx, ex, table)
	if err != nil {
		return 0, err
	}
	liveSet := make(map[string]bool, len(liveCols))
	for _, c := range liveCols {
		liveSet[c] = true
	}

	dec := json.NewDecoder(r)
	dec.UseNumber()
	var n int64
	for {
		var raw map[string]json.RawMessage
		if err := dec.Decode(&raw); err == io.EOF {
			break
		} else if err != nil {
			return n, fmt.Errorf("decode %s row: %w", table, err)
		}
		applyLegacyPaymentOrderSnapshotDefaults(table, raw)
		applyLegacyCreditMicrosDefaults(table, raw)
		applyLegacyRefreshSessionDefaults(table, raw)
		applyLegacyConversationVisibilityDefaults(table, raw)
		cols := make([]string, 0, len(liveCols))
		args := make([]any, 0, len(liveCols))
		for _, c := range liveCols { // stable, schema-defined order
			if skipLogicalBackupColumn(table, c) {
				continue
			}
			rm, ok := raw[c]
			if !ok {
				continue
			}
			val, err := decodeBackupValue(rm, isBin[c])
			if err != nil {
				return n, fmt.Errorf("decode %s.%s: %w", table, c, err)
			}
			cols = append(cols, c)
			args = append(args, val)
		}
		if len(cols) == 0 {
			continue
		}
		q := "INSERT INTO " + table + " (" + strings.Join(cols, ", ") + ") VALUES (" + placeholders(len(cols)) + ")"
		if isAuditTable(table) {
			q += " ON CONFLICT(id) DO NOTHING"
		}
		if _, err := ex.ExecContext(ctx, q, args...); err != nil { //nolint:gosec // table+cols are schema-derived
			return n, fmt.Errorf("insert into %s: %w", table, err)
		}
		n++
	}
	return n, nil
}

func transientBackupTable(table string) bool {
	// Channel affinity only steers the next few requests to a warm prompt cache.
	return table == "chat_upload_attempts" || table == "conversation_compaction_leases" || table == "conversation_generation_leases" || table == "work_channel_affinity"
}

// applyLegacyConversationVisibilityDefaults preserves the behavior of
// workspace conversations exported before per-conversation visibility existed:
// those conversations were shared with every workspace member. Personal
// conversations ignore this flag, so applying the default to every legacy row
// also keeps version detection independent of workspace_id representation.
func applyLegacyConversationVisibilityDefaults(table string, row map[string]json.RawMessage) {
	if table != "conversations" {
		return
	}
	if _, present := row["is_public"]; !present {
		row["is_public"] = json.RawMessage("1")
	}
}

func applyLegacyPaymentOrderSnapshotDefaults(table string, row map[string]json.RawMessage) {
	if table != "payment_orders" {
		return
	}
	if _, present := row["provider_amount_minor"]; !present {
		if amount, ok := row["amount_minor"]; ok {
			row["provider_amount_minor"] = amount
		}
	}
	if _, present := row["provider_currency"]; !present {
		if currency, ok := row["currency"]; ok {
			row["provider_currency"] = currency
		}
	}
}

func applyLegacyCreditMicrosDefaults(table string, row map[string]json.RawMessage) {
	var floatColumn, microsColumn string
	switch table {
	case "users":
		floatColumn, microsColumn = "credits_permanent", "credits_permanent_micros"
	case "user_groups":
		floatColumn, microsColumn = "credit_allowance", "credit_allowance_micros"
	case "credit_ledger":
		floatColumn, microsColumn = "amount", "amount_micros"
	default:
		return
	}
	if _, present := row[microsColumn]; present {
		return
	}
	raw, present := row[floatColumn]
	if !present || strings.TrimSpace(string(raw)) == "null" {
		return
	}
	var amount float64
	if json.Unmarshal(raw, &amount) != nil {
		return
	}
	micros, err := CreditsToMicros(amount)
	if err != nil {
		return
	}
	row[microsColumn], _ = json.Marshal(micros)
}

// applyLegacyRefreshSessionDefaults gives pre-session-family exports a stable
// one-token family. Empty values are treated the same as an omitted column so a
// partially migrated archive cannot make all legacy tokens share one family.
func applyLegacyRefreshSessionDefaults(table string, row map[string]json.RawMessage) {
	if table != "refresh_tokens" {
		return
	}
	jti, ok := row["jti"]
	if !ok {
		return
	}
	session, present := row["session_id"]
	var sessionID string
	if !present || json.Unmarshal(session, &sessionID) != nil || strings.TrimSpace(sessionID) == "" {
		row["session_id"] = jti
	}
}

var tablePrimaryKeys = map[string][]string{
	"settings":                        {"key"},
	"users":                           {"id"},
	"credit_adjustment_notifications": {"id"},
	"login_histories":                 {"id"},
	"workspaces":                      {"id"},
	"workspace_audit_logs":            {"id"},
	"admin_audit_logs":                {"id"},
	"tool_call_logs":                  {"id"},
	"workspace_members":               {"workspace_id", "user_id"},
	"registration_domains":            {"domain"},
	"registration_domain_matches":     {"domain"},
	"domain_users":                    {"user_id"},
	"workspace_kb_member_permissions": {"kb_id", "user_id"},
	"user_groups":                     {"id"},
	"credit_ledger":                   {"id"},
	"daily_checkins":                  {"user_id", "day"},
	"credit_reservations":             {"id"},
	"quota_ledger":                    {"id"},
	"billing_usage":                   {"id"},
	"credit_packages":                 {"id"},
	"payment_channels":                {"id"},
	"payment_methods":                 {"id"},
	"payment_orders":                  {"id"},
	"payment_order_attempts":          {"merchant_order_id"},
	"payment_events":                  {"id"},
	"channels":                        {"id"},
	"channel_models":                  {"id"},
	"mcp_servers":                     {"id"},
	"skills":                          {"id"},
	"prompts":                         {"id"},
	"user_skills":                     {"id"},
	"user_prompts":                    {"id"},
	"user_mcp_servers":                {"id"},
	"work_channels":                   {"id"},
	"work_models":                     {"id"},
	"work_model_channels":             {"model_id", "channel_id"},
	"work_usage_logs":                 {"id"},
	"oauth_providers":                 {"id"},
	"models":                          {"id"},
	"model_channel_bindings":          {"id"},
	"model_group_quotas":              {"model_id", "group_id"},
	"model_tags":                      {"id"},
	"site_notifications":              {"id"},
	"site_notification_states":        {"user_id", "notification_id"},
	"image_styles":                    {"id"},
	"redeem_codes":                    {"id"},
	"redeem_redemptions":              {"id"},
	"model_skills":                    {"model_id", "skill_id"},
	"knowledge_bases":                 {"id"},
	"projects":                        {"id"},
	"conversations":                   {"id"},
	"messages":                        {"id"},
	"message_feedback":                {"id"},
	"message_retrievals":              {"message_id"},
	"user_feedback":                   {"id"},
	"conversation_shares":             {"id"},
	"work_shares":                     {"id"},
	"html_preview_shares":             {"id"},
	"files":                           {"id"},
	"web_artifacts":                   {"id"},
	"web_artifact_files":              {"artifact_id", "path"},
	"documents":                       {"id"},
	"recording_jobs":                  {"file_id"},
	"chat_upload_attempts":            {"user_id", "upload_id"},
	"chunks":                          {"id"},
	"vector_points":                   {"chunk_id", "dimension"},
	"memories":                        {"id"},
	"usage_logs":                      {"id"},
	"usage_stats":                     {"source_log_id"},
	"artifacts":                       {"id"},
	"refresh_tokens":                  {"jti"},
	"oauth_identities":                {"provider_id", "subject"},
	"passkeys":                        {"id"},
	"pending_storage_cleanup":         {"path"},
	"pending_sandbox_cleanup":         {"conversation_id", "session_id"},
	"avatar_objects":                  {"filename"},
	"pending_vector_cleanup":          {"document_id"},
	"document_vector_writes":          {"write_id"},
	"resource_lifecycle_migrations":   {"key"},
	"user_devices":                    {"user_id", "id"},
	"device_work_sessions":            {"user_id", "device_id", "id"},
}

// UpsertTable merges rows from a JSONL table dump by primary key. Config import
// uses this instead of RestoreTable so it can bring channels/models/settings
// across without wiping existing users, conversations, sessions, files, or logs.
func UpsertTable(ctx context.Context, ex RowExecer, table string, r io.Reader) (int64, error) {
	if !backupTableSet[table] {
		return 0, fmt.Errorf("backup: unknown table %q", table)
	}
	pk := tablePrimaryKeys[table]
	if len(pk) == 0 {
		return 0, fmt.Errorf("backup: primary key for table %q is unknown", table)
	}
	liveCols, isBin, err := tableColumns(ctx, ex, table)
	if err != nil {
		return 0, err
	}
	pkSet := make(map[string]bool, len(pk))
	for _, c := range pk {
		pkSet[c] = true
	}

	dec := json.NewDecoder(r)
	dec.UseNumber()
	var n int64
	for {
		var raw map[string]json.RawMessage
		if err := dec.Decode(&raw); err == io.EOF {
			break
		} else if err != nil {
			return n, fmt.Errorf("decode %s row: %w", table, err)
		}
		applyLegacyCreditMicrosDefaults(table, raw)
		applyLegacyRefreshSessionDefaults(table, raw)
		cols := make([]string, 0, len(liveCols))
		args := make([]any, 0, len(liveCols))
		colSet := make(map[string]bool, len(liveCols))
		for _, c := range liveCols { // stable, schema-defined order
			if skipLogicalBackupColumn(table, c) {
				continue
			}
			rm, ok := raw[c]
			if !ok {
				continue
			}
			val, err := decodeBackupValue(rm, isBin[c])
			if err != nil {
				return n, fmt.Errorf("decode %s.%s: %w", table, c, err)
			}
			cols = append(cols, c)
			args = append(args, val)
			colSet[c] = true
		}
		if len(cols) == 0 {
			continue
		}
		for _, c := range pk {
			if !colSet[c] {
				return n, fmt.Errorf("upsert %s: row missing primary key column %s", table, c)
			}
		}
		q := "INSERT INTO " + table + " (" + strings.Join(cols, ", ") + ") VALUES (" + placeholders(len(cols)) + ") " + upsertClause(pk, cols, pkSet)
		if isAuditTable(table) {
			q = "INSERT INTO " + table + " (" + strings.Join(cols, ", ") + ") VALUES (" + placeholders(len(cols)) + ") ON CONFLICT(id) DO NOTHING"
		}
		if _, err := ex.ExecContext(ctx, q, args...); err != nil { //nolint:gosec // table+cols are schema-derived
			return n, fmt.Errorf("upsert into %s: %w", table, err)
		}
		n++
	}
	return n, nil
}

func upsertClause(pk, cols []string, pkSet map[string]bool) string {
	updates := make([]string, 0, len(cols))
	for _, c := range cols {
		if pkSet[c] {
			continue
		}
		updates = append(updates, c+"=excluded."+c)
	}
	target := strings.Join(pk, ", ")
	if len(updates) == 0 {
		return "ON CONFLICT (" + target + ") DO NOTHING"
	}
	return "ON CONFLICT (" + target + ") DO UPDATE SET " + strings.Join(updates, ", ")
}

func skipLogicalBackupColumn(table, column string) bool {
	return table == "chunks" && column == "embedding"
}

// decodeBackupValue turns one JSON cell back into a driver-ready Go value.
// Numbers stay integral when they have no fraction/exponent (avoids float
// precision loss on BIGINT token sums); binary cells base64-decode to []byte.
func decodeBackupValue(rm json.RawMessage, isBinary bool) (any, error) {
	t := bytes.TrimSpace(rm)
	if len(t) == 0 || string(t) == "null" {
		return nil, nil
	}
	if isBinary {
		var b binCell
		if err := json.Unmarshal(rm, &b); err != nil {
			return nil, err
		}
		return base64.StdEncoding.DecodeString(b.B64)
	}
	switch t[0] {
	case '"':
		var s string
		if err := json.Unmarshal(rm, &s); err != nil {
			return nil, err
		}
		return s, nil
	case 't', 'f':
		var b bool
		if err := json.Unmarshal(rm, &b); err != nil {
			return nil, err
		}
		return b, nil
	default:
		num := json.Number(string(t))
		s := num.String()
		if strings.ContainsAny(s, ".eE") {
			f, err := num.Float64()
			return f, err
		}
		i, err := num.Int64()
		if err != nil {
			f, ferr := num.Float64()
			return f, ferr
		}
		return i, nil
	}
}

// WipeAll deletes every row from every table in reverse FK order, so child
// rows go before the parents they reference (keeps Postgres FK checks happy;
// SQLite restore additionally runs with foreign_keys=OFF).
func WipeAll(ctx context.Context, ex RowExecer) error {
	for i := len(backupTableOrder) - 1; i >= 0; i-- {
		t := backupTableOrder[i]
		if isAuditTable(t) {
			continue
		}
		if _, err := ex.ExecContext(ctx, "DELETE FROM "+t); err != nil { //nolint:gosec // whitelisted
			return fmt.Errorf("wipe %s: %w", t, err)
		}
	}
	return nil
}

// Restoring configuration/data must retain evidence created since the backup.
func isAuditTable(table string) bool {
	return table == "admin_audit_logs" || table == "workspace_audit_logs"
}

// ResetSerialSequences re-aligns Postgres serial sequences with the restored
// data so the next auto-id doesn't collide with an inserted one. usage_logs.id
// is the only BIGSERIAL column. No-op on SQLite (AUTOINCREMENT self-heals).
func ResetSerialSequences(ctx context.Context, ex RowExecer) error {
	if !usePostgres {
		return nil
	}
	_, err := ex.ExecContext(ctx,
		`SELECT setval(pg_get_serial_sequence('usage_logs','id'), GREATEST((SELECT COALESCE(MAX(id),0) FROM usage_logs), 1))`)
	return err
}

func placeholders(n int) string {
	if n <= 0 {
		return ""
	}
	return strings.Repeat("?, ", n-1) + "?"
}
