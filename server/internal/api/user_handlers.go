package api

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"

	"aivory/server/internal/envcfg"
	"aivory/server/internal/store"
)

// meHandler returns the authenticated user profile.
func meHandler(d Deps, w http.ResponseWriter, r *http.Request) {
	u := authUser(r)
	attachGroupInfo(d, r, u)
	writeJSON(w, 200, u)
}

// attachGroupInfo enriches a user payload with display + capability fields
// derived from its membership group: the group NAME (the tier label shown in the
// sidebar) and the feature flags (e.g. "research"), so the client gets both
// without a second round-trip. Best-effort; transient (never persisted).
func attachGroupInfo(d Deps, r *http.Request, u *store.User) {
	if u == nil {
		return
	}
	u.ToolModeDefault = effectiveDefaultToolMode(d.DB)
	access, accessErr := store.GetDomainAccess(r.Context(), d.DB, u.ID)
	u.SubscriptionPurchaseDisabled = accessErr != nil || (access != nil && access.SubscriptionPurchaseDisabled)
	// Keep the transient /me payload aligned with authorization. Legacy or
	// temporarily dangling group references use the permissive compatibility
	// policy instead of serializing an all-false Go zero value.
	u.Permissions = store.DefaultUserGroupPermissions()
	gid := u.GroupID
	if gid == "" {
		gid = store.DefaultGroupID
	}
	if g, err := store.GetUserGroup(r.Context(), d.DB, gid); err == nil && g != nil {
		u.GroupName = g.Name
		u.Permissions = g.Permissions
		var feats []string
		if json.Unmarshal(g.Features, &feats) == nil {
			u.Features = feats
		}
	}
	// Global memory master switch → lets the client show/hide the per-user toggle.
	u.MemoryAvailable = store.MemoryEnabledGlobal(d.DB) && u.Permissions.AllowMemory
	if policy, err := loadAuthPolicy(d); err == nil {
		u.PasswordLoginEnabled = policy.PasswordLoginEnabled
		u.OAuthInitialPasswordPolicy = policy.OAuthInitialPasswordPolicy
	}
}

type updateMeReq struct {
	Name  *string `json:"name"`
	Email *string `json:"email"`
}

// updateMeHandler updates the user's display fields.
func updateMeHandler(d Deps, w http.ResponseWriter, r *http.Request) {
	u := authUser(r)
	var req updateMeReq
	if err := decodeJSON(r, &req); err != nil {
		writeError(w, 400, errInvalidInput)
		return
	}
	name := u.Name
	if req.Name != nil {
		name = *req.Name
	}
	// Email is immutable for users (it's the account identity / login). Any
	// email in the request is ignored — only an admin can change it. This keeps
	// the current address regardless of what the client sends.
	upd, err := store.UpdateUserProfile(r.Context(), d.DB, u.ID, name, u.Email)
	if err != nil {
		writeError(w, 400, err)
		return
	}
	invalidateAuthUser(d, u.ID)
	writeJSON(w, 200, upd)
}

type changePasswordReq struct {
	Current string `json:"current_password"`
	New     string `json:"new_password"`
}

// changePasswordHandler verifies the current password and rotates the hash.
func changePasswordHandler(d Deps, w http.ResponseWriter, r *http.Request) {
	u := authUser(r)
	var req changePasswordReq
	if err := decodeJSON(r, &req); err != nil {
		writeError(w, 400, errInvalidInput)
		return
	}
	if err := validateNewPassword(req.New, minimumPasswordLength); err != nil {
		writeError(w, 400, err)
		return
	}
	hash, err := store.PasswordFor(r.Context(), d.DB, u.ID)
	if err != nil {
		writeError(w, 500, err)
		return
	}
	if !store.CheckPassword(hash, req.Current) {
		writeError(w, 401, errors.New("current password incorrect"))
		return
	}
	newHash, err := store.HashPassword(req.New)
	if err != nil {
		writeError(w, 500, err)
		return
	}
	if err := store.UpdateUserPasswordIfCurrent(r.Context(), d.DB, u.ID, hash, newHash); err != nil {
		if errors.Is(err, store.ErrPasswordChanged) {
			writeError(w, http.StatusUnauthorized, errors.New("current password incorrect"))
			return
		}
		writeError(w, 500, err)
		return
	}
	invalidateAuthUser(d, u.ID)
	clearCookie(w, "auth_token")
	clearCookie(w, "refresh_token")
	writeJSON(w, 200, map[string]bool{"ok": true})
}

