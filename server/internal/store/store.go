// Package store wraps the SQLite database, schema migration, and seed.
//
// Designed so the storage layer can be swapped for Postgres without touching
// business code — every query is plain SQL string and every model is a flat
// struct with JSON-tagged exports.
package store

import (
	"context"
	"database/sql"
	_ "embed"
	"fmt"
	"strings"
	"time"

	"aivory/server/internal/config"
	"aivory/server/internal/store/pgcompat"

	_ "github.com/mattn/go-sqlite3"
)

//go:embed schema.sql
var schemaSQL string

//go:embed schema_pg.sql
var schemaPGSQL string

// usePostgres records which dialect Open selected, so Migrate applies the
// matching schema. Set once at startup; the server opens a single database.
var usePostgres bool

var retiredSettingKeys = map[string]struct{}{
	"summary_target_percent":   {},
	"summary_merge_max_tokens": {},
}

// IsRetiredSettingKey lets backup import/export discard settings that no
// current runtime understands. Migrate also removes them from live databases.
func IsRetiredSettingKey(key string) bool {
	_, retired := retiredSettingKeys[strings.TrimSpace(key)]
	return retired
}

// Postgres connection-pool tunables.
var (
	setMaxOpenConns    = 20
	setMaxIdleConns    = 10
	setConnMaxIdleTime = 5 * time.Minute
	setConnMaxLifetime = time.Hour
)

// isPostgresDSN reports whether the data source addresses PostgreSQL. Accepts
// the libpq URL forms plus bare key=value strings.
func isPostgresDSN(dsn string) bool {
	l := strings.ToLower(strings.TrimSpace(dsn))
	return strings.HasPrefix(l, "postgres://") ||
		strings.HasPrefix(l, "postgresql://") ||
		strings.Contains(l, "host=") && strings.Contains(l, "dbname=")
}

// Open opens the relational database. A postgres:// (or libpq key=value) data
// source selects PostgreSQL via the pgcompat driver (which accepts `?`
// placeholders); anything else opens SQLite for local development.
func Open(dataSource string) (*sql.DB, error) {
	if isPostgresDSN(dataSource) {
		usePostgres = true
		db, err := pgcompat.Open(dataSource)
		if err != nil {
			return nil, fmt.Errorf("pgcompat.Open: %w", err)
		}
		// A real connection pool — Postgres handles concurrency, unlike the
		// single-writer SQLite file.
		db.SetMaxOpenConns(setMaxOpenConns)
		db.SetMaxIdleConns(setMaxIdleConns)
		db.SetConnMaxIdleTime(setConnMaxIdleTime)
		db.SetConnMaxLifetime(setConnMaxLifetime)
		if err := db.Ping(); err != nil {
			_ = db.Close()
			return nil, fmt.Errorf("db.Ping: %w", err)
		}
		return db, nil
	}

	usePostgres = false
	db, err := sql.Open("sqlite3", dataSource)
	if err != nil {
		return nil, fmt.Errorf("sql.Open: %w", err)
	}
	db.SetMaxOpenConns(1) // SQLite serialises writes; keep contention low.
	if err := db.Ping(); err != nil {
		_ = db.Close()
		return nil, fmt.Errorf("db.Ping: %w", err)
	}
	if _, err := db.Exec("PRAGMA foreign_keys = ON"); err != nil {
		return nil, fmt.Errorf("enable FK: %w", err)
	}
	return db, nil
}

// Migrate applies the embedded schema for the active dialect. Idempotent.
func Migrate(db *sql.DB) error {
	paymentChannelEnvironmentExisted, err := columnExists(db, "payment_channels", "environment")
	if err != nil {
		return fmt.Errorf("inspect payment-channel environment: %w", err)
	}
	groupMonthlyPriceExisted, err := columnExists(db, "user_groups", "monthly_price_amount_minor")
	if err != nil {
		return fmt.Errorf("inspect user-group monthly settlement price: %w", err)
	}
	legacyGroupPriceAmountMinor, err := columnExists(db, "user_groups", "price_amount_minor")
	if err != nil {
		return fmt.Errorf("inspect legacy user-group settlement price: %w", err)
	}
	legacyGroupPriceUSD, err := columnExists(db, "user_groups", "price_usd")
	if err != nil {
		return fmt.Errorf("inspect legacy user-group USD price: %w", err)
	}
	legacyGroupPriceCNY, err := columnExists(db, "user_groups", "price_cny")
	if err != nil {
		return fmt.Errorf("inspect legacy user-group CNY price: %w", err)
	}
	// Granular workspace permissions were added after the original workspace
	// RBAC columns. Remember which columns existed before applying the embedded
	// schema so legacy values can be backfilled exactly once on an upgrade.
	workspaceMemberCreatePromptsExisted, err := columnExists(db, "workspace_members", "can_create_prompts")
	if err != nil {
		return fmt.Errorf("inspect workspace member prompt-create permission: %w", err)
	}
	workspaceMemberCreateSkillsExisted, err := columnExists(db, "workspace_members", "can_create_skills")
	if err != nil {
		return fmt.Errorf("inspect workspace member skill-create permission: %w", err)
	}
	workspaceMemberCreateMCPExisted, err := columnExists(db, "workspace_members", "can_create_mcp")
	if err != nil {
		return fmt.Errorf("inspect workspace member MCP-create permission: %w", err)
	}
	workspacePolicyToolCallingExisted, err := columnExists(db, "workspace_policies", "allow_tool_calling")
	if err != nil {
		return fmt.Errorf("inspect workspace tool-calling policy: %w", err)
	}
	workspacePolicyDrawingExisted, err := columnExists(db, "workspace_policies", "allow_drawing")
	if err != nil {
		return fmt.Errorf("inspect workspace drawing policy: %w", err)
	}
	schema := schemaSQL
	addImageRef := `ALTER TABLE chunks ADD COLUMN image_ref TEXT`
	addOfficialTools := `ALTER TABLE models ADD COLUMN official_tools TEXT NOT NULL DEFAULT '[]'`
	addBuiltinTools := `ALTER TABLE models ADD COLUMN builtin_tools TEXT DEFAULT NULL`
	addMCPServerIDs := `ALTER TABLE models ADD COLUMN mcp_server_ids TEXT DEFAULT NULL`
	addModelDeniedGroups := `ALTER TABLE models ADD COLUMN denied_group_ids TEXT NOT NULL DEFAULT '[]'`
	addMCPDisabledTools := `ALTER TABLE mcp_servers ADD COLUMN disabled_tools TEXT NOT NULL DEFAULT '[]'`
	addGroupID := `ALTER TABLE users ADD COLUMN group_id TEXT NOT NULL DEFAULT 'ug_free'`
	addTotpSecret := `ALTER TABLE users ADD COLUMN totp_secret TEXT NOT NULL DEFAULT ''`
	addTotpEnabled := `ALTER TABLE users ADD COLUMN totp_enabled INTEGER NOT NULL DEFAULT 0`
	addFeedback := `ALTER TABLE messages ADD COLUMN feedback TEXT NOT NULL DEFAULT ''`
	addGenMs := `ALTER TABLE messages ADD COLUMN gen_ms INTEGER NOT NULL DEFAULT 0`
	// Active-sessions context on refresh tokens (§ account → active sessions).
	addSessID := `ALTER TABLE refresh_tokens ADD COLUMN session_id TEXT NOT NULL DEFAULT ''`
	addSessUA := `ALTER TABLE refresh_tokens ADD COLUMN user_agent TEXT NOT NULL DEFAULT ''`
	addSessIP := `ALTER TABLE refresh_tokens ADD COLUMN ip TEXT NOT NULL DEFAULT ''`
	addSessLoc := `ALTER TABLE refresh_tokens ADD COLUMN location TEXT NOT NULL DEFAULT ''`
	addSessSeen := `ALTER TABLE refresh_tokens ADD COLUMN last_seen INTEGER NOT NULL DEFAULT 0`
	// Per-model content moderation (§ moderation).
	addModEnabled := `ALTER TABLE models ADD COLUMN moderation_enabled INTEGER NOT NULL DEFAULT 0`
	addModMode := `ALTER TABLE models ADD COLUMN moderation_mode TEXT NOT NULL DEFAULT 'keyword'`
	// Per-model Deep Research exposure (§2.3-B).
	addResearchEnabled := `ALTER TABLE models ADD COLUMN research_enabled INTEGER NOT NULL DEFAULT 1`
	// Redeem-code-driven group membership window (§ redeem codes).
	addGroupExpires := `ALTER TABLE users ADD COLUMN group_expires_at INTEGER NOT NULL DEFAULT 0`
	addPrevGroup := `ALTER TABLE users ADD COLUMN previous_group_id TEXT NOT NULL DEFAULT ''`
	// Forced set-password for OAuth accounts (§ third-party login has no password).
	addPasswordSet := `ALTER TABLE users ADD COLUMN password_set INTEGER NOT NULL DEFAULT 1`
	// Last password change (§ account security row). 0 = never changed since signup.
	addPasswordChangedAt := `ALTER TABLE users ADD COLUMN password_changed_at INTEGER NOT NULL DEFAULT 0`
	// Online status / last-seen (§ admin → users).
	addLastSeen := `ALTER TABLE users ADD COLUMN last_seen_at INTEGER NOT NULL DEFAULT 0`
	// Inline-thread linkage (§ text-selection sub-conversations).
	addInlineSource := `ALTER TABLE conversations ADD COLUMN inline_source_conv TEXT NOT NULL DEFAULT ''`
	addInlineParent := `ALTER TABLE conversations ADD COLUMN inline_parent_id TEXT NOT NULL DEFAULT ''`
	addInlineQuote := `ALTER TABLE conversations ADD COLUMN inline_quote TEXT NOT NULL DEFAULT ''`
	// Model tags (§ model tags) — JSON id array on models.
	addModelTags := `ALTER TABLE models ADD COLUMN tags TEXT NOT NULL DEFAULT '[]'`
	// Admin-only per-model request defaults. This must remain a JSON object so
	// providers can deep-merge it beneath user-visible param controls.
	addModelExtraParams := `ALTER TABLE models ADD COLUMN extra_params TEXT NOT NULL DEFAULT '{}'`
	addChannelHeaders := `ALTER TABLE channels ADD COLUMN headers TEXT NOT NULL DEFAULT '{}'`
	addChannelAutoDisableErrors := `ALTER TABLE channels ADD COLUMN auto_disable_errors INTEGER NOT NULL DEFAULT 0`
	addChannelAutoDisableTimeouts := `ALTER TABLE channels ADD COLUMN auto_disable_timeouts INTEGER NOT NULL DEFAULT 0`
	addChannelAutoDisableMinutes := `ALTER TABLE channels ADD COLUMN auto_disable_minutes INTEGER NOT NULL DEFAULT 0`
	addChannelConsecutiveErrors := `ALTER TABLE channels ADD COLUMN consecutive_errors INTEGER NOT NULL DEFAULT 0`
	addChannelConsecutiveTimeouts := `ALTER TABLE channels ADD COLUMN consecutive_timeouts INTEGER NOT NULL DEFAULT 0`
	addChannelAutoDisabledUntil := `ALTER TABLE channels ADD COLUMN auto_disabled_until INTEGER NOT NULL DEFAULT 0`
	// Per-group resource caps (§ user groups) — max projects / KBs a member may
	// create. 0 = unlimited.
	addGroupMaxProjects := `ALTER TABLE user_groups ADD COLUMN max_projects INTEGER NOT NULL DEFAULT 0`
	addGroupMaxKBs := `ALTER TABLE user_groups ADD COLUMN max_kbs INTEGER NOT NULL DEFAULT 0`
	// Credit system (§ credits): per-group timed allowance + refresh cycle;
	// per-user non-expiring balance; per-row charge. The USD↔credit rate is a
	// global setting rather than a group column.
	addGroupCreditAllowance := `ALTER TABLE user_groups ADD COLUMN credit_allowance REAL NOT NULL DEFAULT 0`
	addGroupCreditAllowanceMicros := `ALTER TABLE user_groups ADD COLUMN credit_allowance_micros INTEGER NOT NULL DEFAULT 0`
	addGroupCreditPeriod := `ALTER TABLE user_groups ADD COLUMN credit_period_seconds INTEGER NOT NULL DEFAULT 0`
	addGroupMonthlyPriceAmountMinor := `ALTER TABLE user_groups ADD COLUMN monthly_price_amount_minor INTEGER NOT NULL DEFAULT 0`
	addGroupYearlyPriceAmountMinor := `ALTER TABLE user_groups ADD COLUMN yearly_price_amount_minor INTEGER NOT NULL DEFAULT 0`
	addUserPermCredits := `ALTER TABLE users ADD COLUMN credits_permanent REAL NOT NULL DEFAULT 0`
	addUserPermCreditsMicros := `ALTER TABLE users ADD COLUMN credits_permanent_micros INTEGER NOT NULL DEFAULT 0`
	addUserCreditCycleAnchor := `ALTER TABLE users ADD COLUMN credit_cycle_anchor INTEGER NOT NULL DEFAULT 0`
	addUserQuotaCycleAnchor := `ALTER TABLE users ADD COLUMN quota_cycle_anchor INTEGER NOT NULL DEFAULT 0`
	addCreditLedgerAmountMicros := `ALTER TABLE credit_ledger ADD COLUMN amount_micros INTEGER NOT NULL DEFAULT 0`
	addUserSortOrder := `ALTER TABLE users ADD COLUMN sort_order INTEGER NOT NULL DEFAULT 0`
	addUsageCredits := `ALTER TABLE usage_logs ADD COLUMN credits REAL NOT NULL DEFAULT 0`
	addMsgCredits := `ALTER TABLE messages ADD COLUMN credits REAL NOT NULL DEFAULT 0`
	// Model label snapshot — preserves the human-readable model name on each
	// message so it remains visible even after the model is deleted from the catalog.
	addMsgModelLabel := `ALTER TABLE messages ADD COLUMN model_label TEXT NOT NULL DEFAULT ''`
	addMsgSearchText := `ALTER TABLE messages ADD COLUMN search_text TEXT NOT NULL DEFAULT ''`
	// §4.20 per-model image generation timeout (seconds; 0 = default).
	addImageTimeout := `ALTER TABLE models ADD COLUMN image_timeout_sec INTEGER NOT NULL DEFAULT 0`
	// Per-model TTFT and channel quarantine policy.
	addModelFallbackTTFT := `ALTER TABLE models ADD COLUMN fallback_ttft_sec INTEGER NOT NULL DEFAULT 0`
	addModelAutoDisableErrors := `ALTER TABLE models ADD COLUMN auto_disable_errors INTEGER NOT NULL DEFAULT 0`
	addModelAutoDisableTimeouts := `ALTER TABLE models ADD COLUMN auto_disable_timeouts INTEGER NOT NULL DEFAULT 0`
	addModelAutoDisableMinutes := `ALTER TABLE models ADD COLUMN auto_disable_minutes INTEGER NOT NULL DEFAULT 0`
	// Optional model-specific automatic-compaction trigger. 0 uses the global
	// threshold; the global cap is applied when a positive override is used.
	addModelCompactionTokenThreshold := `ALTER TABLE models ADD COLUMN compaction_token_threshold INTEGER NOT NULL DEFAULT 0`
	// Actual prompt footprint of the final successful upstream request. 0 means
	// the provider did not return usage for the turn.
	addMsgContextTokens := `ALTER TABLE messages ADD COLUMN context_tokens INTEGER NOT NULL DEFAULT 0`
	// Tool origin for artifacts. Gallery queries use this to distinguish actual
	// image-generation output from images produced by python_execute.
	addArtifactSource := `ALTER TABLE artifacts ADD COLUMN source TEXT NOT NULL DEFAULT ''`
	// §verify: per-message auditor (Verify mode) result JSON ('' = never audited).
	addMsgVerify := `ALTER TABLE messages ADD COLUMN verify TEXT NOT NULL DEFAULT ''`
	// Workspaces (§workspaces): '' = personal. Conversations/projects/KBs inside
	// a workspace are shared across members; messages record their AUTHOR so
	// shared conversations attribute each user turn; usage rows carry the
	// workspace for the usage pages; per-group cap on owned workspaces.
	addConvWorkspace := `ALTER TABLE conversations ADD COLUMN workspace_id TEXT NOT NULL DEFAULT ''`
	// Existing workspace conversations were shared before visibility controls
	// existed, so the additive migration keeps them public. Fresh schemas declare
	// DEFAULT 0, and every application create writes the value explicitly.
	addConvIsPublic := `ALTER TABLE conversations ADD COLUMN is_public INTEGER NOT NULL DEFAULT 1`
	addProjWorkspace := `ALTER TABLE projects ADD COLUMN workspace_id TEXT NOT NULL DEFAULT ''`
	addKBWorkspace := `ALTER TABLE knowledge_bases ADD COLUMN workspace_id TEXT NOT NULL DEFAULT ''`
	addMsgAuthor := `ALTER TABLE messages ADD COLUMN author_id TEXT NOT NULL DEFAULT ''`
	addUsageWorkspace := `ALTER TABLE usage_logs ADD COLUMN workspace_id TEXT NOT NULL DEFAULT ''`
	addGroupMaxWorkspaces := `ALTER TABLE user_groups ADD COLUMN max_workspaces INTEGER NOT NULL DEFAULT 0`
	addGroupMaxStorage := `ALTER TABLE user_groups ADD COLUMN max_storage_mb INTEGER NOT NULL DEFAULT 0`
	// Whether the tier is listed on the public subscription page (§ user groups).
	addGroupIsPublic := `ALTER TABLE user_groups ADD COLUMN is_public INTEGER NOT NULL DEFAULT 1`
	// Whether a public tier can currently be purchased. Existing tiers retain
	// their previous behavior because the migration defaults to enabled.
	addGroupIsPurchasable := `ALTER TABLE user_groups ADD COLUMN is_purchasable INTEGER NOT NULL DEFAULT 1`
	// Group capability switches and administrator-catalog allowlists. Legacy
	// empty objects normalize to the permissive policy in user_groups.go.
	addGroupPermissions := `ALTER TABLE user_groups ADD COLUMN permissions TEXT NOT NULL DEFAULT '{}'`
	// §fallback channel: per-model backup channel retried on primary request
	// failure ('' = none); usage rows record which channel served the request,
	// whether the fallback was used, and error requests are logged too.
	addModelFallbackChannel := `ALTER TABLE models ADD COLUMN fallback_channel_id TEXT NOT NULL DEFAULT ''`
	addUsageChannel := `ALTER TABLE usage_logs ADD COLUMN channel_id TEXT NOT NULL DEFAULT ''`
	addUsageFallback := `ALTER TABLE usage_logs ADD COLUMN fallback INTEGER NOT NULL DEFAULT 0`
	addUsageStatus := `ALTER TABLE usage_logs ADD COLUMN status TEXT NOT NULL DEFAULT 'ok'`
	addUsageError := `ALTER TABLE usage_logs ADD COLUMN error TEXT NOT NULL DEFAULT ''`
	addUsageRequestMethod := `ALTER TABLE usage_logs ADD COLUMN request_method TEXT NOT NULL DEFAULT ''`
	addUsageRequestURL := `ALTER TABLE usage_logs ADD COLUMN request_url TEXT NOT NULL DEFAULT ''`
	addUsageRequestHeaders := `ALTER TABLE usage_logs ADD COLUMN request_headers TEXT NOT NULL DEFAULT ''`
	addUsageRequestBody := `ALTER TABLE usage_logs ADD COLUMN request_body TEXT NOT NULL DEFAULT ''`
	// §4.6-C: non-empty = a TTFT timeout model-fallback served this row (distinct
	// from the same-model `fallback` channel bool); value is the fallback model's
	// display name, surfaced on the admin usage page.
	addUsageTTFTFallback := `ALTER TABLE usage_logs ADD COLUMN ttft_fallback_model TEXT NOT NULL DEFAULT ''`
	addUsageFirstByteMS := `ALTER TABLE usage_logs ADD COLUMN first_byte_ms INTEGER NOT NULL DEFAULT 0`
	addUsageDurationMS := `ALTER TABLE usage_logs ADD COLUMN duration_ms INTEGER NOT NULL DEFAULT 0`
	// Composer uploads remain drafts until the user message carrying them is
	// persisted. This lets the client restore only unsent attachments on refresh.
	addFileDraft := `ALTER TABLE files ADD COLUMN draft INTEGER NOT NULL DEFAULT 0`
	addConversationDraftScope := `ALTER TABLE conversations ADD COLUMN draft_scope TEXT NOT NULL DEFAULT ''`
	// Conversation uploads inherit only along the message branch where they were
	// created. An empty value is retained for legacy rows and root uploads.
	addFileBranchMessage := `ALTER TABLE files ADD COLUMN branch_message_id TEXT NOT NULL DEFAULT ''`
	// Folder uploads keep their shape: the file's path inside the uploaded
	// folder. "" is every single-file upload and every pre-existing row.
	addFileRelPath := `ALTER TABLE files ADD COLUMN rel_path TEXT NOT NULL DEFAULT ''`
	// §4.6 image outsourcing: the structured text evidence a configured vision
	// model produced for this image, plus the model+prompt stamp that produced it.
	// A stamp mismatch re-generates instead of serving stale evidence.
	addFileVisionEvidence := `ALTER TABLE files ADD COLUMN vision_evidence TEXT NOT NULL DEFAULT ''`
	addFileVisionEvidenceKey := `ALTER TABLE files ADD COLUMN vision_evidence_key TEXT NOT NULL DEFAULT ''`
	// Persisted ingest heartbeat lets the RAG watchdog distinguish a live long-
	// running parse from a task abandoned by timeout, crash, or lease expiry.
	addDocumentIngestUpdatedAt := `ALTER TABLE documents ADD COLUMN ingest_updated_at INTEGER NOT NULL DEFAULT 0`
	// Direct KB uploads record their actor so shared collaborators may delete
	// their own files while the KB owner retains full content management.
	addDocumentUploader := `ALTER TABLE documents ADD COLUMN uploaded_by_user_id TEXT NOT NULL DEFAULT ''`
	addWorkspaceCanCreateProjects := `ALTER TABLE workspace_members ADD COLUMN can_create_projects INTEGER NOT NULL DEFAULT 1`
	addWorkspaceCanPrivateConversations := `ALTER TABLE workspace_members ADD COLUMN can_private_conversations INTEGER NOT NULL DEFAULT 1`
	addWorkspaceCanCreateSkillsPrompts := `ALTER TABLE workspace_members ADD COLUMN can_create_skills_prompts INTEGER NOT NULL DEFAULT 1`
	addWorkspaceCanCreatePrompts := `ALTER TABLE workspace_members ADD COLUMN can_create_prompts INTEGER NOT NULL DEFAULT 1`
	addWorkspaceCanCreateSkills := `ALTER TABLE workspace_members ADD COLUMN can_create_skills INTEGER NOT NULL DEFAULT 1`
	addWorkspaceCanCreateMCP := `ALTER TABLE workspace_members ADD COLUMN can_create_mcp INTEGER NOT NULL DEFAULT 1`
	addWorkspaceCanUsePrompts := `ALTER TABLE workspace_members ADD COLUMN can_use_prompts INTEGER NOT NULL DEFAULT 1`
	addWorkspaceCanUseSkills := `ALTER TABLE workspace_members ADD COLUMN can_use_skills INTEGER NOT NULL DEFAULT 1`
	addWorkspaceCanUseMCP := `ALTER TABLE workspace_members ADD COLUMN can_use_mcp INTEGER NOT NULL DEFAULT 1`
	addWorkspaceCanCreateKB := `ALTER TABLE workspace_members ADD COLUMN can_create_kb INTEGER NOT NULL DEFAULT 1`
	addWorkspaceCanAddKBFiles := `ALTER TABLE workspace_members ADD COLUMN can_add_kb_files INTEGER NOT NULL DEFAULT 1`
	addWorkspaceCanDeleteKBContent := `ALTER TABLE workspace_members ADD COLUMN can_delete_kb_content INTEGER NOT NULL DEFAULT 1`
	addWorkspaceCanDeleteConversations := `ALTER TABLE workspace_members ADD COLUMN can_delete_conversations INTEGER NOT NULL DEFAULT 1`
	addWorkspaceCanUseAiPPT := `ALTER TABLE workspace_members ADD COLUMN can_use_ai_ppt INTEGER NOT NULL DEFAULT 1`
	addWorkspaceCanEditMessages := `ALTER TABLE workspace_members ADD COLUMN can_edit_messages INTEGER NOT NULL DEFAULT 1`
	addAiPPTDeckWorkspace := `ALTER TABLE aippt_decks ADD COLUMN workspace_id TEXT NOT NULL DEFAULT ''`
	addWorkspaceInvitePurpose := `ALTER TABLE workspace_invites ADD COLUMN purpose TEXT NOT NULL DEFAULT 'manual'`
	// A durable deletion fence prevents creations from racing a multi-step
	// workspace teardown. It is reset when a recoverable teardown fails.
	addWorkspaceIcon := `ALTER TABLE workspaces ADD COLUMN icon_url TEXT NOT NULL DEFAULT ''`
	addWorkspaceDescription := `ALTER TABLE workspaces ADD COLUMN description TEXT NOT NULL DEFAULT ''`
	addWorkspaceDeleting := `ALTER TABLE workspaces ADD COLUMN deleting INTEGER NOT NULL DEFAULT 0`
	addWorkspaceAllowToolCalling := `ALTER TABLE workspace_policies ADD COLUMN allow_tool_calling INTEGER NOT NULL DEFAULT 1`
	addWorkspaceAllowDrawing := `ALTER TABLE workspace_policies ADD COLUMN allow_drawing INTEGER NOT NULL DEFAULT 1`
	addWorkspaceAllowMCP := `ALTER TABLE workspace_policies ADD COLUMN allow_mcp INTEGER NOT NULL DEFAULT 1`
	addWorkspaceAllowSkills := `ALTER TABLE workspace_policies ADD COLUMN allow_skills INTEGER NOT NULL DEFAULT 1`
	addWorkspaceAllowPrompts := `ALTER TABLE workspace_policies ADD COLUMN allow_prompts INTEGER NOT NULL DEFAULT 1`
	addWorkspaceAllowPrivateChat := `ALTER TABLE workspace_policies ADD COLUMN allow_private_chat INTEGER NOT NULL DEFAULT 1`
	addWorkspaceAllowAiPPT := `ALTER TABLE workspace_policies ADD COLUMN allow_ai_ppt INTEGER NOT NULL DEFAULT 1`
	addWorkspaceAllowMessageEditing := `ALTER TABLE workspace_policies ADD COLUMN allow_message_editing INTEGER NOT NULL DEFAULT 1`
	// §workspace RBAC phase 2 — private/workspace visibility on projects and
	// knowledge bases. Existing shared rows stay shared (DEFAULT 1).
	addKBIsPublic := `ALTER TABLE knowledge_bases ADD COLUMN is_public INTEGER NOT NULL DEFAULT 1`
	addProjectIsPublic := `ALTER TABLE projects ADD COLUMN is_public INTEGER NOT NULL DEFAULT 1`
	// §fast-mode: the admin's single fast model, plus the per-conversation and
	// per-message markers that let the user boundary mask the real model name.
	addModelFast := `ALTER TABLE models ADD COLUMN fast INTEGER NOT NULL DEFAULT 0`
	addConvFast := `ALTER TABLE conversations ADD COLUMN fast INTEGER NOT NULL DEFAULT 0`
	addConvMemoryCursor := `ALTER TABLE conversations ADD COLUMN memory_extracted_until INTEGER NOT NULL DEFAULT 0`
	addMsgFast := `ALTER TABLE messages ADD COLUMN fast INTEGER NOT NULL DEFAULT 0`
	// User skills/prompts: administrator skill descriptions retain their model
	// trigger meaning, while display_description is catalog-only. Selected private
	// skill ids are persisted on each user turn for branch/regenerate fidelity.
	addSkillDisplayDescription := `ALTER TABLE skills ADD COLUMN display_description TEXT NOT NULL DEFAULT ''`
	addUserSkillIcon := `ALTER TABLE user_skills ADD COLUMN icon TEXT NOT NULL DEFAULT ''`
	addUserSkillWorkspace := `ALTER TABLE user_skills ADD COLUMN workspace_id TEXT NOT NULL DEFAULT ''`
	addUserPromptWorkspace := `ALTER TABLE user_prompts ADD COLUMN workspace_id TEXT NOT NULL DEFAULT ''`
	addMsgSelectedUserSkills := `ALTER TABLE messages ADD COLUMN selected_user_skill_ids TEXT NOT NULL DEFAULT '[]'`
	addMsgDisabledModelSkills := `ALTER TABLE messages ADD COLUMN disabled_model_skill_ids TEXT NOT NULL DEFAULT '[]'`
	// §credits redeem codes: 'credits'-kind codes grant permanent credits instead
	// of a group; redemptions record the granted amount for the audit trail.
	addRedeemKind := `ALTER TABLE redeem_codes ADD COLUMN kind TEXT NOT NULL DEFAULT 'group'`
	addRedeemCredits := `ALTER TABLE redeem_codes ADD COLUMN credits REAL NOT NULL DEFAULT 0`
	addRedemptionCredits := `ALTER TABLE redeem_redemptions ADD COLUMN credits REAL NOT NULL DEFAULT 0`
	// Provider-settled totals are distinct from the tax-exclusive catalog
	// snapshot for processors such as Waffo Pancake that add VAT/GST at checkout.
	addPaymentPaidAmount := `ALTER TABLE payment_orders ADD COLUMN paid_amount_minor INTEGER NOT NULL DEFAULT 0`
	addPaymentTaxAmount := `ALTER TABLE payment_orders ADD COLUMN tax_amount_minor INTEGER NOT NULL DEFAULT 0`
	addPaymentProviderAmount := `ALTER TABLE payment_orders ADD COLUMN provider_amount_minor INTEGER NOT NULL DEFAULT 0`
	addPaymentProviderCurrency := `ALTER TABLE payment_orders ADD COLUMN provider_currency TEXT NOT NULL DEFAULT ''`
	addPaymentConversionRate := `ALTER TABLE payment_orders ADD COLUMN conversion_rate TEXT NOT NULL DEFAULT ''`
	addPaymentChannelEnvironment := `ALTER TABLE payment_channels ADD COLUMN environment TEXT NOT NULL DEFAULT 'live'`
	addPaymentOrderEnvironment := `ALTER TABLE payment_orders ADD COLUMN environment TEXT NOT NULL DEFAULT 'live'`
	addPaymentProviderPaymentID := `ALTER TABLE payment_orders ADD COLUMN provider_payment_id TEXT NOT NULL DEFAULT ''`
	addPaymentCheckoutSessionID := `ALTER TABLE payment_orders ADD COLUMN checkout_session_id TEXT NOT NULL DEFAULT ''`
	addPaymentCheckoutURL := `ALTER TABLE payment_orders ADD COLUMN checkout_url TEXT NOT NULL DEFAULT ''`
	addPaymentCheckoutExpiresAt := `ALTER TABLE payment_orders ADD COLUMN checkout_expires_at INTEGER NOT NULL DEFAULT 0`
	addPaymentLastReconciledAt := `ALTER TABLE payment_orders ADD COLUMN last_reconciled_at INTEGER NOT NULL DEFAULT 0`
	addPaymentReconcileError := `ALTER TABLE payment_orders ADD COLUMN reconcile_error TEXT NOT NULL DEFAULT ''`
	addOAuthIssuerURL := `ALTER TABLE oauth_providers ADD COLUMN issuer_url TEXT NOT NULL DEFAULT ''`
	addOAuthJWKSURL := `ALTER TABLE oauth_providers ADD COLUMN jwks_url TEXT NOT NULL DEFAULT ''`
	addOAuthAgentID := `ALTER TABLE oauth_providers ADD COLUMN agent_id TEXT NOT NULL DEFAULT ''`
	addOAuthSubjectNamespace := `ALTER TABLE oauth_providers ADD COLUMN subject_namespace TEXT NOT NULL DEFAULT ''`
	// Existing enterprise-domain rules keep their historical verification
	// requirement. Administrators may explicitly relax each rule after upgrade.
	addRegistrationDomainEmailVerification := `ALTER TABLE registration_domains ADD COLUMN email_verification_required INTEGER NOT NULL DEFAULT 1`
	addRegistrationDomainSubscriptionPurchase := `ALTER TABLE registration_domains ADD COLUMN subscription_purchase_disabled INTEGER NOT NULL DEFAULT 0`
	addRegistrationDomainInitialGroup := `ALTER TABLE registration_domains ADD COLUMN initial_group_id TEXT REFERENCES user_groups(id) ON DELETE SET NULL`
	addDomainUserPersonalDataPromptDismissed := `ALTER TABLE domain_users ADD COLUMN personal_data_prompt_dismissed INTEGER NOT NULL DEFAULT 0`
	addDomainUserWorkspaceMembershipCreated := `ALTER TABLE domain_users ADD COLUMN workspace_membership_created INTEGER NOT NULL DEFAULT 0`
	// NULL distinguishes credentials registered before WebAuthn authenticator
	// flags were persisted. Their first verified assertion safely backfills it.
	addPasskeyAuthenticatorFlags := `ALTER TABLE passkeys ADD COLUMN authenticator_flags INTEGER`
	addPasskeyUserHandle := `ALTER TABLE passkeys ADD COLUMN user_handle BLOB`
	addWorkModelAffinity := `ALTER TABLE work_models ADD COLUMN channel_affinity INTEGER NOT NULL DEFAULT 0`
	addWorkModelAffinityMinutes := `ALTER TABLE work_models ADD COLUMN channel_affinity_minutes INTEGER NOT NULL DEFAULT 60`
	if usePostgres {
		schema = schemaPGSQL
		addImageRef = `ALTER TABLE chunks ADD COLUMN IF NOT EXISTS image_ref TEXT`
		addOfficialTools = `ALTER TABLE models ADD COLUMN IF NOT EXISTS official_tools TEXT NOT NULL DEFAULT '[]'`
		addBuiltinTools = `ALTER TABLE models ADD COLUMN IF NOT EXISTS builtin_tools TEXT DEFAULT NULL`
		addMCPServerIDs = `ALTER TABLE models ADD COLUMN IF NOT EXISTS mcp_server_ids TEXT DEFAULT NULL`
		addModelDeniedGroups = `ALTER TABLE models ADD COLUMN IF NOT EXISTS denied_group_ids TEXT NOT NULL DEFAULT '[]'`
		addMCPDisabledTools = `ALTER TABLE mcp_servers ADD COLUMN IF NOT EXISTS disabled_tools TEXT NOT NULL DEFAULT '[]'`
		addGroupID = `ALTER TABLE users ADD COLUMN IF NOT EXISTS group_id TEXT NOT NULL DEFAULT 'ug_free'`
		addTotpSecret = `ALTER TABLE users ADD COLUMN IF NOT EXISTS totp_secret TEXT NOT NULL DEFAULT ''`
		addTotpEnabled = `ALTER TABLE users ADD COLUMN IF NOT EXISTS totp_enabled INTEGER NOT NULL DEFAULT 0`
		addFeedback = `ALTER TABLE messages ADD COLUMN IF NOT EXISTS feedback TEXT NOT NULL DEFAULT ''`
		addGenMs = `ALTER TABLE messages ADD COLUMN IF NOT EXISTS gen_ms BIGINT NOT NULL DEFAULT 0`
		addSessID = `ALTER TABLE refresh_tokens ADD COLUMN IF NOT EXISTS session_id TEXT NOT NULL DEFAULT ''`
		addSessUA = `ALTER TABLE refresh_tokens ADD COLUMN IF NOT EXISTS user_agent TEXT NOT NULL DEFAULT ''`
		addSessIP = `ALTER TABLE refresh_tokens ADD COLUMN IF NOT EXISTS ip TEXT NOT NULL DEFAULT ''`
		addSessLoc = `ALTER TABLE refresh_tokens ADD COLUMN IF NOT EXISTS location TEXT NOT NULL DEFAULT ''`
		addSessSeen = `ALTER TABLE refresh_tokens ADD COLUMN IF NOT EXISTS last_seen BIGINT NOT NULL DEFAULT 0`
		addModEnabled = `ALTER TABLE models ADD COLUMN IF NOT EXISTS moderation_enabled INTEGER NOT NULL DEFAULT 0`
		addModMode = `ALTER TABLE models ADD COLUMN IF NOT EXISTS moderation_mode TEXT NOT NULL DEFAULT 'keyword'`
		addResearchEnabled = `ALTER TABLE models ADD COLUMN IF NOT EXISTS research_enabled INTEGER NOT NULL DEFAULT 1`
		addGroupExpires = `ALTER TABLE users ADD COLUMN IF NOT EXISTS group_expires_at BIGINT NOT NULL DEFAULT 0`
		addPrevGroup = `ALTER TABLE users ADD COLUMN IF NOT EXISTS previous_group_id TEXT NOT NULL DEFAULT ''`
		addPasswordSet = `ALTER TABLE users ADD COLUMN IF NOT EXISTS password_set INTEGER NOT NULL DEFAULT 1`
		addPasswordChangedAt = `ALTER TABLE users ADD COLUMN IF NOT EXISTS password_changed_at BIGINT NOT NULL DEFAULT 0`
		addLastSeen = `ALTER TABLE users ADD COLUMN IF NOT EXISTS last_seen_at BIGINT NOT NULL DEFAULT 0`
		addInlineSource = `ALTER TABLE conversations ADD COLUMN IF NOT EXISTS inline_source_conv TEXT NOT NULL DEFAULT ''`
		addInlineParent = `ALTER TABLE conversations ADD COLUMN IF NOT EXISTS inline_parent_id TEXT NOT NULL DEFAULT ''`
		addInlineQuote = `ALTER TABLE conversations ADD COLUMN IF NOT EXISTS inline_quote TEXT NOT NULL DEFAULT ''`
		addModelTags = `ALTER TABLE models ADD COLUMN IF NOT EXISTS tags TEXT NOT NULL DEFAULT '[]'`
		addModelExtraParams = `ALTER TABLE models ADD COLUMN IF NOT EXISTS extra_params TEXT NOT NULL DEFAULT '{}'`
		addChannelHeaders = `ALTER TABLE channels ADD COLUMN IF NOT EXISTS headers TEXT NOT NULL DEFAULT '{}'`
		addChannelAutoDisableErrors = `ALTER TABLE channels ADD COLUMN IF NOT EXISTS auto_disable_errors INTEGER NOT NULL DEFAULT 0`
		addChannelAutoDisableTimeouts = `ALTER TABLE channels ADD COLUMN IF NOT EXISTS auto_disable_timeouts INTEGER NOT NULL DEFAULT 0`
		addChannelAutoDisableMinutes = `ALTER TABLE channels ADD COLUMN IF NOT EXISTS auto_disable_minutes INTEGER NOT NULL DEFAULT 0`
		addChannelConsecutiveErrors = `ALTER TABLE channels ADD COLUMN IF NOT EXISTS consecutive_errors INTEGER NOT NULL DEFAULT 0`
		addChannelConsecutiveTimeouts = `ALTER TABLE channels ADD COLUMN IF NOT EXISTS consecutive_timeouts INTEGER NOT NULL DEFAULT 0`
		addChannelAutoDisabledUntil = `ALTER TABLE channels ADD COLUMN IF NOT EXISTS auto_disabled_until BIGINT NOT NULL DEFAULT 0`
		addGroupMaxProjects = `ALTER TABLE user_groups ADD COLUMN IF NOT EXISTS max_projects INTEGER NOT NULL DEFAULT 0`
		addGroupMaxKBs = `ALTER TABLE user_groups ADD COLUMN IF NOT EXISTS max_kbs INTEGER NOT NULL DEFAULT 0`
		addGroupCreditAllowance = `ALTER TABLE user_groups ADD COLUMN IF NOT EXISTS credit_allowance REAL NOT NULL DEFAULT 0`
		addGroupCreditAllowanceMicros = `ALTER TABLE user_groups ADD COLUMN IF NOT EXISTS credit_allowance_micros BIGINT NOT NULL DEFAULT 0`
		addGroupCreditPeriod = `ALTER TABLE user_groups ADD COLUMN IF NOT EXISTS credit_period_seconds INTEGER NOT NULL DEFAULT 0`
		addGroupMonthlyPriceAmountMinor = `ALTER TABLE user_groups ADD COLUMN IF NOT EXISTS monthly_price_amount_minor BIGINT NOT NULL DEFAULT 0`
		addGroupYearlyPriceAmountMinor = `ALTER TABLE user_groups ADD COLUMN IF NOT EXISTS yearly_price_amount_minor BIGINT NOT NULL DEFAULT 0`
		addUserPermCredits = `ALTER TABLE users ADD COLUMN IF NOT EXISTS credits_permanent REAL NOT NULL DEFAULT 0`
		addUserPermCreditsMicros = `ALTER TABLE users ADD COLUMN IF NOT EXISTS credits_permanent_micros BIGINT NOT NULL DEFAULT 0`
		addUserCreditCycleAnchor = `ALTER TABLE users ADD COLUMN IF NOT EXISTS credit_cycle_anchor BIGINT NOT NULL DEFAULT 0`
		addUserQuotaCycleAnchor = `ALTER TABLE users ADD COLUMN IF NOT EXISTS quota_cycle_anchor BIGINT NOT NULL DEFAULT 0`
		addCreditLedgerAmountMicros = `ALTER TABLE credit_ledger ADD COLUMN IF NOT EXISTS amount_micros BIGINT NOT NULL DEFAULT 0`
		addUserSortOrder = `ALTER TABLE users ADD COLUMN IF NOT EXISTS sort_order INTEGER NOT NULL DEFAULT 0`
		addUsageCredits = `ALTER TABLE usage_logs ADD COLUMN IF NOT EXISTS credits REAL NOT NULL DEFAULT 0`
		addMsgCredits = `ALTER TABLE messages ADD COLUMN IF NOT EXISTS credits DOUBLE PRECISION NOT NULL DEFAULT 0`
		addMsgModelLabel = `ALTER TABLE messages ADD COLUMN IF NOT EXISTS model_label TEXT NOT NULL DEFAULT ''`
		addMsgSearchText = `ALTER TABLE messages ADD COLUMN IF NOT EXISTS search_text TEXT NOT NULL DEFAULT ''`
		addImageTimeout = `ALTER TABLE models ADD COLUMN IF NOT EXISTS image_timeout_sec INTEGER NOT NULL DEFAULT 0`
		addModelFallbackTTFT = `ALTER TABLE models ADD COLUMN IF NOT EXISTS fallback_ttft_sec INTEGER NOT NULL DEFAULT 0`
		addModelAutoDisableErrors = `ALTER TABLE models ADD COLUMN IF NOT EXISTS auto_disable_errors INTEGER NOT NULL DEFAULT 0`
		addModelAutoDisableTimeouts = `ALTER TABLE models ADD COLUMN IF NOT EXISTS auto_disable_timeouts INTEGER NOT NULL DEFAULT 0`
		addModelAutoDisableMinutes = `ALTER TABLE models ADD COLUMN IF NOT EXISTS auto_disable_minutes INTEGER NOT NULL DEFAULT 0`
		addModelCompactionTokenThreshold = `ALTER TABLE models ADD COLUMN IF NOT EXISTS compaction_token_threshold INTEGER NOT NULL DEFAULT 0`
		addArtifactSource = `ALTER TABLE artifacts ADD COLUMN IF NOT EXISTS source TEXT NOT NULL DEFAULT ''`
		addMsgContextTokens = `ALTER TABLE messages ADD COLUMN IF NOT EXISTS context_tokens BIGINT NOT NULL DEFAULT 0`
		addMsgVerify = `ALTER TABLE messages ADD COLUMN IF NOT EXISTS verify TEXT NOT NULL DEFAULT ''`
		addConvWorkspace = `ALTER TABLE conversations ADD COLUMN IF NOT EXISTS workspace_id TEXT NOT NULL DEFAULT ''`
		addConvIsPublic = `ALTER TABLE conversations ADD COLUMN IF NOT EXISTS is_public INTEGER NOT NULL DEFAULT 1`
		addProjWorkspace = `ALTER TABLE projects ADD COLUMN IF NOT EXISTS workspace_id TEXT NOT NULL DEFAULT ''`
		addKBWorkspace = `ALTER TABLE knowledge_bases ADD COLUMN IF NOT EXISTS workspace_id TEXT NOT NULL DEFAULT ''`
		addMsgAuthor = `ALTER TABLE messages ADD COLUMN IF NOT EXISTS author_id TEXT NOT NULL DEFAULT ''`
		addUsageWorkspace = `ALTER TABLE usage_logs ADD COLUMN IF NOT EXISTS workspace_id TEXT NOT NULL DEFAULT ''`
		addGroupMaxWorkspaces = `ALTER TABLE user_groups ADD COLUMN IF NOT EXISTS max_workspaces INTEGER NOT NULL DEFAULT 0`
		addGroupMaxStorage = `ALTER TABLE user_groups ADD COLUMN IF NOT EXISTS max_storage_mb INTEGER NOT NULL DEFAULT 0`
		addGroupIsPublic = `ALTER TABLE user_groups ADD COLUMN IF NOT EXISTS is_public INTEGER NOT NULL DEFAULT 1`
		addGroupIsPurchasable = `ALTER TABLE user_groups ADD COLUMN IF NOT EXISTS is_purchasable INTEGER NOT NULL DEFAULT 1`
		addGroupPermissions = `ALTER TABLE user_groups ADD COLUMN IF NOT EXISTS permissions TEXT NOT NULL DEFAULT '{}'`
		addModelFallbackChannel = `ALTER TABLE models ADD COLUMN IF NOT EXISTS fallback_channel_id TEXT NOT NULL DEFAULT ''`
		addUsageChannel = `ALTER TABLE usage_logs ADD COLUMN IF NOT EXISTS channel_id TEXT NOT NULL DEFAULT ''`
		addUsageFallback = `ALTER TABLE usage_logs ADD COLUMN IF NOT EXISTS fallback INTEGER NOT NULL DEFAULT 0`
		addUsageStatus = `ALTER TABLE usage_logs ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'ok'`
		addUsageError = `ALTER TABLE usage_logs ADD COLUMN IF NOT EXISTS error TEXT NOT NULL DEFAULT ''`
		addUsageRequestMethod = `ALTER TABLE usage_logs ADD COLUMN IF NOT EXISTS request_method TEXT NOT NULL DEFAULT ''`
		addUsageRequestURL = `ALTER TABLE usage_logs ADD COLUMN IF NOT EXISTS request_url TEXT NOT NULL DEFAULT ''`
		addUsageRequestHeaders = `ALTER TABLE usage_logs ADD COLUMN IF NOT EXISTS request_headers TEXT NOT NULL DEFAULT ''`
		addUsageRequestBody = `ALTER TABLE usage_logs ADD COLUMN IF NOT EXISTS request_body TEXT NOT NULL DEFAULT ''`
		addUsageTTFTFallback = `ALTER TABLE usage_logs ADD COLUMN IF NOT EXISTS ttft_fallback_model TEXT NOT NULL DEFAULT ''`
		addUsageFirstByteMS = `ALTER TABLE usage_logs ADD COLUMN IF NOT EXISTS first_byte_ms BIGINT NOT NULL DEFAULT 0`
		addUsageDurationMS = `ALTER TABLE usage_logs ADD COLUMN IF NOT EXISTS duration_ms BIGINT NOT NULL DEFAULT 0`
		addFileDraft = `ALTER TABLE files ADD COLUMN IF NOT EXISTS draft INTEGER NOT NULL DEFAULT 0`
		addConversationDraftScope = `ALTER TABLE conversations ADD COLUMN IF NOT EXISTS draft_scope TEXT NOT NULL DEFAULT ''`
		addFileBranchMessage = `ALTER TABLE files ADD COLUMN IF NOT EXISTS branch_message_id TEXT NOT NULL DEFAULT ''`
		addFileRelPath = `ALTER TABLE files ADD COLUMN IF NOT EXISTS rel_path TEXT NOT NULL DEFAULT ''`
		addFileVisionEvidence = `ALTER TABLE files ADD COLUMN IF NOT EXISTS vision_evidence TEXT NOT NULL DEFAULT ''`
		addFileVisionEvidenceKey = `ALTER TABLE files ADD COLUMN IF NOT EXISTS vision_evidence_key TEXT NOT NULL DEFAULT ''`
		addDocumentIngestUpdatedAt = `ALTER TABLE documents ADD COLUMN IF NOT EXISTS ingest_updated_at BIGINT NOT NULL DEFAULT 0`
		addDocumentUploader = `ALTER TABLE documents ADD COLUMN IF NOT EXISTS uploaded_by_user_id TEXT NOT NULL DEFAULT ''`
		addWorkspaceCanCreateProjects = `ALTER TABLE workspace_members ADD COLUMN IF NOT EXISTS can_create_projects INTEGER NOT NULL DEFAULT 1`
		addWorkspaceCanPrivateConversations = `ALTER TABLE workspace_members ADD COLUMN IF NOT EXISTS can_private_conversations INTEGER NOT NULL DEFAULT 1`
		addWorkspaceCanCreateSkillsPrompts = `ALTER TABLE workspace_members ADD COLUMN IF NOT EXISTS can_create_skills_prompts INTEGER NOT NULL DEFAULT 1`
		addWorkspaceCanCreatePrompts = `ALTER TABLE workspace_members ADD COLUMN IF NOT EXISTS can_create_prompts INTEGER NOT NULL DEFAULT 1`
		addWorkspaceCanCreateSkills = `ALTER TABLE workspace_members ADD COLUMN IF NOT EXISTS can_create_skills INTEGER NOT NULL DEFAULT 1`
		addWorkspaceCanCreateMCP = `ALTER TABLE workspace_members ADD COLUMN IF NOT EXISTS can_create_mcp INTEGER NOT NULL DEFAULT 1`
		addWorkspaceCanUsePrompts = `ALTER TABLE workspace_members ADD COLUMN IF NOT EXISTS can_use_prompts INTEGER NOT NULL DEFAULT 1`
		addWorkspaceCanUseSkills = `ALTER TABLE workspace_members ADD COLUMN IF NOT EXISTS can_use_skills INTEGER NOT NULL DEFAULT 1`
		addWorkspaceCanUseMCP = `ALTER TABLE workspace_members ADD COLUMN IF NOT EXISTS can_use_mcp INTEGER NOT NULL DEFAULT 1`
		addWorkspaceCanCreateKB = `ALTER TABLE workspace_members ADD COLUMN IF NOT EXISTS can_create_kb INTEGER NOT NULL DEFAULT 1`
		addWorkspaceCanAddKBFiles = `ALTER TABLE workspace_members ADD COLUMN IF NOT EXISTS can_add_kb_files INTEGER NOT NULL DEFAULT 1`
		addWorkspaceCanDeleteKBContent = `ALTER TABLE workspace_members ADD COLUMN IF NOT EXISTS can_delete_kb_content INTEGER NOT NULL DEFAULT 1`
		addWorkspaceCanDeleteConversations = `ALTER TABLE workspace_members ADD COLUMN IF NOT EXISTS can_delete_conversations INTEGER NOT NULL DEFAULT 1`
		addWorkspaceInvitePurpose = `ALTER TABLE workspace_invites ADD COLUMN IF NOT EXISTS purpose TEXT NOT NULL DEFAULT 'manual'`
		addWorkspaceIcon = `ALTER TABLE workspaces ADD COLUMN IF NOT EXISTS icon_url TEXT NOT NULL DEFAULT ''`
		addWorkspaceDescription = `ALTER TABLE workspaces ADD COLUMN IF NOT EXISTS description TEXT NOT NULL DEFAULT ''`
		addWorkspaceDeleting = `ALTER TABLE workspaces ADD COLUMN IF NOT EXISTS deleting INTEGER NOT NULL DEFAULT 0`
		addWorkspaceAllowToolCalling = `ALTER TABLE workspace_policies ADD COLUMN IF NOT EXISTS allow_tool_calling INTEGER NOT NULL DEFAULT 1`
		addWorkspaceAllowDrawing = `ALTER TABLE workspace_policies ADD COLUMN IF NOT EXISTS allow_drawing INTEGER NOT NULL DEFAULT 1`
		addWorkspaceAllowMCP = `ALTER TABLE workspace_policies ADD COLUMN IF NOT EXISTS allow_mcp INTEGER NOT NULL DEFAULT 1`
		addWorkspaceAllowSkills = `ALTER TABLE workspace_policies ADD COLUMN IF NOT EXISTS allow_skills INTEGER NOT NULL DEFAULT 1`
		addWorkspaceAllowPrompts = `ALTER TABLE workspace_policies ADD COLUMN IF NOT EXISTS allow_prompts INTEGER NOT NULL DEFAULT 1`
		addWorkspaceAllowPrivateChat = `ALTER TABLE workspace_policies ADD COLUMN IF NOT EXISTS allow_private_chat INTEGER NOT NULL DEFAULT 1`
		addWorkspaceAllowAiPPT = `ALTER TABLE workspace_policies ADD COLUMN IF NOT EXISTS allow_ai_ppt INTEGER NOT NULL DEFAULT 1`
		addWorkspaceCanUseAiPPT = `ALTER TABLE workspace_members ADD COLUMN IF NOT EXISTS can_use_ai_ppt INTEGER NOT NULL DEFAULT 1`
		addWorkspaceCanEditMessages = `ALTER TABLE workspace_members ADD COLUMN IF NOT EXISTS can_edit_messages INTEGER NOT NULL DEFAULT 1`
		addWorkspaceAllowMessageEditing = `ALTER TABLE workspace_policies ADD COLUMN IF NOT EXISTS allow_message_editing INTEGER NOT NULL DEFAULT 1`
		addAiPPTDeckWorkspace = `ALTER TABLE aippt_decks ADD COLUMN IF NOT EXISTS workspace_id TEXT NOT NULL DEFAULT ''`
		addKBIsPublic = `ALTER TABLE knowledge_bases ADD COLUMN IF NOT EXISTS is_public INTEGER NOT NULL DEFAULT 1`
		addProjectIsPublic = `ALTER TABLE projects ADD COLUMN IF NOT EXISTS is_public INTEGER NOT NULL DEFAULT 1`
		addModelFast = `ALTER TABLE models ADD COLUMN IF NOT EXISTS fast INTEGER NOT NULL DEFAULT 0`
		addConvFast = `ALTER TABLE conversations ADD COLUMN IF NOT EXISTS fast INTEGER NOT NULL DEFAULT 0`
		addConvMemoryCursor = `ALTER TABLE conversations ADD COLUMN IF NOT EXISTS memory_extracted_until BIGINT NOT NULL DEFAULT 0`
		addMsgFast = `ALTER TABLE messages ADD COLUMN IF NOT EXISTS fast INTEGER NOT NULL DEFAULT 0`
		addSkillDisplayDescription = `ALTER TABLE skills ADD COLUMN IF NOT EXISTS display_description TEXT NOT NULL DEFAULT ''`
		addUserSkillIcon = `ALTER TABLE user_skills ADD COLUMN IF NOT EXISTS icon TEXT NOT NULL DEFAULT ''`
		addUserSkillWorkspace = `ALTER TABLE user_skills ADD COLUMN IF NOT EXISTS workspace_id TEXT NOT NULL DEFAULT ''`
		addUserPromptWorkspace = `ALTER TABLE user_prompts ADD COLUMN IF NOT EXISTS workspace_id TEXT NOT NULL DEFAULT ''`
		addMsgSelectedUserSkills = `ALTER TABLE messages ADD COLUMN IF NOT EXISTS selected_user_skill_ids TEXT NOT NULL DEFAULT '[]'`
		addMsgDisabledModelSkills = `ALTER TABLE messages ADD COLUMN IF NOT EXISTS disabled_model_skill_ids TEXT NOT NULL DEFAULT '[]'`
		addRedeemKind = `ALTER TABLE redeem_codes ADD COLUMN IF NOT EXISTS kind TEXT NOT NULL DEFAULT 'group'`
		addRedeemCredits = `ALTER TABLE redeem_codes ADD COLUMN IF NOT EXISTS credits REAL NOT NULL DEFAULT 0`
		addRedemptionCredits = `ALTER TABLE redeem_redemptions ADD COLUMN IF NOT EXISTS credits REAL NOT NULL DEFAULT 0`
		addPaymentPaidAmount = `ALTER TABLE payment_orders ADD COLUMN IF NOT EXISTS paid_amount_minor BIGINT NOT NULL DEFAULT 0`
		addPaymentTaxAmount = `ALTER TABLE payment_orders ADD COLUMN IF NOT EXISTS tax_amount_minor BIGINT NOT NULL DEFAULT 0`
		addPaymentProviderAmount = `ALTER TABLE payment_orders ADD COLUMN IF NOT EXISTS provider_amount_minor BIGINT NOT NULL DEFAULT 0`
		addPaymentProviderCurrency = `ALTER TABLE payment_orders ADD COLUMN IF NOT EXISTS provider_currency TEXT NOT NULL DEFAULT ''`
		addPaymentConversionRate = `ALTER TABLE payment_orders ADD COLUMN IF NOT EXISTS conversion_rate TEXT NOT NULL DEFAULT ''`
		addPaymentChannelEnvironment = `ALTER TABLE payment_channels ADD COLUMN IF NOT EXISTS environment TEXT NOT NULL DEFAULT 'live'`
		addPaymentOrderEnvironment = `ALTER TABLE payment_orders ADD COLUMN IF NOT EXISTS environment TEXT NOT NULL DEFAULT 'live'`
		addPaymentProviderPaymentID = `ALTER TABLE payment_orders ADD COLUMN IF NOT EXISTS provider_payment_id TEXT NOT NULL DEFAULT ''`
		addPaymentCheckoutSessionID = `ALTER TABLE payment_orders ADD COLUMN IF NOT EXISTS checkout_session_id TEXT NOT NULL DEFAULT ''`
		addPaymentCheckoutURL = `ALTER TABLE payment_orders ADD COLUMN IF NOT EXISTS checkout_url TEXT NOT NULL DEFAULT ''`
		addPaymentCheckoutExpiresAt = `ALTER TABLE payment_orders ADD COLUMN IF NOT EXISTS checkout_expires_at BIGINT NOT NULL DEFAULT 0`
		addPaymentLastReconciledAt = `ALTER TABLE payment_orders ADD COLUMN IF NOT EXISTS last_reconciled_at BIGINT NOT NULL DEFAULT 0`
		addPaymentReconcileError = `ALTER TABLE payment_orders ADD COLUMN IF NOT EXISTS reconcile_error TEXT NOT NULL DEFAULT ''`
		addOAuthIssuerURL = `ALTER TABLE oauth_providers ADD COLUMN IF NOT EXISTS issuer_url TEXT NOT NULL DEFAULT ''`
		addOAuthJWKSURL = `ALTER TABLE oauth_providers ADD COLUMN IF NOT EXISTS jwks_url TEXT NOT NULL DEFAULT ''`
		addOAuthAgentID = `ALTER TABLE oauth_providers ADD COLUMN IF NOT EXISTS agent_id TEXT NOT NULL DEFAULT ''`
		addOAuthSubjectNamespace = `ALTER TABLE oauth_providers ADD COLUMN IF NOT EXISTS subject_namespace TEXT NOT NULL DEFAULT ''`
		addRegistrationDomainEmailVerification = `ALTER TABLE registration_domains ADD COLUMN IF NOT EXISTS email_verification_required INTEGER NOT NULL DEFAULT 1`
		addRegistrationDomainSubscriptionPurchase = `ALTER TABLE registration_domains ADD COLUMN IF NOT EXISTS subscription_purchase_disabled INTEGER NOT NULL DEFAULT 0`
		addRegistrationDomainInitialGroup = `ALTER TABLE registration_domains ADD COLUMN IF NOT EXISTS initial_group_id TEXT REFERENCES user_groups(id) ON DELETE SET NULL`
		addDomainUserPersonalDataPromptDismissed = `ALTER TABLE domain_users ADD COLUMN IF NOT EXISTS personal_data_prompt_dismissed INTEGER NOT NULL DEFAULT 0`
		addDomainUserWorkspaceMembershipCreated = `ALTER TABLE domain_users ADD COLUMN IF NOT EXISTS workspace_membership_created INTEGER NOT NULL DEFAULT 0`
		addPasskeyAuthenticatorFlags = `ALTER TABLE passkeys ADD COLUMN IF NOT EXISTS authenticator_flags INTEGER`
		addPasskeyUserHandle = `ALTER TABLE passkeys ADD COLUMN IF NOT EXISTS user_handle BYTEA`
		addWorkModelAffinity = `ALTER TABLE work_models ADD COLUMN IF NOT EXISTS channel_affinity INTEGER NOT NULL DEFAULT 0`
		addWorkModelAffinityMinutes = `ALTER TABLE work_models ADD COLUMN IF NOT EXISTS channel_affinity_minutes INTEGER NOT NULL DEFAULT 60`
	}
	if err := dedupeSkillNames(db); err != nil {
		return fmt.Errorf("dedupe skill names: %w", err)
	}
	if err := normalizeUniqueTextFields(db); err != nil {
		return fmt.Errorf("normalize unique text fields: %w", err)
	}
	if _, err := db.Exec(schema); err != nil {
		return fmt.Errorf("apply schema: %w", err)
	}
	if err := migrateCleanupLedger(db); err != nil {
		return fmt.Errorf("migrate cleanup ledger: %w", err)
	}
	// Install these columns before the cascade-delete trigger references them.
	for _, column := range []string{"billing_source_id TEXT NOT NULL DEFAULT ''", "billing_cost_micros BIGINT NOT NULL DEFAULT 0"} {
		optional := ""
		if usePostgres {
			optional = "IF NOT EXISTS "
		}
		if _, err := db.Exec("ALTER TABLE recording_jobs ADD COLUMN " + optional + column); err != nil && !strings.Contains(strings.ToLower(err.Error()), "duplicate column") {
			return fmt.Errorf("add recording billing column: %w", err)
		}
	}
	if err := migrateResourceLifecycles(db); err != nil {
		return fmt.Errorf("migrate resource lifecycles: %w", err)
	}
	if err := migrateAuditColumns(db); err != nil {
		return err
	}
	if _, err := db.Exec(`DELETE FROM settings WHERE key IN ('summary_target_percent','summary_merge_max_tokens')`); err != nil {
		return fmt.Errorf("remove retired compaction settings: %w", err)
	}
	// Retired with the Docmee iframe integration: creation now runs on our own UI,
	// so the API-proxy base and the creator version have no reader. The editor
	// hand-off still uses docmee_sdk_url / docmee_domain, which are kept.
	if _, err := db.Exec(`DELETE FROM settings WHERE key IN ('docmee_sdk_base_url','docmee_creator_version')`); err != nil {
		return fmt.Errorf("remove retired docmee iframe settings: %w", err)
	}
	// Best-effort additive migrations for existing databases — CREATE TABLE
	// IF NOT EXISTS won't add columns to a pre-existing table. On SQLite a
	// duplicate-column error is expected and ignored; Postgres uses IF NOT
	// EXISTS so it's a clean no-op.
	for _, ddl := range []string{
		addImageRef, addOfficialTools, addBuiltinTools, addMCPServerIDs, addModelDeniedGroups, addMCPDisabledTools, addGroupID, addTotpSecret, addTotpEnabled, addFeedback, addGenMs,
		addSessID, addSessUA, addSessIP, addSessLoc, addSessSeen,
		addModEnabled, addModMode,
		addResearchEnabled,
		addGroupExpires, addPrevGroup, addPasswordSet, addPasswordChangedAt, addLastSeen,
		addInlineSource, addInlineParent, addInlineQuote,
		addModelTags, addModelExtraParams, addChannelHeaders,
		addChannelAutoDisableErrors, addChannelAutoDisableTimeouts, addChannelAutoDisableMinutes,
		addChannelConsecutiveErrors, addChannelConsecutiveTimeouts, addChannelAutoDisabledUntil,
		addGroupMaxProjects, addGroupMaxKBs,
		addGroupCreditAllowance, addGroupCreditAllowanceMicros, addGroupCreditPeriod, addGroupMonthlyPriceAmountMinor, addGroupYearlyPriceAmountMinor,
		addUserPermCredits, addUserPermCreditsMicros, addUserCreditCycleAnchor, addUserQuotaCycleAnchor, addCreditLedgerAmountMicros, addUserSortOrder, addUsageCredits, addMsgCredits,
		addMsgModelLabel, addMsgSearchText,
		addImageTimeout, addModelFallbackTTFT, addModelAutoDisableErrors, addModelAutoDisableTimeouts, addModelAutoDisableMinutes,
		addModelCompactionTokenThreshold, addMsgContextTokens, addArtifactSource,
		addMsgVerify,
		addConvWorkspace, addConvIsPublic, addProjWorkspace, addKBWorkspace, addMsgAuthor, addUsageWorkspace, addGroupMaxWorkspaces, addGroupMaxStorage, addGroupIsPublic, addGroupIsPurchasable, addGroupPermissions,
		addModelFallbackChannel, addUsageChannel, addUsageFallback, addUsageStatus, addUsageError,
		addUsageRequestMethod, addUsageRequestURL, addUsageRequestHeaders, addUsageRequestBody, addUsageTTFTFallback,
		addUsageFirstByteMS, addUsageDurationMS,
		addFileDraft, addConversationDraftScope, addFileBranchMessage, addFileRelPath, addFileVisionEvidence, addFileVisionEvidenceKey, addDocumentIngestUpdatedAt, addDocumentUploader,
		addWorkspaceCanCreateProjects, addWorkspaceCanPrivateConversations, addWorkspaceCanCreateSkillsPrompts, addWorkspaceCanCreatePrompts, addWorkspaceCanCreateSkills, addWorkspaceCanCreateMCP, addWorkspaceCanUsePrompts, addWorkspaceCanUseSkills, addWorkspaceCanUseMCP, addWorkspaceCanCreateKB, addWorkspaceCanAddKBFiles, addWorkspaceCanDeleteKBContent, addWorkspaceCanDeleteConversations, addWorkspaceCanUseAiPPT, addAiPPTDeckWorkspace, addWorkspaceInvitePurpose, addWorkspaceDeleting, addWorkspaceIcon, addWorkspaceDescription,
		addWorkspaceAllowToolCalling, addWorkspaceAllowDrawing, addWorkspaceAllowMCP, addWorkspaceAllowSkills, addWorkspaceAllowPrompts,
		addWorkspaceAllowPrivateChat, addWorkspaceAllowAiPPT, addWorkspaceAllowMessageEditing, addWorkspaceCanEditMessages,
		addKBIsPublic, addProjectIsPublic,
		addModelFast, addConvFast, addMsgFast, addConvMemoryCursor,
		addSkillDisplayDescription, addUserSkillIcon, addUserSkillWorkspace, addUserPromptWorkspace, addMsgSelectedUserSkills, addMsgDisabledModelSkills,
		addRedeemKind, addRedeemCredits, addRedemptionCredits,
		addPaymentPaidAmount, addPaymentTaxAmount, addPaymentProviderAmount, addPaymentProviderCurrency, addPaymentConversionRate,
		addPaymentChannelEnvironment, addPaymentOrderEnvironment,
		addPaymentProviderPaymentID, addPaymentCheckoutSessionID, addPaymentCheckoutURL, addPaymentCheckoutExpiresAt, addPaymentLastReconciledAt, addPaymentReconcileError,
		addOAuthIssuerURL, addOAuthJWKSURL, addOAuthAgentID, addOAuthSubjectNamespace,
		addRegistrationDomainEmailVerification, addRegistrationDomainInitialGroup, addRegistrationDomainSubscriptionPurchase, addDomainUserPersonalDataPromptDismissed, addDomainUserWorkspaceMembershipCreated,
		addPasskeyAuthenticatorFlags, addPasskeyUserHandle,
		addWorkModelAffinity, addWorkModelAffinityMinutes,
	} {
		_, _ = db.Exec(ddl)
	}
	for _, table := range []string{"usage_logs", "work_usage_logs"} {
		for _, column := range []string{"work_session_id", "work_session_title"} {
			optional := ""
			if usePostgres {
				optional = "IF NOT EXISTS "
			}
			if _, err := db.Exec("ALTER TABLE " + table + " ADD COLUMN " + optional + column + " TEXT NOT NULL DEFAULT ''"); err != nil && !strings.Contains(strings.ToLower(err.Error()), "duplicate column") {
				return fmt.Errorf("add %s.%s: %w", table, column, err)
			}
		}
	}
	for _, table := range []string{"usage_logs", "work_usage_logs"} {
		if _, err := db.Exec("CREATE INDEX IF NOT EXISTS idx_" + table + "_work_session ON " + table + "(user_id, work_session_id)"); err != nil {
			return err
		}
	}
	if err := backfillModelChannelConfiguration(context.Background(), db); err != nil {
		return fmt.Errorf("backfill model channel configuration: %w", err)
	}
	protocolDDL := `ALTER TABLE models ADD COLUMN protocol TEXT NOT NULL DEFAULT ''`
	if usePostgres {
		protocolDDL = `ALTER TABLE models ADD COLUMN IF NOT EXISTS protocol TEXT NOT NULL DEFAULT ''`
	}
	_, _ = db.Exec(protocolDDL)
	if err := BackfillModelProtocols(context.Background(), db); err != nil {
		return fmt.Errorf("migrate model protocols: %w", err)
	}
	if err := migrateFallbackModelChannels(context.Background(), db); err != nil {
		return fmt.Errorf("migrate fallback model channels: %w", err)
	}
	if err := migrateLegacyModelTTFT(context.Background(), db); err != nil {
		return fmt.Errorf("migrate legacy model TTFT: %w", err)
	}
	if err := migrateModelTTFTToGlobalSetting(context.Background(), db); err != nil {
		return fmt.Errorf("migrate TTFT to global model policy: %w", err)
	}
	if err := migrateRegistrationDomainOptionalWorkspace(db); err != nil {
		return fmt.Errorf("migrate optional domain workspace: %w", err)
	}
	if err := BackfillRegistrationDomainMatches(context.Background(), db); err != nil {
		return fmt.Errorf("backfill registration domain matches: %w", err)
	}
	if err := migrateWorkspaceInviteCreatorReference(db); err != nil {
		return fmt.Errorf("migrate workspace invite creator reference: %w", err)
	}
	// §workspace RBAC: the pre-RBAC member role 'owner' collapses into 'admin'.
	// workspaces.owner_id remains the single source of owner-exclusive authority.
	if _, err := db.Exec(`UPDATE workspace_members SET role='admin' WHERE COALESCE(role,'')='owner'`); err != nil {
		return fmt.Errorf("migrate workspace member roles: %w", err)
	}
	// A malformed role must fail closed even before a request reaches the SQL
	// predicates. Existing legacy owners were normalized above; every other
	// unknown value becomes the read-only guest role.
	if _, err := db.Exec(`UPDATE workspace_members
		SET role='guest'
		WHERE COALESCE(role,'') NOT IN ('admin','member','guest')`); err != nil {
		return fmt.Errorf("normalize invalid workspace member roles: %w", err)
	}
	// Workspace conversations have never had an archived view. Restore rows
	// produced by older clients before archive mutations were rejected, so they
	// reappear in their workspace instead of remaining permanently unreachable.
	if _, err := db.Exec(`UPDATE conversations SET archived=0
		WHERE COALESCE(workspace_id,'')<>'' AND archived<>0`); err != nil {
		return fmt.Errorf("restore archived workspace conversations: %w", err)
	}
	// Before generic OIDC gained issuer/JWKS verification, custom UserInfo
	// providers were persisted as kind=oidc. Only rows from that legacy shape
	// have an empty generation marker; new OIDC drafts receive a marker when
	// created and are therefore never reclassified on a later startup.
	if err := MigrateLegacyOAuthProviderKinds(context.Background(), db); err != nil {
		return fmt.Errorf("migrate legacy UserInfo OAuth providers: %w", err)
	}
	// Older databases and logical backups predate session families. Assigning the
	// original JTI as the family handle preserves revocation semantics for those
	// rows and prevents an empty family from becoming a shared catch-all.
	if _, err := db.Exec(`UPDATE refresh_tokens SET session_id=jti WHERE trim(session_id)=''`); err != nil {
		return fmt.Errorf("backfill refresh-token session families: %w", err)
	}
	// Orders created before provider-side snapshots existed always settled in the
	// system currency. Preserve that exact meaning for upgraded databases.
	_, _ = db.Exec(`UPDATE payment_orders SET provider_amount_minor=amount_minor WHERE provider_amount_minor<=0`)
	_, _ = db.Exec(`UPDATE payment_orders SET provider_currency=currency WHERE trim(provider_currency)=''`)
	// Recover upload attribution for rows created before documents stored it.
	// A same-path files row is the strongest source; otherwise the container
	// creator is the only authoritative historical actor available.
	_, _ = db.Exec(`UPDATE documents SET uploaded_by_user_id=COALESCE(
		(SELECT f.user_id FROM files f WHERE f.storage_path=documents.storage_path AND trim(f.storage_path)<>'' ORDER BY f.created_at DESC LIMIT 1),
		(SELECT k.user_id FROM knowledge_bases k WHERE k.id=documents.kb_id),
		(SELECT c.user_id FROM conversations c WHERE c.id=documents.conversation_id),
		''
	) WHERE trim(uploaded_by_user_id)=''`)
	if err := dropLegacyChunkEmbeddingColumn(db); err != nil {
		return fmt.Errorf("drop legacy chunks.embedding column: %w", err)
	}
	if err := dropRetiredConnectorTables(db); err != nil {
		return fmt.Errorf("drop retired connector tables: %w", err)
	}
	// Indexes that depend on additively-added columns must run AFTER the ALTERs
	// above (on an existing DB the CREATE TABLE is a no-op, so the column only
	// exists once the ALTER has run). Kept out of the schema file for that reason.
	_, _ = db.Exec(`CREATE INDEX IF NOT EXISTS idx_conv_inline ON conversations(inline_source_conv)`)
	_, _ = db.Exec(`CREATE INDEX IF NOT EXISTS idx_refresh_tokens_user_id ON refresh_tokens(user_id)`)
	_, _ = db.Exec(`CREATE INDEX IF NOT EXISTS idx_refresh_tokens_user_session ON refresh_tokens(user_id, session_id)`)
	_, _ = db.Exec(`CREATE INDEX IF NOT EXISTS idx_docs_kb_uploader ON documents(kb_id, uploaded_by_user_id, created_at DESC)`)
	_, _ = db.Exec(`CREATE INDEX IF NOT EXISTS idx_files_conversation_id ON files(conversation_id)`)
	_, _ = db.Exec(`CREATE INDEX IF NOT EXISTS idx_files_conversation_branch ON files(conversation_id, branch_message_id)`)
	_, _ = db.Exec(`CREATE INDEX IF NOT EXISTS idx_files_storage_draft ON files(storage_path, draft)`)
	_, _ = db.Exec(`CREATE INDEX IF NOT EXISTS idx_docs_ingest_state ON documents(status, ingest_updated_at)`)
	_, _ = db.Exec(`CREATE INDEX IF NOT EXISTS idx_messages_conv_created ON messages(conversation_id, created_at)`)
	_, _ = db.Exec(`CREATE INDEX IF NOT EXISTS idx_conv_user_updated ON conversations(user_id, archived, pinned DESC, updated_at DESC)`)
	_, _ = db.Exec(`CREATE INDEX IF NOT EXISTS idx_conversation_drafts_owner ON conversations(user_id, workspace_id, project_id, draft_scope, updated_at DESC, id DESC)
		WHERE title='' AND pinned=0 AND starred=0 AND archived=0 AND COALESCE(inline_source_conv,'')=''`)
	_, _ = db.Exec(`CREATE INDEX IF NOT EXISTS idx_users_sort_order ON users(sort_order, created_at DESC)`)
	_, _ = db.Exec(`CREATE INDEX IF NOT EXISTS idx_credit_ledger_timed ON credit_ledger(user_id, group_id, cycle_anchor, cycle_start, kind)`)
	_, _ = db.Exec(`CREATE INDEX IF NOT EXISTS idx_credit_ledger_user_time ON credit_ledger(user_id, created_at)`)
	_, _ = db.Exec(`CREATE UNIQUE INDEX IF NOT EXISTS idx_payment_orders_provider_payment_unique ON payment_orders(provider, channel_id, provider_payment_id) WHERE provider_payment_id<>''`)
	// Workspace-scoped listings (§workspaces) — mirror the personal composites.
	_, _ = db.Exec(`CREATE INDEX IF NOT EXISTS idx_conv_workspace_updated ON conversations(workspace_id, archived, pinned DESC, updated_at DESC)`)
	_, _ = db.Exec(`CREATE INDEX IF NOT EXISTS idx_projects_workspace ON projects(workspace_id)`)
	_, _ = db.Exec(`CREATE INDEX IF NOT EXISTS idx_kbs_workspace ON knowledge_bases(workspace_id)`)
	for _, ddl := range []string{
		`CREATE UNIQUE INDEX IF NOT EXISTS idx_channels_name_unique ON channels(lower(trim(name)))`,
		`CREATE UNIQUE INDEX IF NOT EXISTS idx_oauth_providers_name_unique ON oauth_providers(lower(trim(name)))`,
		`CREATE UNIQUE INDEX IF NOT EXISTS idx_user_groups_name_unique ON user_groups(lower(trim(name)))`,
		`CREATE UNIQUE INDEX IF NOT EXISTS idx_model_tags_name_unique ON model_tags(lower(trim(name)))`,
		`CREATE UNIQUE INDEX IF NOT EXISTS idx_image_styles_name_unique ON image_styles(lower(trim(name)))`,
		`CREATE UNIQUE INDEX IF NOT EXISTS idx_models_channel_request_unique ON models(channel_id, lower(trim(request_id)))`,
		// §workspaces: names are unique per (user, space) — the same user may reuse
		// a name across their personal space and different workspaces. The old
		// two-column indexes are dropped and recreated with the workspace column.
		`DROP INDEX IF EXISTS idx_projects_user_name_unique`,
		`DROP INDEX IF EXISTS idx_kbs_user_name_unique`,
		`CREATE UNIQUE INDEX IF NOT EXISTS idx_projects_user_name_unique ON projects(user_id, COALESCE(workspace_id,''), lower(trim(name)))`,
		`CREATE UNIQUE INDEX IF NOT EXISTS idx_kbs_user_name_unique ON knowledge_bases(user_id, COALESCE(workspace_id,''), lower(trim(name)))`,
		// User skills/prompts share a namespace inside a workspace, while personal
		// rows remain namespaced by the creator. Partial indexes keep both scopes
		// independent and prevent duplicate catalog copies in a shared workspace.
		`DROP INDEX IF EXISTS idx_user_skills_user_name_unique`,
		`DROP INDEX IF EXISTS idx_user_skills_source_unique`,
		`DROP INDEX IF EXISTS idx_user_prompts_user_name_unique`,
		`DROP INDEX IF EXISTS idx_user_prompts_source_unique`,
		`CREATE INDEX IF NOT EXISTS idx_user_skills_workspace ON user_skills(workspace_id, updated_at DESC)`,
		`CREATE INDEX IF NOT EXISTS idx_user_prompts_workspace ON user_prompts(workspace_id, updated_at DESC)`,
		`CREATE UNIQUE INDEX IF NOT EXISTS idx_user_skills_user_name_unique ON user_skills(user_id, lower(trim(name))) WHERE workspace_id=''`,
		`CREATE UNIQUE INDEX IF NOT EXISTS idx_user_skills_workspace_name_unique ON user_skills(workspace_id, lower(trim(name))) WHERE workspace_id<>''`,
		`CREATE UNIQUE INDEX IF NOT EXISTS idx_user_skills_source_unique ON user_skills(user_id, source_skill_id) WHERE workspace_id='' AND source_skill_id IS NOT NULL`,
		`CREATE UNIQUE INDEX IF NOT EXISTS idx_user_skills_workspace_source_unique ON user_skills(workspace_id, source_skill_id) WHERE workspace_id<>'' AND source_skill_id IS NOT NULL`,
		`CREATE UNIQUE INDEX IF NOT EXISTS idx_user_prompts_user_name_unique ON user_prompts(user_id, lower(trim(name))) WHERE workspace_id=''`,
		`CREATE UNIQUE INDEX IF NOT EXISTS idx_user_prompts_workspace_name_unique ON user_prompts(workspace_id, lower(trim(name))) WHERE workspace_id<>''`,
		`CREATE UNIQUE INDEX IF NOT EXISTS idx_user_prompts_source_unique ON user_prompts(user_id, source_prompt_id) WHERE workspace_id='' AND source_prompt_id IS NOT NULL`,
		`CREATE UNIQUE INDEX IF NOT EXISTS idx_user_prompts_workspace_source_unique ON user_prompts(workspace_id, source_prompt_id) WHERE workspace_id<>'' AND source_prompt_id IS NOT NULL`,
		// User MCP servers share the same two-scope name namespace: personal
		// rows are unique per creator, workspace rows unique per shared space.
		`CREATE UNIQUE INDEX IF NOT EXISTS idx_user_mcp_servers_user_name_unique ON user_mcp_servers(user_id, lower(trim(name))) WHERE workspace_id=''`,
		`CREATE UNIQUE INDEX IF NOT EXISTS idx_user_mcp_servers_workspace_name_unique ON user_mcp_servers(workspace_id, lower(trim(name))) WHERE workspace_id<>''`,
	} {
		_, _ = db.Exec(ddl)
	}

	// Column-parity guard. The additive ALTER loop above discards every error by
	// design (a duplicate-column error on SQLite is expected on re-run), which also
	// SILENTLY swallows a genuine failure — leaving a column absent while the code's
	// SELECTs still list it, so the next read fails at runtime with "no such column"
	// on a live server. Assert here that every additively-migrated column actually
	// exists; a real failure now aborts startup loudly (mirrors the apply-schema
	// fatal) instead of surfacing as broken reads later. WHERE 1=0 makes each probe
	// O(1). If you add an ALTER above, add its column here.
	columnChecks := map[string][]string{
		"channels":                        {"id", "name", "type", "api_format", "base_url", "api_key", "headers", "enabled", "auto_disable_errors", "auto_disable_timeouts", "auto_disable_minutes", "consecutive_errors", "consecutive_timeouts", "auto_disabled_until", "sort_order", "updated_at"},
		"messages":                        {"credits", "model_label", "search_text", "gen_ms", "feedback", "verify", "author_id", "fast", "selected_user_skill_ids", "disabled_model_skill_ids", "context_tokens"},
		"message_feedback":                {"id", "message_id", "conversation_id", "user_id", "workspace_id", "model_id", "channel_id", "rating", "reasons", "comment", "created_at", "updated_at"},
		"user_feedback":                   {"id", "user_id", "message_id", "conversation_id", "conversation_title", "description", "page_path", "user_agent", "viewport_width", "viewport_height", "screenshot", "screenshot_mime", "screenshot_width", "screenshot_height", "created_at"},
		"skills":                          {"display_description"},
		"prompts":                         {"name", "description", "content", "enabled", "sort_order"},
		"user_skills":                     {"user_id", "workspace_id", "name", "description", "icon", "instructions", "source_skill_id"},
		"user_prompts":                    {"user_id", "workspace_id", "name", "description", "content", "source_prompt_id"},
		"user_mcp_servers":                {"id", "user_id", "workspace_id", "name", "icon", "description", "url", "headers", "enabled", "discovered_tools", "protocol_version", "last_error", "last_synced_at", "created_at", "updated_at"},
		"users":                           {"group_id", "totp_secret", "totp_enabled", "group_expires_at", "previous_group_id", "password_set", "password_changed_at", "last_seen_at", "credits_permanent", "credits_permanent_micros", "credit_cycle_anchor", "quota_cycle_anchor", "sort_order"},
		"usage_logs":                      {"credits", "workspace_id", "channel_id", "fallback", "status", "error", "request_method", "request_url", "request_headers", "request_body", "ttft_fallback_model"},
		"usage_stats":                     {"source_log_id", "user_id", "conversation_id", "message_id", "model_id", "purpose", "input_tokens", "output_tokens", "cache_read_tokens", "cache_write_tokens", "images_count", "cost", "currency", "credits", "workspace_id", "channel_id", "fallback", "ttft_fallback_model", "created_at"},
		"user_groups":                     {"monthly_price_amount_minor", "yearly_price_amount_minor", "max_projects", "max_kbs", "credit_allowance", "credit_allowance_micros", "credit_period_seconds", "max_workspaces", "is_public", "is_purchasable", "max_storage_mb", "permissions"},
		"credit_ledger":                   {"amount", "amount_micros", "source_type", "source_id"},
		"credit_reservations":             {"user_id", "amount_micros", "actual_micros", "source_type", "source_id", "status", "expires_at"},
		"quota_ledger":                    {"user_id", "scope_type", "model_id", "group_id", "cycle_anchor", "window_start", "limit_type", "reserved_micros", "actual_micros", "status", "expires_at"},
		"billing_usage":                   {"user_id", "message_id", "model_id", "purpose", "cost_micros", "images_count", "input_tokens", "output_tokens", "currency"},
		"artifacts":                       {"source"},
		"models":                          {"official_tools", "builtin_tools", "mcp_server_ids", "denied_group_ids", "moderation_enabled", "moderation_mode", "tags", "extra_params", "image_timeout_sec", "fallback_ttft_sec", "auto_disable_errors", "auto_disable_timeouts", "auto_disable_minutes", "research_enabled", "fallback_channel_id", "fast", "compaction_token_threshold"},
		"channel_models":                  {"id", "channel_id", "request_id", "label", "description", "kind", "enabled", "source", "updated_at"},
		"model_channel_bindings":          {"id", "model_id", "channel_id", "role", "priority", "weight", "consecutive_errors", "consecutive_timeouts", "disabled_until", "updated_at"},
		"mcp_servers":                     {"id", "name", "icon", "description", "url", "headers", "enabled", "discovered_tools", "disabled_tools", "protocol_version", "last_error", "last_synced_at", "created_at", "updated_at"},
		"refresh_tokens":                  {"session_id", "user_agent", "ip", "location", "last_seen"},
		"conversations":                   {"inline_source_conv", "inline_parent_id", "inline_quote", "workspace_id", "is_public", "fast"},
		"projects":                        {"workspace_id", "is_public"},
		"knowledge_bases":                 {"workspace_id", "is_public"},
		"chunks":                          {"image_ref"},
		"files":                           {"draft", "branch_message_id"},
		"recording_jobs":                  {"billing_source_id", "billing_cost_micros"},
		"documents":                       {"ingest_updated_at", "uploaded_by_user_id"},
		"knowledge_base_shares":           {"kb_id", "user_id", "role", "created_at", "updated_at"},
		"workspace_members":               {"workspace_id", "user_id", "role", "can_create_projects", "can_private_conversations", "can_create_skills_prompts", "can_create_prompts", "can_create_skills", "can_create_mcp", "can_use_prompts", "can_use_skills", "can_use_mcp", "can_create_kb", "can_add_kb_files", "can_delete_kb_content", "can_delete_conversations", "can_use_ai_ppt", "can_edit_messages", "joined_at"},
		"aippt_decks":                     {"workspace_id"},
		"workspace_policies":              {"workspace_id", "allowed_model_ids", "allowed_tool_ids", "allowed_mcp_server_ids", "allow_sandbox", "allow_image_generation", "allow_tool_calling", "allow_drawing", "allow_mcp", "allow_skills", "allow_prompts", "allow_private_chat", "allow_ai_ppt", "allow_message_editing", "allow_knowledge_bases", "allow_file_upload", "member_monthly_credit_limit", "updated_by", "updated_at"},
		"workspace_announcements":         {"workspace_id", "config", "updated_by", "updated_at"},
		"site_notifications":              {"id", "title", "body", "enabled", "version", "created_at", "updated_at"},
		"site_notification_states":        {"user_id", "notification_id", "read_version", "dismissed_version"},
		"domain_users":                    {"user_id", "domain", "lock_override", "personal_data_prompt_dismissed", "workspace_membership_created"},
		"workspace_invites":               {"id", "workspace_id", "token", "email", "role", "expires_at", "max_uses", "used_count", "created_by", "purpose", "revoked_at", "created_at"},
		"workspaces":                      {"id", "name", "owner_id", "invite_token", "deleting", "created_at"},
		"workspace_kb_member_permissions": {"kb_id", "user_id", "can_add_files", "can_delete_content", "updated_at"},
		"redeem_codes":                    {"kind", "credits"},
		"redeem_redemptions":              {"credits"},
		"payment_channels":                {"environment"},
		"payment_orders":                  {"paid_amount_minor", "tax_amount_minor", "provider_amount_minor", "provider_currency", "conversion_rate", "environment", "provider_payment_id", "checkout_session_id", "checkout_url", "checkout_expires_at", "last_reconciled_at", "reconcile_error"},
		"oauth_providers":                 {"issuer_url", "jwks_url", "agent_id", "subject_namespace"},
		"registration_domains":            {"email_verification_required", "initial_group_id", "subscription_purchase_disabled"},
		"registration_domain_matches":     {"domain", "rule_domain"},
		"passkeys":                        {"authenticator_flags", "user_handle"},
	}
	columnChecks["models"] = append(columnChecks["models"], "protocol")
	for table, cols := range columnChecks {
		if _, err := db.Exec(fmt.Sprintf(`SELECT %s FROM %s WHERE 1=0`, strings.Join(cols, ", "), table)); err != nil {
			return fmt.Errorf("schema column check failed for %q (an additive migration may have silently failed): %w", table, err)
		}
	}
	// Preserve the historical combined skill/prompt creation switch when an
	// existing database first acquires the granular columns. The MCP creation
	// flag follows the same conservative ceiling because old rows had no way to
	// express a separate MCP capability. Usage switches default to enabled for
	// compatibility: they did not exist before this migration.
	if !workspaceMemberCreatePromptsExisted {
		if _, err := db.Exec(`UPDATE workspace_members
			SET can_create_prompts=CASE WHEN can_create_skills_prompts=1 THEN 1 ELSE 0 END`); err != nil {
			return fmt.Errorf("backfill workspace prompt-create permissions: %w", err)
		}
	}
	if !workspaceMemberCreateSkillsExisted {
		if _, err := db.Exec(`UPDATE workspace_members
			SET can_create_skills=CASE WHEN can_create_skills_prompts=1 THEN 1 ELSE 0 END`); err != nil {
			return fmt.Errorf("backfill workspace skill-create permissions: %w", err)
		}
	}
	if !workspaceMemberCreateMCPExisted {
		if _, err := db.Exec(`UPDATE workspace_members
			SET can_create_mcp=CASE WHEN can_create_skills_prompts=1 THEN 1 ELSE 0 END`); err != nil {
			return fmt.Errorf("backfill workspace MCP-create permissions: %w", err)
		}
	}
	// Legacy workspace policy rows used two independent switches. A merged tool
	// switch must never broaden either old restriction; drawing inherits the old
	// image-generation switch until an administrator explicitly edits it.
	if !workspacePolicyToolCallingExisted {
		if _, err := db.Exec(`UPDATE workspace_policies
			SET allow_tool_calling=CASE WHEN allow_sandbox=1 AND allow_image_generation=1 THEN 1 ELSE 0 END`); err != nil {
			return fmt.Errorf("backfill workspace tool-calling policy: %w", err)
		}
	}
	if !workspacePolicyDrawingExisted {
		if _, err := db.Exec(`UPDATE workspace_policies SET allow_drawing=CASE WHEN allow_image_generation=1 THEN 1 ELSE 0 END`); err != nil {
			return fmt.Errorf("backfill workspace drawing policy: %w", err)
		}
	}
	if err := EnableUsageStatsMirror(context.Background(), db); err != nil {
		return err
	}
	if _, err := BackfillUsageStats(context.Background(), db); err != nil {
		return err
	}
	if !paymentChannelEnvironmentExisted {
		if err := backfillPaymentEnvironments(db); err != nil {
			return fmt.Errorf("backfill payment environments: %w", err)
		}
	}
	// Older deployments stored either one settlement price or the still older
	// USD/CNY display pair. Only backfill when the monthly column itself was added
	// by this invocation. Column presence, rather than the settings marker, is the
	// safety boundary: deleting or losing the marker must never overwrite prices
	// that an administrator has already configured in the current columns.
	if !groupMonthlyPriceExisted && (legacyGroupPriceAmountMinor || legacyGroupPriceUSD || legacyGroupPriceCNY) {
		source := "CAST(ROUND(price_cny * 100) AS BIGINT)"
		if legacyGroupPriceAmountMinor {
			source = "CAST(price_amount_minor AS BIGINT)"
		} else if legacyGroupPriceUSD && legacyGroupPriceCNY {
			source = "CAST(ROUND((CASE WHEN price_usd <> 0 THEN price_usd ELSE price_cny END) * 100) AS BIGINT)"
		} else if legacyGroupPriceUSD {
			source = "CAST(ROUND(price_usd * 100) AS BIGINT)"
		}
		if _, err := db.Exec(`UPDATE user_groups SET monthly_price_amount_minor=` + source); err != nil {
			return fmt.Errorf("backfill user-group billing prices: %w", err)
		}
		if _, err := db.Exec(`INSERT INTO settings(key, value) VALUES('user_group_billing_prices_backfill_v2', '1') ON CONFLICT(key) DO NOTHING`); err != nil {
			return fmt.Errorf("mark user-group billing price backfill: %w", err)
		}
	}
	if err := MigrateLegacyCreditPackage(context.Background(), db); err != nil {
		return fmt.Errorf("migrate legacy permanent-credit package: %w", err)
	}
	if err := migrateCreditLedger(context.Background(), db); err != nil {
		return fmt.Errorf("migrate timed-credit ledger: %w", err)
	}
	if err := migrateDailyTokenQuotaLedger(context.Background(), db); err != nil {
		return fmt.Errorf("migrate daily-token quota ledger: %w", err)
	}
	if err := migrateOfficialToolDefinitions(db); err != nil {
		return fmt.Errorf("migrate official tool definitions: %w", err)
	}
	if err := migrateBuiltinToolPolicies(db); err != nil {
		return fmt.Errorf("migrate builtin tool policies: %w", err)
	}
	if err := migrateLegacyUserToolModeSettings(db); err != nil {
		return fmt.Errorf("migrate legacy user tool settings: %w", err)
	}
	// One-time backfill: accounts that exist only because of an OAuth login were
	// created with a random password they never chose, so mark them as
	// password-unset to force them through the set-password gate. Guarded by a
	// settings flag so it runs exactly once — re-running would re-prompt users
	// who have since set their own password.
	var pwBackfill string
	_ = db.QueryRow(`SELECT value FROM settings WHERE key='oauth_pwset_backfill_v1'`).Scan(&pwBackfill)
	if pwBackfill == "" {
		_, _ = db.Exec(`UPDATE users SET password_set=0 WHERE id IN (SELECT user_id FROM oauth_identities)`)
		_, _ = db.Exec(`INSERT INTO settings(key, value) VALUES('oauth_pwset_backfill_v1', '1') ON CONFLICT(key) DO NOTHING`)
	}
	// One-time backfill of messages.search_text for rows that predate the column,
	// so existing history is searchable. Keyset-paged, best-effort, runs once.
	var stBackfill string
	_ = db.QueryRow(`SELECT value FROM settings WHERE key='msg_search_text_backfill_v1'`).Scan(&stBackfill)
	if stBackfill == "" {
		backfillSearchText(db)
		_, _ = db.Exec(`INSERT INTO settings(key, value) VALUES('msg_search_text_backfill_v1', '1') ON CONFLICT(key) DO NOTHING`)
	}
	// Preserve legacy one-value message feedback by attributing it to the
	// conversation owner. New writes use message_feedback and keep the old column
	// only as a compatibility mirror for older clients.
	var feedbackBackfill string
	_ = db.QueryRow(`SELECT value FROM settings WHERE key=?`, messageFeedbackBackfillKey).Scan(&feedbackBackfill)
	if feedbackBackfill == "" {
		if _, err := BackfillLegacyMessageFeedback(context.Background(), db); err != nil {
			return err
		}
	}
	// One-time backfill: existing users predate admin-defined ordering, so
	// preserve the old default order (newest created first) as explicit slots.
	var userSortBackfill string
	_ = db.QueryRow(`SELECT value FROM settings WHERE key='user_sort_order_backfill_v1'`).Scan(&userSortBackfill)
	if userSortBackfill == "" {
		backfillUserSortOrder(db)
		_, _ = db.Exec(`INSERT INTO settings(key, value) VALUES('user_sort_order_backfill_v1', '1') ON CONFLICT(key) DO NOTHING`)
	}
	// One-time backfill: the welcome wizard is gated by users.settings.onboarded.
	// Accounts created before that flag existed are established users, so mark
	// them complete rather than showing first-login preferences on their next
	// refresh.
	var onboardBackfill string
	_ = db.QueryRow(`SELECT value FROM settings WHERE key='user_onboarded_backfill_v1'`).Scan(&onboardBackfill)
	if onboardBackfill == "" {
		backfillUserOnboarded(db)
		_, _ = db.Exec(`INSERT INTO settings(key, value) VALUES('user_onboarded_backfill_v1', '1') ON CONFLICT(key) DO NOTHING`)
	}
	return nil
}