type setPasswordReq struct {
	New string `json:"new_password"`
}

// setPasswordHandler sets the FIRST password for an account that has none
// (created via OAuth). It requires no current password — the user has one only
// if they logged in via a third-party provider. It refuses if a password is
// already set (those users must use changePasswordHandler, which verifies the
// current one) and does NOT clear cookies, so the user continues straight into
// the app (§ third-party login has no password).
func setPasswordHandler(d Deps, w http.ResponseWriter, r *http.Request) {
	u := authUser(r)
	policy, err := loadAuthPolicy(d)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err)
		return
	}
	if policy.OAuthInitialPasswordPolicy == oauthPasswordDisabled {
		writeError(w, http.StatusForbidden, errPasswordManagementDisabled)
		return
	}
	if u.HasPassword {
		writeError(w, 409, errors.New("password already set"))
		return
	}
	var req setPasswordReq
	if err := decodeJSON(r, &req); err != nil {
		writeError(w, 400, errInvalidInput)
		return
	}
	if err := validateNewPassword(req.New, minimumPasswordLength); err != nil {
		writeError(w, 400, err)
		return
	}
	newHash, err := store.HashPassword(req.New)
	if err != nil {
		writeError(w, 500, err)
		return
	}
	if err := store.SetInitialPassword(r.Context(), d.DB, u.ID, newHash); err != nil {
		if errors.Is(err, store.ErrPasswordAlreadySet) {
			writeError(w, http.StatusConflict, err)
			return
		}
		writeError(w, 500, err)
		return
	}
	invalidateAuthUser(d, u.ID)
	writeJSON(w, 200, map[string]bool{"ok": true})
}

// meSettingsHandler returns the user-level settings JSON.
func meSettingsHandler(_ Deps, w http.ResponseWriter, r *http.Request) {
	u := authUser(r)
	writeJSON(w, 200, json.RawMessage(u.Settings))
}

// settingsAllowlist is the exhaustive set of keys a user may write via PATCH
// /api/me/settings. Any key not in this map is silently stripped so that
// clients cannot inject arbitrary data into the settings blob (e.g. internal
// admin flags or future privilege-escalation vectors).
var settingsAllowlist = map[string]bool{
	"persona_custom":        true,
	"persona_nickname":      true,
	"persona_traits":        true,
	"response_length":       true,
	"accent_color":          true,
	"home_scene":            true,
	"font_family":           true,
	"image_model_id":        true,
	"default_model_id":      true,
	"memory_enabled":        true,
	"avatar_url":            true,
	"language":              true,
	"theme":                 true,
	"chat_width":            true,
	"sidebar_collapsed":     true,
	"code_theme":            true,
	"code_block_wrap":       true,
	"user_message_markdown": true,
	"reply_animation":       true,
	"onboarded":             true,
	// Default speech recognition: "model" (the administrator's server-side
	// service), "browser" (the browser's own engine) or "" (automatic).
	"speech_recognition": true,
	// Inline answer UI: "smart" (default) lets replies use interactive
	// components; "simple" keeps replies to plain Markdown.
	"answer_layout": true,
}