// dropRetiredConnectorTables removes the account connector tables. Connectors
// now exist only in desktop work mode, installed on the computer. The personal
// MCP services members created through them stay in user_mcp_servers and keep
// working in chat; only the templates and the link rows go. The link table
// references the templates, so it is dropped first.
func dropRetiredConnectorTables(db *sql.DB) error {
	for _, table := range []string{"user_connectors", "mcp_connectors"} {
		if _, err := db.Exec(`DROP TABLE IF EXISTS ` + table); err != nil {
			return fmt.Errorf("drop %s: %w", table, err)
		}
	}
	return nil
}

func dropLegacyChunkEmbeddingColumn(db *sql.DB) error {
	exists, err := columnExists(db, "chunks", "embedding")
	if err != nil || !exists {
		return err
	}
	if usePostgres {
		_, err := db.Exec(`ALTER TABLE chunks DROP COLUMN IF EXISTS embedding`)
		return err
	}
	if _, err := db.Exec(`ALTER TABLE chunks DROP COLUMN embedding`); err == nil || isMissingColumnErr(err) {
		return nil
	}
	return rebuildSQLiteChunksWithoutEmbedding(db)
}

func columnExists(db *sql.DB, table, column string) (bool, error) {
	if _, err := db.Exec(fmt.Sprintf(`SELECT %s FROM %s WHERE 1=0`, column, table)); err != nil {
		if isMissingColumnErr(err) || isMissingTableErr(err) {
			return false, nil
		}
		return false, err
	}
	return true, nil
}

func rebuildSQLiteChunksWithoutEmbedding(db *sql.DB) error {
	tx, err := db.Begin()
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()

	// A fresh migration may already have created the embedded-vector table with
	// a foreign key to the legacy chunks table. No released version could have
	// populated it yet, so drop and recreate it around the legacy table rebuild
	// to keep the FK pointed at the final chunks table.
	if _, err := tx.Exec(`DROP TABLE IF EXISTS vector_points`); err != nil {
		return err
	}
	if _, err := tx.Exec(`ALTER TABLE chunks RENAME TO chunks__legacy_embedding`); err != nil {
		return err
	}
	for _, ddl := range []string{
		`DROP INDEX IF EXISTS idx_chunks_doc`,
		`DROP INDEX IF EXISTS idx_chunks_kb`,
		`DROP INDEX IF EXISTS idx_chunks_conv`,
		`CREATE TABLE chunks (
			id              TEXT PRIMARY KEY,
			document_id     TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
			kb_id           TEXT,
			conversation_id TEXT,
			seq             INTEGER NOT NULL,
			parent_id       TEXT,
			chunk_type      TEXT NOT NULL DEFAULT 'text',
			content         TEXT NOT NULL,
			image_ref       TEXT,
			meta            TEXT NOT NULL DEFAULT '{}',
			embedding_model TEXT NOT NULL DEFAULT ''
		)`,
		`INSERT INTO chunks(id, document_id, kb_id, conversation_id, seq, parent_id, chunk_type, content, image_ref, meta, embedding_model)
		 SELECT id, document_id, kb_id, conversation_id, seq, parent_id, COALESCE(NULLIF(chunk_type,''), 'text'), content, image_ref, COALESCE(meta, '{}'), COALESCE(embedding_model, '')
		 FROM chunks__legacy_embedding`,
		`DROP TABLE chunks__legacy_embedding`,
		`CREATE TABLE vector_points (
			chunk_id  TEXT NOT NULL REFERENCES chunks(id) ON DELETE CASCADE,
			dimension INTEGER NOT NULL CHECK (dimension > 0),
			embedding BLOB NOT NULL,
			PRIMARY KEY (chunk_id, dimension)
		)`,
		`CREATE INDEX IF NOT EXISTS idx_vector_points_dimension ON vector_points(dimension)`,
	} {
		if _, err := tx.Exec(ddl); err != nil {
			return err
		}
	}
	return tx.Commit()
}