// updateMeSettingsHandler merges patch keys into settings.
// Only keys present in settingsAllowlist are accepted; all others are dropped
// before the merge so users cannot write arbitrary data into their settings blob.
func updateMeSettingsHandler(d Deps, w http.ResponseWriter, r *http.Request) {
	u := authUser(r)
	patch := map[string]any{}
	if err := decodeJSON(r, &patch); err != nil {
		writeError(w, 400, errInvalidInput)
		return
	}
	if value, exists := patch["code_block_wrap"]; exists {
		if _, valid := value.(bool); !valid {
			writeError(w, http.StatusBadRequest, errInvalidInput)
			return
		}
	}
	if value, exists := patch["reply_animation"]; exists {
		animation, valid := value.(string)
		if !valid || (animation != "paper-plane" && animation != "origami" && animation != "ink" && animation != "sprout" && animation != "orbit" && animation != "prism") {
			writeError(w, http.StatusBadRequest, errInvalidInput)
			return
		}
	}
	if value, exists := patch["answer_layout"]; exists {
		if value != "smart" && value != "simple" {
			writeError(w, http.StatusBadRequest, errInvalidInput)
			return
		}
	}
	if value, exists := patch["home_scene"]; exists {
		switch value {
		case "plain", "pottery", "vinyl", "observatory", "postroom", "bathysphere", "darkroom":
		default:
			writeError(w, http.StatusBadRequest, errInvalidInput)
			return
		}
	}
	// Strip keys that are not on the allowlist.
	for k := range patch {
		if !settingsAllowlist[k] {
			delete(patch, k)
		}
	}
	permissions, permissionErr := requestPermissions(d, r)
	if permissionErr != nil {
		writeError(w, http.StatusForbidden, errPermissionDenied)
		return
	}
	if !permissions.AllowMemory {
		delete(patch, "memory_enabled")
	}
	if !permissions.AllowDrawing {
		delete(patch, "image_model_id")
	}
	if value, ok := patch["speech_recognition"]; ok {
		if engine, isString := value.(string); !isString || (engine != "" && engine != "model" && engine != "browser") {
			delete(patch, "speech_recognition")
		}
	}
	upd, err := store.UpdateUserSettings(r.Context(), d.DB, u.ID, patch)
	if err != nil {
		if errors.Is(err, store.ErrAvatarUnavailable) {
			writeError(w, http.StatusBadRequest, err)
			return
		}
		writeError(w, 500, err)
		return
	}
	invalidateAuthUser(d, u.ID)
	if _, changed := patch["avatar_url"]; changed {
		sweepAvatarCleanup(context.WithoutCancel(r.Context()), d)
	}
	writeJSON(w, 200, json.RawMessage(upd.Settings))
}

// meUsageHandler returns the user's message-count over the last N days. Cost is
// deliberately NOT returned to users — only admins can view spend (/admin/usage).
func meUsageHandler(d Deps, w http.ResponseWriter, r *http.Request) {
	u := authUser(r)
	days := envcfg.Int("AIVORY_API_SELF_USAGE_LOOKBACK_WINDOW", 30)
	_, count, err := store.SumUsageByUser(r.Context(), d.DB, u.ID, days)
	if err != nil {
		writeError(w, 500, err)
		return
	}
	writeJSON(w, 200, map[string]any{"days": days, "messages": count})
}

// deleteMeHandler permanently deletes the authenticated user's account and all
// associated data — conversations, messages, memories, tokens, usage logs. The
// user must confirm by sending their password (password accounts) or an exact
// confirmation string (OAuth-only accounts that have no password).
func deleteMeHandler(d Deps, w http.ResponseWriter, r *http.Request) {
	u := authUser(r)
	var expectedPasswordHash []string
	var req struct {
		Password string `json:"password"`
		Confirm  string `json:"confirm"`
	}
	if err := decodeJSON(r, &req); err != nil {
		writeError(w, 400, errors.New("request body required"))
		return
	}
	if !u.HasPassword {
		// OAuth-only account: no password to check, require explicit confirmation.
		if req.Confirm != "DELETE MY ACCOUNT" {
			writeError(w, 400, errors.New("confirm field must be 'DELETE MY ACCOUNT'"))
			return
		}
	} else {
		// Password account: verify the current password.
		if req.Password == "" {
			writeError(w, 400, errors.New("password confirmation required"))
			return
		}
		hash, err := store.PasswordFor(r.Context(), d.DB, u.ID)
		if err != nil {
			writeError(w, 500, err)
			return
		}
		if !store.CheckPassword(hash, req.Password) {
			writeError(w, 401, errors.New("incorrect password"))
			return
		}
		expectedPasswordHash = []string{hash}
	}
	// Heavy cleanup (bulk SQL, vectors, disk) runs in a background job; this
	// request only locks the account out and returns. §async user delete.
	if _, err := startUserDeletionWithAudit(d, u.ID, u.Email, auditJobOrigin(r), expectedPasswordHash...); err != nil {
		if errors.Is(err, store.ErrPaymentOrdersPendingForUser) {
			writeError(w, http.StatusConflict, err)
			return
		}
		if errors.Is(err, store.ErrWorkspaceOwnership) || errors.Is(err, store.ErrWorkspaceOwnerDeleting) {
			writeError(w, http.StatusConflict, err)
			return
		}
		if errors.Is(err, store.ErrUserCredentialsChanged) {
			writeError(w, http.StatusUnauthorized, err)
			return
		}
		writeError(w, 500, err)
		return
	}
	clearCookie(w, "auth_token")
	clearCookie(w, "refresh_token")
	writeJSON(w, 202, map[string]any{"ok": true, "status": "deleting"})
}