type duplicateSkill struct {
	id     string
	keeper string
}

func dedupeSkillNames(db *sql.DB) error {
	rows, err := db.Query(`SELECT id, name, lower(trim(name)) FROM skills ORDER BY lower(trim(name)), sort_order, updated_at, id`)
	if err != nil {
		if isMissingTableErr(err) {
			return nil
		}
		return err
	}
	defer rows.Close()

	keepers := map[string]string{}
	duplicates := []duplicateSkill{}
	needsTrim := false
	for rows.Next() {
		var id, name, norm string
		if err := rows.Scan(&id, &name, &norm); err != nil {
			return err
		}
		if name != strings.TrimSpace(name) {
			needsTrim = true
		}
		if keeper := keepers[norm]; keeper != "" {
			duplicates = append(duplicates, duplicateSkill{id: id, keeper: keeper})
			continue
		}
		keepers[norm] = id
	}
	if err := rows.Err(); err != nil {
		return err
	}
	if !needsTrim && len(duplicates) == 0 {
		return nil
	}

	tx, err := db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback() //nolint:errcheck

	if needsTrim {
		if _, err := tx.Exec(`UPDATE skills SET name=trim(name)`); err != nil {
			return err
		}
	}

	mergeSQL := `INSERT OR IGNORE INTO model_skills(model_id, skill_id) SELECT model_id, ? FROM model_skills WHERE skill_id=?`
	if usePostgres {
		mergeSQL = `INSERT INTO model_skills(model_id, skill_id) SELECT model_id, ? FROM model_skills WHERE skill_id=? ON CONFLICT DO NOTHING`
	}
	for _, dup := range duplicates {
		if _, err := tx.Exec(mergeSQL, dup.keeper, dup.id); err != nil && !isMissingTableErr(err) {
			return err
		}
		if _, err := tx.Exec(`DELETE FROM model_skills WHERE skill_id=?`, dup.id); err != nil && !isMissingTableErr(err) {
			return err
		}
		if _, err := tx.Exec(`DELETE FROM skills WHERE id=?`, dup.id); err != nil {
			return err
		}
	}
	return tx.Commit()
}

type uniqueTextSpec struct {
	table     string
	idCol     string
	valueCol  string
	scopeCols []string
	fallback  string
}

type uniqueTextRow struct {
	id     string
	value  string
	scopes []string
}

func normalizeUniqueTextFields(db *sql.DB) error {
	specs := []uniqueTextSpec{
		{table: "channels", idCol: "id", valueCol: "name", fallback: "Untitled channel"},
		{table: "oauth_providers", idCol: "id", valueCol: "name", fallback: "Untitled provider"},
		{table: "user_groups", idCol: "id", valueCol: "name", fallback: "Untitled group"},
		{table: "model_tags", idCol: "id", valueCol: "name", fallback: "Untitled tag"},
		{table: "image_styles", idCol: "id", valueCol: "name", fallback: "Untitled style"},
		{table: "models", idCol: "id", valueCol: "request_id", scopeCols: []string{"channel_id"}, fallback: "untitled-model"},
		{table: "projects", idCol: "id", valueCol: "name", scopeCols: []string{"user_id"}, fallback: "Untitled project"},
		{table: "knowledge_bases", idCol: "id", valueCol: "name", scopeCols: []string{"user_id"}, fallback: "Untitled library"},
	}
	for _, spec := range specs {
		if err := normalizeUniqueTextField(db, spec); err != nil {
			return err
		}
	}
	return nil
}

func normalizeUniqueTextField(db *sql.DB, spec uniqueTextSpec) error {
	selectCols := []string{spec.idCol, spec.valueCol}
	for _, col := range spec.scopeCols {
		selectCols = append(selectCols, "COALESCE("+col+", '')")
	}
	orderParts := append([]string{}, spec.scopeCols...)
	orderParts = append(orderParts, "lower(trim("+spec.valueCol+"))", spec.idCol)
	rows, err := db.Query(fmt.Sprintf(
		`SELECT %s FROM %s ORDER BY %s`,
		strings.Join(selectCols, ", "), spec.table, strings.Join(orderParts, ", "),
	))
	if err != nil {
		if isMissingTableErr(err) || isMissingColumnErr(err) {
			return nil
		}
		return err
	}
	defer rows.Close()

	records := []uniqueTextRow{}
	for rows.Next() {
		var id, value string
		scopeVals := make([]string, len(spec.scopeCols))
		dest := make([]any, 0, 2+len(scopeVals))
		dest = append(dest, &id, &value)
		for i := range scopeVals {
			dest = append(dest, &scopeVals[i])
		}
		if err := rows.Scan(dest...); err != nil {
			return err
		}
		records = append(records, uniqueTextRow{id: id, value: value, scopes: scopeVals})
	}
	if err := rows.Err(); err != nil {
		return err
	}
	if len(records) == 0 {
		return nil
	}

	usedByScope := map[string]map[string]bool{}
	updates := map[string]string{}
	for _, row := range records {
		scopeKey := strings.Join(row.scopes, "\x00")
		if usedByScope[scopeKey] == nil {
			usedByScope[scopeKey] = map[string]bool{}
		}
		used := usedByScope[scopeKey]
		next := strings.TrimSpace(row.value)
		if next == "" || used[normalizeTextForUnique(next)] {
			base := next
			if base == "" {
				base = spec.fallback
			}
			next = uniqueTextCandidate(base, row.id, used)
		}
		used[normalizeTextForUnique(next)] = true
		if next != row.value {
			updates[row.id] = next
		}
	}
	if len(updates) == 0 {
		return nil
	}

	tx, err := db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback() //nolint:errcheck
	updateSQL := fmt.Sprintf(`UPDATE %s SET %s=? WHERE %s=?`, spec.table, spec.valueCol, spec.idCol)
	for id, next := range updates {
		if _, err := tx.Exec(updateSQL, next, id); err != nil {
			return err
		}
	}
	return tx.Commit()
}

func uniqueTextCandidate(base, id string, used map[string]bool) string {
	tail := shortIDForName(id)
	for i := 0; ; i++ {
		suffix := tail
		if i > 0 {
			suffix = fmt.Sprintf("%s-%d", tail, i+1)
		}
		candidate := strings.TrimSpace(fmt.Sprintf("%s (%s)", base, suffix))
		if !used[normalizeTextForUnique(candidate)] {
			return candidate
		}
	}
}

func shortIDForName(id string) string {
	id = strings.TrimSpace(id)
	if len(id) <= 8 {
		return id
	}
	return id[len(id)-8:]
}

func normalizeTextForUnique(s string) string {
	return strings.ToLower(strings.TrimSpace(s))
}

func isMissingTableErr(err error) bool {
	if err == nil {
		return false
	}
	low := strings.ToLower(err.Error())
	return strings.Contains(low, "no such table") ||
		strings.Contains(low, "does not exist") ||
		strings.Contains(low, "undefined_table") ||
		strings.Contains(low, "42p01")
}

func isMissingColumnErr(err error) bool {
	if err == nil {
		return false
	}
	low := strings.ToLower(err.Error())
	return strings.Contains(low, "no such column") ||
		strings.Contains(low, "undefined_column") ||
		strings.Contains(low, "42703")
}

// Seed installs the bootstrap admin user + default global settings. The system
// ships with NO mock provider — an admin must configure a real channel + model
// and set the default/task model before chat works.
func Seed(db *sql.DB, cfg config.Config) error {
	if err := seedBuiltinSkills(db); err != nil {
		return fmt.Errorf("seed builtin skills: %w", err)
	}
	// No admin is seeded from the environment. A brand-new deployment starts with
	// ZERO users; the first account is created through the first-run setup flow
	// (POST /api/setup) and becomes the admin (§ first-run setup).

	// Default global settings.
	for k, v := range map[string]string{
		"default_model_id":            `""`,
		"task_model_id":               `""`,
		"title_model_id":              `""`,
		"file_route_model_id":         `""`,
		"context_compaction_model_id": `""`,
		"tool_route_model_id":         `""`,
		"image_prompt_model_id":       `""`,
		"verify_model_id":             `""`,
		// §4.6 image outsourcing: the vision-capable model that reads attachments
		// for a text-only conversation model and returns structured text evidence.
		// Blank = feature off (a non-vision model still skips images).
		"vision_model_id": `""`,
		// §4.11-B RAG injection knobs (admin → Documents). A conversation doc at/below
		// rag_full_text_threshold (est. tokens) is injected in full; above it, it's
		// vectorised and only chunks are retrieved (rag_top_k of them, or — when
		// rag_dynamic_topk is on — every chunk with cosine sim ≥ rag_similarity_threshold).
		"rag_full_text_threshold":  `8000`,
		"rag_top_k":                `8`,
		"rag_dynamic_topk":         `false`,
		"rag_similarity_threshold": `0.5`,
		// Optional OpenAI-compatible reranking is configured independently from
		// chat/model channels and only participates in knowledge-base retrieval.
		"rag_rerank_enabled": `false`,
		"rag_rerank_api_url": `""`,
		"rag_rerank_api_key": `""`,
		"rag_rerank_model":   `""`,
		// §credits pre-flight: on a credit-charged turn, estimate the assembled
		// prompt's tokens before generating and refuse if the user can't afford it.
		"credit_preflight_enabled":           `true`,
		"keep_recent_rounds":                 `6`,
		"summary_max_tokens":                 `8192`,
		"compaction_request_max_tokens":      `32768`,
		"context_compaction_prompt":          `""`,
		"compaction_token_trigger":           `32000`,
		"compaction_token_cap":               `80000`,
		"compaction_token_target_percentage": `60`,
		"compaction_retention_percentage":    `40`,
		"compaction_enabled":                 `true`,
		"memory_enabled":                     `true`,
		"daily_message_limit":                fmt.Sprintf("%d", cfg.DailyMessages),
		"daily_image_limit":                  fmt.Sprintf("%d", cfg.DailyImages),
		"daily_token_limit":                  `0`,
		"max_concurrent_generations":         `3`,
		// Authentication policy. Defaults preserve the existing mixed login page
		// and mandatory first-password flow for accounts created through OAuth.
		"password_login_enabled":        `true`,
		"auth_entry_mode":               `"login_page"`,
		"auth_default_provider_id":      `""`,
		"oauth_initial_password_policy": `"required"`,
		"oauth_auto_provision_enabled":  `true`,
		"signup_open":                   `true`,
		"email_verification_required":   `false`,
		"email_domain_whitelist":        `""`,
		// Anti-abuse registration controls. register_ip_daily_limit caps how many
		// accounts one client IP may create per calendar day (0 = unlimited).
		// register_captcha_required gates signup behind the arithmetic captcha
		// (a text math question — no image/OCR).
		"register_ip_daily_limit":   `0`,
		"register_captcha_required": `false`,
		"login_captcha_required":    `false`,
		// Global credit conversion rate (§ credits): 1 USD of model cost = N
		// credits. Shared by every group; 0 disables credits platform-wide.
		"credits_per_usd":      `0`,
		AdminCreditChargingKey: `false`,
		// User-facing prices use one administrator-selected settlement currency.
		"settlement_currency": `"USD"`,
		"card_purchase_url":   `""`,
		"disabled_tools":      `[]`,
		"sandbox_base_url":    `""`,
		"sandbox_api_key":     `""`,
		// §4.5-F default sandbox archiving to the zero-dependency local backend so
		// a fresh deployment persists /workspace across the idle reaper with no
		// external object store. This is only meaningful because archives are keyed
		// by the conversation id (§4.5-C G2 fix), so restore survives session
		// recycle. Fail-safe: without SANDBOX_LOCAL_STORAGE_DIR mounted, `local` is
		// inert (reaped = gone). GC below bounds growth. Insert-if-absent, so an
		// admin who later picks s3/aliyun_oss (or "" to disable) is never overwritten.
		"storage_provider": `"local"`,
		// §4.5-A prune archived workspaces untouched for this many days so the
		// default-on local store can't grow without bound. An active conversation
		// re-archives (mtime bumps) each recycle, so only truly-abandoned ones age
		// out. 0 / "" = keep forever.
		"storage_archive_ttl_days": `30`,
		// §4.6 default image upload cap: 5 MB. Non-image files have no seeded cap
		// (blank uses the server default). Admins tune both in /admin/storage.
		// An explicit MAX_UPLOAD_BYTES still limits both.
		"max_image_upload_mb":   `5`,
		"moderation_keywords":   `[]`,
		"moderation_model_id":   `""`,
		"moderation_categories": `["politics","pornography","violence or gore","terrorism","illegal activity","hate speech","self-harm"]`,
		"moderation_message":    `"Your message was blocked by content moderation. Please rephrase and try again."`,
		"log_full_requests":     `false`,
		"log_errors_only":       `true`,
		"log_tool_errors_only":  `true`,
		"log_request_bodies":    `true`,
		// § announcement: a single global notice shown to users on load. title is
		// optional; image_url non-empty → image announcement (image left, text right).
		// remember_dismiss false → re-show every visit; updated_at doubles as the
		// dismiss version. require_read adds a five-second dismissal delay.
		"announcement": `{"enabled":false,"title":"","body":"","image_url":"","remember_dismiss":true,"require_read":false,"updated_at":0}`,
	} {
		if _, err := db.Exec(`INSERT INTO settings(key, value) VALUES(?, ?)
			ON CONFLICT(key) DO NOTHING`, k, v); err != nil {
			return fmt.Errorf("seed setting %s: %w", k, err)
		}
	}

	// Default "Free" membership group — always present. New users and any
	// legacy user without a group resolve to it (§ user groups).
	if _, err := db.Exec(`INSERT INTO user_groups(id, name, description, features, monthly_price_amount_minor, yearly_price_amount_minor, is_default, sort_order)
		VALUES('ug_free', 'Free', 'Default access tier.', '[]', 0, 0, 1, 0)
		ON CONFLICT(id) DO NOTHING`); err != nil {
		return fmt.Errorf("seed free group: %w", err)
	}
	// Backfill any user whose group no longer resolves (NULL/empty/dangling) to
	// the free group.
	if _, err := db.Exec(`UPDATE users SET group_id='ug_free'
		WHERE group_id IS NULL OR group_id='' OR group_id NOT IN (SELECT id FROM user_groups)`); err != nil {
		return fmt.Errorf("backfill user groups: %w", err)
	}
	return nil
}
