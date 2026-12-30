// Package api wires the HTTP API. The router is plain net/http with a tiny
// custom mux to keep the dependency surface small. Each handler module owns
// the endpoints for one feature area (auth, conversations, projects, files,
// kbs, admin, etc.).
package api

import (
	"context"
	"database/sql"
	"log"
	"log/slog"
	"net/http"
	"os"
	"path"
	"path/filepath"
	"runtime/debug"
	"strconv"
	"strings"
	"time"

	"aivory/server/internal/auth"
	"aivory/server/internal/cache"
	"aivory/server/internal/config"
	"aivory/server/internal/envcfg"
	"aivory/server/internal/llm"
	"aivory/server/internal/mail"
	"aivory/server/internal/pdfexport"
	"aivory/server/internal/queue"
	"aivory/server/internal/rag"
	"aivory/server/internal/store"
	"aivory/server/internal/tools"
)

// Deps is the dependency bundle passed to NewRouter.
type Deps struct {
	// RenderPDF prints a self-contained document; tests can inject a renderer.
	RenderPDF    func(context.Context, string) ([]byte, error)
	Config       config.Config
	DB           *sql.DB
	Cache        cache.Cache
	Queue        queue.Queue
	Auth         *auth.Service
	Mailer       mail.Sender
	Providers    *llm.Registry
	Tools        *tools.Registry
	RAG          *rag.Service
	Orchestrator *llm.Orchestrator
	Logger       *log.Logger
	// Passkeys is the WebAuthn ceremony service; nil fails passkey routes with
	// 503 (tests inject a fake, production wires NewPasskeyService).
	Passkeys PasskeyService
	// AppVersion is embedded by the container build and shown in the admin
	// update control. Development/test callers may leave it blank.
	AppVersion string
	// SystemUpdateHTTPClient is injectable for release/updater protocol tests.
	SystemUpdateHTTPClient *http.Client
	// UserMCPHTTPClient is an optional test injection. Production leaves it nil
	// and user MCP handlers construct the dial-time restricted netsafe client.
	UserMCPHTTPClient *http.Client
	// DocmeeHTTPClient is an optional test injection for the AI PPT token-minting
	// call. Production leaves it nil (§ docmee_handlers.go).
	DocmeeHTTPClient *http.Client
	// SkillImportHTTPClient is an optional test injection for the admin skill
	// import fetch. Production leaves it nil and skill import uses the
	// SSRF-hardened netsafe client (§ admin_skill_import.go).
	SkillImportHTTPClient *http.Client
	// WorkHTTPClient is an optional test injection for the work-mode relay's
	// upstream calls (§ work_relay.go).
	WorkHTTPClient *http.Client
}

// Env-overridable per-IP rate-limit budgets ("<N> per <window>") and the CORS
// preflight cache age. Defaults match the historical hardcoded values; each is
// tunable via the paired AIVORY_API_RATE_LIMIT_*_MAX / *_WINDOW variables (see
// docs/config-reference.md) without changing behaviour when unset.
var (
	rlRegisterMax    = envcfg.Int("AIVORY_API_RATE_LIMIT_REGISTER_MAX", 5)
	rlRegisterWindow = envcfg.Dur("AIVORY_API_RATE_LIMIT_REGISTER_WINDOW", 60*time.Second)

	rlLoginMax    = envcfg.Int("AIVORY_API_RATE_LIMIT_LOGIN_MAX", 10)
	rlLoginWindow = envcfg.Dur("AIVORY_API_RATE_LIMIT_LOGIN_WINDOW", 60*time.Second)

	rlLogin2faMax    = envcfg.Int("AIVORY_API_RATE_LIMIT_LOGIN_2FA_MAX", 10)
	rlLogin2faWindow = envcfg.Dur("AIVORY_API_RATE_LIMIT_LOGIN_2FA_WINDOW", 60*time.Second)

	// Passkey login attempts — same budget as 2FA verification (the assertion
	// is cryptographic, so brute-force pressure is even less feasible here).
	rlPasskeyMax    = envcfg.Int("AIVORY_API_RATE_LIMIT_PASSKEY_MAX", 10)
	rlPasskeyWindow = envcfg.Dur("AIVORY_API_RATE_LIMIT_PASSKEY_WINDOW", 60*time.Second)

	rlLogoutMax    = envcfg.Int("AIVORY_API_RATE_LIMIT_LOGOUT_MAX", 30)
	rlLogoutWindow = envcfg.Dur("AIVORY_API_RATE_LIMIT_LOGOUT_WINDOW", 60*time.Second)

	rlRefreshMax    = envcfg.Int("AIVORY_API_RATE_LIMIT_REFRESH_MAX", 30)
	rlRefreshWindow = envcfg.Dur("AIVORY_API_RATE_LIMIT_REFRESH_WINDOW", 60*time.Second)

	rlVerifyEmailMax    = envcfg.Int("AIVORY_API_RATE_LIMIT_VERIFY_EMAIL_MAX", 10)
	rlVerifyEmailWindow = envcfg.Dur("AIVORY_API_RATE_LIMIT_VERIFY_EMAIL_WINDOW", 5*60*time.Second)

	rlSendCodeMax    = envcfg.Int("AIVORY_API_RATE_LIMIT_SEND_CODE_MAX", 3)
	rlSendCodeWindow = envcfg.Dur("AIVORY_API_RATE_LIMIT_SEND_CODE_WINDOW", 60*time.Second)

	rlForgotPasswordMax    = envcfg.Int("AIVORY_API_RATE_LIMIT_FORGOT_PASSWORD_MAX", 5)
	rlForgotPasswordWindow = envcfg.Dur("AIVORY_API_RATE_LIMIT_FORGOT_PASSWORD_WINDOW", 15*60*time.Second)

	rlResetPasswordMax    = envcfg.Int("AIVORY_API_RATE_LIMIT_RESET_PASSWORD_MAX", 5)
	rlResetPasswordWindow = envcfg.Dur("AIVORY_API_RATE_LIMIT_RESET_PASSWORD_WINDOW", 60*time.Second)

	rlCaptchaIssueMax    = envcfg.Int("AIVORY_API_RATE_LIMIT_CAPTCHA_ISSUE_MAX", 20)
	rlCaptchaIssueWindow = envcfg.Dur("AIVORY_API_RATE_LIMIT_CAPTCHA_ISSUE_WINDOW", 60*time.Second)

	rlCaptchaVerifyMax    = envcfg.Int("AIVORY_API_RATE_LIMIT_CAPTCHA_VERIFY_MAX", 20)
	rlCaptchaVerifyWindow = envcfg.Dur("AIVORY_API_RATE_LIMIT_CAPTCHA_VERIFY_WINDOW", 60*time.Second)

	rlFirstRunSetupMax    = envcfg.Int("AIVORY_API_RATE_LIMIT_FIRST_RUN_SETUP_MAX", 10)
	rlFirstRunSetupWindow = envcfg.Dur("AIVORY_API_RATE_LIMIT_FIRST_RUN_SETUP_WINDOW", 60*time.Second)

	rlPublicSharedConversationMax    = envcfg.Int("AIVORY_API_RATE_LIMIT_PUBLIC_SHARED_CONVERSATION_MAX", 60)
	rlPublicSharedConversationWindow = envcfg.Dur("AIVORY_API_RATE_LIMIT_PUBLIC_SHARED_CONVERSATION_WINDOW", 60*time.Second)

	rlSharedAssetsMax    = envcfg.Int("AIVORY_API_RATE_LIMIT_SHARED_ASSETS_FILES_ARTIFACTS_MAX", 240)
	rlSharedAssetsWindow = envcfg.Dur("AIVORY_API_RATE_LIMIT_SHARED_ASSETS_FILES_ARTIFACTS_WINDOW", 60*time.Second)

	rlOauthMax    = envcfg.Int("AIVORY_API_RATE_LIMIT_OAUTH_START_CALLBACK_HANDOFF_MAX", 20)
	rlOauthWindow = envcfg.Dur("AIVORY_API_RATE_LIMIT_OAUTH_START_CALLBACK_HANDOFF_WINDOW", 60*time.Second)

	rlPasswordChangeMax    = envcfg.Int("AIVORY_API_RATE_LIMIT_PASSWORD_CHANGE_SET_MAX", 5)
	rlPasswordChangeWindow = envcfg.Dur("AIVORY_API_RATE_LIMIT_PASSWORD_CHANGE_SET_WINDOW", 60*time.Second)

	rlIdentityLinkStartMax    = envcfg.Int("AIVORY_API_RATE_LIMIT_IDENTITY_LINK_START_MAX", 20)
	rlIdentityLinkStartWindow = envcfg.Dur("AIVORY_API_RATE_LIMIT_IDENTITY_LINK_START_WINDOW", 60*time.Second)

	rl2faSetupMax    = envcfg.Int("AIVORY_API_RATE_LIMIT_2FA_SETUP_ENABLE_DISABLE_MAX", 10)
	rl2faSetupWindow = envcfg.Dur("AIVORY_API_RATE_LIMIT_2FA_SETUP_ENABLE_DISABLE_WINDOW", 5*60*time.Second)

	rlRedeemCodeMax    = envcfg.Int("AIVORY_API_RATE_LIMIT_REDEEM_CODE_MAX", 10)
	rlRedeemCodeWindow = envcfg.Dur("AIVORY_API_RATE_LIMIT_REDEEM_CODE_WINDOW", 60*time.Second)

	rlPaymentCheckoutMax    = envcfg.Int("AIVORY_API_RATE_LIMIT_PAYMENT_CHECKOUT_MAX", 15)
	rlPaymentCheckoutWindow = envcfg.Dur("AIVORY_API_RATE_LIMIT_PAYMENT_CHECKOUT_WINDOW", 60*time.Second)

	rlPaymentWebhookMax    = envcfg.Int("AIVORY_API_RATE_LIMIT_PAYMENT_WEBHOOK_MAX", 600)
	rlPaymentWebhookWindow = envcfg.Dur("AIVORY_API_RATE_LIMIT_PAYMENT_WEBHOOK_WINDOW", 60*time.Second)

	rlWorkspaceJoinMax    = envcfg.Int("AIVORY_API_RATE_LIMIT_WORKSPACE_JOIN_MAX", 30)
	rlWorkspaceJoinWindow = envcfg.Dur("AIVORY_API_RATE_LIMIT_WORKSPACE_JOIN_WINDOW", 60*time.Second)

	corsPreflightMaxAge = 600 * time.Second
)

// NewRouter returns the fully-wired http.Handler.
func NewRouter(d Deps) http.Handler {
	if d.RenderPDF == nil {
		d.RenderPDF = pdfexport.New().Render
	}
	// Async title generation persists after the request's chat SSE has finished.
	// Bridge its committed metadata updates into the same realtime stream used by
	// cross-device conversation changes; background work has no originating tab.
	if d.Orchestrator != nil {
		d.Orchestrator.SetConversationUpdatedHandler(func(userID, conversationID string) {
			publishUserEvent(d, nil, userID, "conversation.updated", conversationID)
		})
		// Automatic compaction normally happens after a response has started (or
		// from a queue worker), so it has no request-scoped SSE stream of its own.
		// Relay only its lifecycle to the user's realtime stream; manual /compact
		// returns synchronously and deliberately does not invoke this callback.
		d.Orchestrator.SetCompactionStatusHandler(func(userID, conversationID, operationID, status string) {
			switch status {
			case "started", "completed", "failed":
				publishCompactionEvent(d, userID, conversationID, operationID, status)
			}
		})
	}

	// Resume account deletions stranded in status='deleting' by a previous
	// process (§async user delete). Async: never delays startup.
	go resumeUserDeletions(d)

	mux := newMux()
	mux.auditDeps = &d

	// Public endpoints.
	// §8 brute-force defence: tight IP-scoped rate limit on auth surfaces.
	// 10 requests per IP per 60s — enough for retries on typos, not enough
	// to enumerate passwords / spam refresh.
	mux.handle("POST", "/api/auth/register", rateLimitedIP(d, "auth", rlRegisterMax, rlRegisterWindow, wrap(d, registerHandler)))
	mux.handle("POST", "/api/auth/login", rateLimitedIP(d, "auth", rlLoginMax, rlLoginWindow, wrap(d, loginHandler)))
	mux.handle("POST", "/api/auth/login/2fa", rateLimitedIP(d, "auth", rlLogin2faMax, rlLogin2faWindow, wrap(d, login2faHandler)))
	// Passkey (WebAuthn) passwordless login — public half of the ceremony.
	mux.handle("POST", "/api/auth/passkey/begin", rateLimitedIP(d, "auth", rlPasskeyMax, rlPasskeyWindow, wrap(d, passkeyLoginBeginHandler)))
	mux.handle("POST", "/api/auth/passkey/verify", rateLimitedIP(d, "auth", rlPasskeyMax, rlPasskeyWindow, wrap(d, passkeyLoginVerifyHandler)))
	mux.handle("POST", "/api/auth/logout", rateLimitedIP(d, "auth", rlLogoutMax, rlLogoutWindow, wrap(d, logoutHandler)))
	mux.handle("POST", "/api/auth/refresh", rateLimitedIP(d, "auth", rlRefreshMax, rlRefreshWindow, wrap(d, refreshHandler)))
	mux.handle("POST", "/api/auth/session", rateLimitedIP(d, "auth", rlRefreshMax, rlRefreshWindow, wrap(d, sessionHandler)))
	mux.handle("POST", "/api/auth/desktop/start", rateLimitedIP(d, "desktop-start", 10, time.Minute, wrap(d, desktopStartHandler)))
	mux.handle("POST", "/api/auth/desktop/token", rateLimitedIP(d, "desktop-token", 180, time.Minute, wrap(d, desktopTokenHandler)))
	mux.handle("GET", "/api/auth/desktop/authorize", requireAuth(d, desktopAuthorizationInfoHandler))
	mux.handle("POST", "/api/auth/desktop/authorize", requireAuth(d, desktopAuthorizeHandler))
	mux.handle("POST", "/api/auth/verify-email", rateLimitedIP(d, "verify-email", rlVerifyEmailMax, rlVerifyEmailWindow, wrap(d, verifyEmailHandler)))
	mux.handle("POST", "/api/auth/send-code", rateLimitedIP(d, "auth", rlSendCodeMax, rlSendCodeWindow, wrap(d, sendCodeHandler)))
	mux.handle("POST", "/api/auth/forgot-password", rateLimitedIP(d, "forgot-password", rlForgotPasswordMax, rlForgotPasswordWindow, wrap(d, forgotPasswordHandler)))
	mux.handle("POST", "/api/auth/reset-password", rateLimitedIP(d, "auth", rlResetPasswordMax, rlResetPasswordWindow, wrap(d, resetPasswordHandler)))
	mux.handle("GET", "/api/health", func(w http.ResponseWriter, _ *http.Request) {
		writeJSON(w, 200, map[string]any{"ok": true})
	})
	for _, method := range []string{"GET", "HEAD"} {
		mux.handle(method, "/api/public/recordings/:id/:name", rateLimitedIP(d, "recording_source", rlSharedAssetsMax, rlSharedAssetsWindow, wrap(d, recordingSourceHandler)))
	}
	mux.handle("GET", "/api/public/signup-open", wrap(d, signupOpenHandler))
	// Slider-puzzle captcha for registration. GET issues a challenge; POST /verify
	// checks a solution and returns a single-use pass token (immediate feedback).
	mux.handle("GET", "/api/public/captcha", rateLimitedIP(d, "auth", rlCaptchaIssueMax, rlCaptchaIssueWindow, wrap(d, captchaHandler)))
	mux.handle("POST", "/api/public/captcha/verify", rateLimitedIP(d, "auth", rlCaptchaVerifyMax, rlCaptchaVerifyWindow, wrap(d, captchaVerifyHandler)))
	// First-run setup (§ first-run setup): public probe + create-first-admin.
	mux.handle("GET", "/api/public/needs-setup", wrap(d, needsSetupHandler))
	mux.handle("POST", "/api/setup", rateLimitedIP(d, "auth", rlFirstRunSetupMax, rlFirstRunSetupWindow, wrap(d, setupHandler)))
	mux.handle("GET", "/api/public/oauth-providers", wrap(d, oauthProvidersPublicHandler))
	mux.handle("GET", "/api/public/auth-policy", wrap(d, publicAuthPolicyHandler))
	// Public operator contact + optional policy overrides. The handler exposes a
	// strict three-field DTO rather than the administrator settings map.
	mux.handle("GET", "/api/public/legal-config", wrap(d, legalConfigPublicHandler))
	mux.handle("GET", "/api/public/site-status", wrap(d, publicSiteStatus))
	maps := newMapService(envcfg.Str("AIVORY_MAP_GEOCODER_URL", "https://photon.komoot.io/api/"))
	mux.handle("GET", "/api/public/maps/config", wrap(d, publicMapConfig))
	mux.handle("GET", "/api/public/maps/geocode", rateLimitedIP(d, "map_geocode", 60, time.Minute, wrap(d, maps.geocode)))
	for _, suffix := range []string{"/v4/:service", "/v4/:service/:action", "/v3/:service/:action"} {
		mux.handle("GET", "/api/public/maps/_AMapService"+suffix, rateLimitedIP(d, "map_sdk", 300, time.Minute, wrap(d, maps.proxy)))
	}
	mux.handle("GET", "/api/public/desktop-update", wrap(d, desktopUpdatePublicHandler))
	mux.handle("GET", "/api/public/desktop-download", wrap(d, desktopDownloadPublicHandler))
	mux.handle("GET", "/api/notifications", requireAuth(d, listSiteNotifications))
	mux.handle("GET", "/api/notifications/:id", requireAuth(d, getSiteNotification))
	mux.handle("POST", "/api/notifications/:id/read", requireAuth(d, readSiteNotification))
	mux.handle("GET", "/api/admin/notifications", requireAdmin(d, listSiteNotificationsAdmin))
	mux.handle("GET", "/api/admin/notifications/:id", requireAdmin(d, getSiteNotificationAdmin))
	mux.handle("POST", "/api/admin/notifications", requireAdmin(d, saveSiteNotificationAdmin))
	mux.handle("PUT", "/api/admin/notifications/:id", requireAdmin(d, saveSiteNotificationAdmin))
	mux.handle("DELETE", "/api/admin/notifications/:id", requireAdmin(d, deleteSiteNotificationAdmin))
	// Membership tiers for the public landing page (§ user groups) — read-only,
	// marketing info (names / prices / features / allowances), no secrets.
	mux.handle("GET", "/api/public/user-groups", wrap(d, listUserGroupsPublic))
	// Permanent-credit packages are public pricing data. Only enabled, positive
	// offers are returned; administration uses the protected routes below.
	mux.handle("GET", "/api/credit-packages", wrap(d, listCreditPackagesPublic))
	// Provider notifications are anonymous by protocol and authenticated by the
	// channel-specific signature. GET is required by EPay-compatible gateways;
	// Stripe and Waffo use POST. Disabled channels still accept old-order events.
	mux.handle("GET", "/api/payments/webhooks/:channelId", rateLimitedIP(d, "payment-webhook", rlPaymentWebhookMax, rlPaymentWebhookWindow, wrap(d, paymentWebhookHandler)))
	mux.handle("POST", "/api/payments/webhooks/:channelId", rateLimitedIP(d, "payment-webhook", rlPaymentWebhookMax, rlPaymentWebhookWindow, wrap(d, paymentWebhookHandler)))
	// Public read-only conversation share (token in the path; no auth). Rate
	// limited (§D1) so the token space can't be swept even though it's now 192-bit.
	mux.handle("GET", "/api/public/shared/:token", rateLimitedIP(d, "share", rlPublicSharedConversationMax, rlPublicSharedConversationWindow, wrap(d, publicSharedHandler)))
	mux.handle("GET", "/api/public/html-previews/:token", rateLimitedIP(d, "html_preview", rlPublicSharedConversationMax, rlPublicSharedConversationWindow, wrap(d, publicHTMLPreviewShareHandler)))
	// Artifacts: a page loads its own stylesheets, scripts and assets, so the
	// files share the roomier asset bucket.
	mux.handle("GET", "/api/public/web-artifacts/:token", rateLimitedIP(d, "web_artifact", rlSharedAssetsMax, rlSharedAssetsWindow, wrap(d, publicWebArtifactRootHandler)))
	mux.handle("GET", "/api/public/web-artifacts/:token/*path", rateLimitedIP(d, "web_artifact", rlSharedAssetsMax, rlSharedAssetsWindow, wrap(d, publicWebArtifactFileHandler)))
	// Share-scoped assets: uploaded attachments + generated artifacts referenced
	// by the snapshot (the private /api/files|artifacts routes need the owner's
	// session, which share viewers don't have). Membership in the snapshot is the
	// access check; a separate, roomier rate bucket since one page load can pull
	// many images.
	mux.handle("GET", "/api/public/shared/:token/files/:id", rateLimitedIP(d, "share_asset", rlSharedAssetsMax, rlSharedAssetsWindow, wrap(d, publicSharedFileHandler)))
	mux.handle("GET", "/api/public/shared/:token/artifacts/:id", rateLimitedIP(d, "share_asset", rlSharedAssetsMax, rlSharedAssetsWindow, wrap(d, publicSharedArtifactHandler)))

	// OAuth / social login. /start is a top-level browser navigation; /callback
	// is hit by the provider redirect (GET) or Apple's form_post (POST).
	mux.handle("GET", "/api/auth/oauth/:id/start", rateLimitedIP(d, "auth", rlOauthMax, rlOauthWindow, wrap(d, oauthStartHandler)))
	mux.handle("GET", "/api/auth/oauth/:id/callback", rateLimitedIP(d, "auth", rlOauthMax, rlOauthWindow, wrap(d, oauthCallbackHandler)))
	mux.handle("POST", "/api/auth/oauth/:id/callback", rateLimitedIP(d, "auth", rlOauthMax, rlOauthWindow, wrap(d, oauthCallbackHandler)))
	// §cross-domain hand-off: redeems the one-time token minted by the canonical
	// callback and sets the session cookies on THIS (origin) domain.
	mux.handle("GET", "/api/auth/oauth/handoff", rateLimitedIP(d, "auth", rlOauthMax, rlOauthWindow, wrap(d, oauthHandoffHandler)))

	// Authenticated endpoints.
	// §23 realtime notify stream: one long-lived SSE connection per open tab;
	// pushes thin conversation-change events for multi-device live sync.
	mux.handle("GET", "/api/events", requireAuth(d, eventsStreamHandler))
	// § devices: desktop installs mirror their local work sessions for display
	// and accept relayed text while online. No agent runs on the server.
	mux.handle("GET", "/api/devices", requireAuth(d, listDevicesHandler))
	mux.handle("POST", "/api/devices/register", requireAuth(d, registerDeviceHandler))
	mux.handle("DELETE", "/api/devices/:id", requireAuth(d, deleteDeviceHandler))
	mux.handle("GET", "/api/devices/:id/connect", requireAuth(d, deviceConnectHandler))
	mux.handle("GET", "/api/devices/:id/sessions", requireAuth(d, listDeviceSessionsHandler))
	mux.handle("PUT", "/api/devices/:id/sessions", requireAuth(d, putDeviceSessionIndexHandler))
	mux.handle("GET", "/api/devices/:id/sessions/:sid", requireAuth(d, getDeviceSessionHandler))
	mux.handle("PUT", "/api/devices/:id/sessions/:sid", requireAuth(d, putDeviceSessionHandler))
	mux.handle("GET", "/api/devices/:id/sessions/:sid/live", requireAuth(d, getDeviceSessionLiveHandler))
	mux.handle("PUT", "/api/devices/:id/sessions/:sid/live", requireAuth(d, putDeviceSessionLiveHandler))
	mux.handle("POST", "/api/devices/:id/messages", requireAuth(d, sendDeviceMessageHandler))
	mux.handle("POST", "/api/devices/:id/commands/:cid/ack", requireAuth(d, ackDeviceCommandHandler))
	mux.handle("GET", "/api/me", requireAuth(d, meHandler))
	mux.handle("PATCH", "/api/me", requireAuth(d, updateMeHandler))
	mux.handle("DELETE", "/api/me", requireAuth(d, deleteMeHandler))
	// Password-change and 2FA endpoints are sensitive: rate-limit to slow
	// credential-stuffing attacks even when the attacker holds a valid session.
	// Per-IP window (not per-user) so a compromised token on a shared IP still
	// gets throttled.
	mux.handle("PATCH", "/api/me/password", rateLimitedIP(d, "password-change", rlPasswordChangeMax, rlPasswordChangeWindow, requireAuth(d, changePasswordHandler)))
	mux.handle("POST", "/api/me/password/set", rateLimitedIP(d, "password-change", rlPasswordChangeMax, rlPasswordChangeWindow, requireAuth(d, setPasswordHandler)))
	// User avatars are validated by the same image boundary as model icons, then
	// uploaded directly by the API to the configured local/S3/Aliyun backend.
	mux.handle("POST", "/api/me/avatar", requireAuth(d, uploadAvatar))
	mux.handle("GET", "/api/me/usage", requireAuth(d, meUsageHandler))
	mux.handle("GET", "/api/me/credits", requireAuth(d, meCreditsHandler))
	mux.handle("GET", "/api/me/usage/daily", requireAuth(d, meDailyUsageHandler))
	mux.handle("GET", "/api/me/usage/records", requireAuth(d, meUsageRecordsHandler))
	mux.handle("POST", "/api/me/checkin", requireAuth(d, claimDailyCheckinHandler))
	mux.handle("GET", "/api/me/checkin/history", requireAuth(d, meCheckinHistoryHandler))
	mux.handle("POST", "/api/me/credit-adjustments/claim", requireAuth(d, claimCreditAdjustmentNotificationHandler))
	mux.handle("GET", "/api/me/settings", requireAuth(d, meSettingsHandler))
	mux.handle("PATCH", "/api/me/settings", requireAuth(d, updateMeSettingsHandler))
	mux.handle("GET", "/api/me/upload-policy", requireAuth(d, meUploadPolicyHandler))
	// §identity linking — bind/list/unbind third-party accounts on the current
	// user. Link-start is authenticated (it stashes the caller in the OAuth
	// state); the callback reuses the shared public /api/auth/oauth/:id/callback.
	mux.handle("GET", "/api/me/identities", requireAuth(d, listIdentitiesHandler))
	mux.handle("DELETE", "/api/me/identities", requireAuth(d, unlinkIdentityHandler))
	mux.handle("POST", "/api/me/identities/:id/link", rateLimitedIP(d, "auth", rlIdentityLinkStartMax, rlIdentityLinkStartWindow, requireAuth(d, oauthLinkStartHandler)))
	mux.handle("GET", "/api/announcement", requireAuth(d, announcementHandler))
	mux.handle("POST", "/api/me/2fa/setup", rateLimitedIP(d, "2fa", rl2faSetupMax, rl2faSetupWindow, requireAuth(d, twofaSetupHandler)))
	mux.handle("POST", "/api/me/2fa/enable", rateLimitedIP(d, "2fa", rl2faSetupMax, rl2faSetupWindow, requireAuth(d, twofaEnableHandler)))
	mux.handle("POST", "/api/me/2fa/disable", rateLimitedIP(d, "2fa", rl2faSetupMax, rl2faSetupWindow, requireAuth(d, twofaDisableHandler)))
	// Passkey device self-management (mirrors the 2FA setup/enable/disable trio).
	mux.handle("GET", "/api/me/passkeys", requireAuth(d, passkeyListHandler))
	mux.handle("POST", "/api/me/passkeys/begin", rateLimitedIP(d, "2fa", rl2faSetupMax, rl2faSetupWindow, requireAuth(d, passkeyRegisterBeginHandler)))
	mux.handle("POST", "/api/me/passkeys/finish", rateLimitedIP(d, "2fa", rl2faSetupMax, rl2faSetupWindow, requireAuth(d, passkeyRegisterFinishHandler)))
	mux.handle("DELETE", "/api/me/passkeys/:id", rateLimitedIP(d, "2fa", rl2faSetupMax, rl2faSetupWindow, requireAuth(d, passkeyDeleteHandler)))
	mux.handle("GET", "/api/me/domain-data", requireAuth(d, domainPersonalDataStatusHandler))
	mux.handle("POST", "/api/me/domain-data/dismiss", requireAuth(d, dismissDomainPersonalDataHandler))
	mux.handle("POST", "/api/me/domain-data/migrate", requireAuth(d, migrateDomainPersonalDataHandler))
	mux.handle("GET", "/api/me/domain-data/conversations", requireAuth(d, listDomainPersonalConversationsHandler))
	mux.handle("GET", "/api/me/domain-data/conversations/:id/messages", requireAuth(d, listDomainPersonalConversationMessagesHandler))
	mux.handle("GET", "/api/me/memories", requireAuth(d, requireMemoryHandler(listMemoriesHandler)))
	mux.handle("POST", "/api/me/memories", requireAuth(d, requireMemoryHandler(createMemoryHandler)))
	mux.handle("PATCH", "/api/me/memories/:id", requireAuth(d, requireMemoryHandler(updateMemoryHandler)))
	mux.handle("DELETE", "/api/me/memories/:id", requireAuth(d, requireMemoryHandler(deleteMemoryHandler)))
	// Redeem a code → grants the user a configured user-group for a configured
	// duration (§ redeem codes). Tight rate limit so a stolen code can't be
	// brute-force-typed by an attacker who knows the alphabet.
	mux.handle("POST", "/api/me/redeem", rateLimitedIP(d, "redeem", rlRedeemCodeMax, rlRedeemCodeWindow, requireAuth(d, redeemCodeHandler)))
	// Active sessions (§ account → active sessions). The current family is taken
	// from the validated access-token sid (with the refresh cookie as fallback),
	// so browser and Bearer clients get the same revoke semantics.
	mux.handle("GET", "/api/auth/sessions", requireAuth(d, listSessionsHandler))
	mux.handle("POST", "/api/auth/sessions/revoke-others", requireAuth(d, revokeOtherSessionsHandler))
	mux.handle("POST", "/api/auth/sessions/:jti/revoke", requireAuth(d, revokeSessionHandler))

	mux.handle("GET", "/api/models", requireAuth(d, listModelsHandler))
	mux.handle("POST", "/api/html-previews", requireAuth(d, createHTMLPreviewShareHandler))
	mux.handle("GET", "/api/html-previews", requireAuth(d, listUserHTMLPreviewShares))
	mux.handle("DELETE", "/api/html-previews/:id", requireAuth(d, deleteUserHTMLPreviewShare))
	mux.handle("POST", "/api/web-artifacts", requireAuth(d, createWebArtifactHandler))
	mux.handle("GET", "/api/web-artifacts", requireAuth(d, listMyWebArtifactsHandler))
	mux.handle("DELETE", "/api/web-artifacts/:id", requireAuth(d, deleteMyWebArtifactHandler))
	mux.handle("GET", "/api/conversation-shares", requireAuth(d, listUserConversationShares))
	mux.handle("DELETE", "/api/conversation-shares/:id", requireAuth(d, deleteUserConversationShare))
	mux.handle("GET", "/api/tools", requireAuth(d, listSelectableToolsHandler))
	mux.handle("GET", "/api/image-models", requireAuth(d, listImageModelsHandler))
	mux.handle("GET", "/api/skills", requireAuth(d, listSkillsPublicHandler))
	// User skill/prompt library. The catalog exposes display metadata only;
	// copying an item creates an independent user-owned row.
	mux.handle("GET", "/api/library/catalog", requireAuth(d, listLibraryCatalogHandler))
	mux.handle("GET", "/api/me/skill-commands", requireAuth(d, listSkillCommandsHandler))
	mux.handle("GET", "/api/me/skills", requireAuth(d, listMySkillsHandler))
	mux.handle("POST", "/api/me/skills", requireAuth(d, createMySkillHandler))
	mux.handle("POST", "/api/me/skills/from-catalog", requireAuth(d, copySkillFromCatalogHandler))
	mux.handle("PATCH", "/api/me/skills/:id", requireAuth(d, updateMySkillHandler))
	mux.handle("DELETE", "/api/me/skills/:id", requireAuth(d, deleteMySkillHandler))
	mux.handle("GET", "/api/me/prompts", requireAuth(d, listMyPromptsHandler))
	mux.handle("POST", "/api/me/prompts", requireAuth(d, createMyPromptHandler))
	mux.handle("POST", "/api/me/prompts/from-catalog", requireAuth(d, copyPromptFromCatalogHandler))
	mux.handle("PATCH", "/api/me/prompts/:id", requireAuth(d, updateMyPromptHandler))
	mux.handle("DELETE", "/api/me/prompts/:id", requireAuth(d, deleteMyPromptHandler))
	// User MCP servers (§ resource library): personal + workspace-shared
	// Streamable-HTTP endpoints with the same scoping rules as skills/prompts.
	mux.handle("GET", "/api/me/mcps", requireAuth(d, listMyMCPServersHandler))
	mux.handle("POST", "/api/me/mcps", requireAuth(d, createMyMCPServerHandler))
	mux.handle("PATCH", "/api/me/mcps/:id", requireAuth(d, updateMyMCPServerHandler))
	mux.handle("DELETE", "/api/me/mcps/:id", requireAuth(d, deleteMyMCPServerHandler))
	mux.handle("POST", "/api/me/mcps/:id/test", requireAuth(d, testMyMCPServerHandler))
	mux.handle("POST", "/api/me/mcps/:id/sync", requireAuth(d, syncMyMCPServerHandler))
	mux.handle("GET", "/api/work/tools", requireAuth(d, listWorkToolsHandler))
	mux.handle("POST", "/api/work/title", requireAuth(d, workTitleHandler))
	// Work-mode account models: the member catalog, relay keys and usage.
	mux.handle("GET", "/api/work/models", requireAuth(d, listWorkModelsHandler))
	mux.handle("POST", "/api/work/key", requireAuth(d, issueWorkKeyHandler))
	mux.handle("GET", "/api/me/work-usage", requireAuth(d, myWorkUsageHandler))
	// The relay requires its own session-bound credential and a one-time
	// signature from the associated desktop key.
	mux.handle("POST", "/api/work/v1/chat/completions", wrap(d, workRelayHandler(workEndpointChat)))
	mux.handle("POST", "/api/work/v1/responses", wrap(d, workRelayHandler(workEndpointResponses)))
	mux.handle("POST", "/api/work/v1/messages", wrap(d, workRelayHandler(workEndpointMessages)))
	mux.handle("POST", "/api/work/v1beta/models/:operation", wrap(d, workRelayHandler(workEndpointGemini)))
	mux.handle("POST", "/api/work/images", requireAuth(d, workGenerateImageHandler))
	mux.handle("GET", "/api/model-tags", requireAuth(d, listModelTagsPublic))
	// §4.20 Image styles — enabled catalog for the composer style picker (hidden
	// prompt stripped). Image generation itself reuses the chat message endpoint.
	mux.handle("GET", "/api/image/styles", requireAuth(d, listImageStylesPublic))
	// §4.20 the signed-in user's own generated-image gallery.
	mux.handle("GET", "/api/me/images", requireAuth(d, listMyImages))
	// § AI PPT (Docmee): the browser never sees the Docmee API key or touches the
	// credit ledger. Every call below is served by our own handlers, which proxy
	// the vendor API, bill the ledger and mirror the rendered file.
	mux.handle("GET", "/api/me/ppt/config", requireAuth(d, meDocmeeConfigHandler))
	// § AI PPT API mode (self-built UI): every Docmee call happens server-side, so
	// the vendor token never reaches the browser and decks/files live in our own
	// database and storage.
	mux.handle("GET", "/api/me/ppt/options", requireAuth(d, aiPPTAuthorized(d, meAiPPTOptionsHandler)))
	mux.handle("GET", "/api/me/ppt/templates", requireAuth(d, aiPPTAuthorized(d, meAiPPTTemplatesHandler)))
	mux.handle("POST", "/api/me/ppt/templates", requireAuth(d, aiPPTAuthorized(d, meAiPPTTemplateUploadHandler)))
	mux.handle("POST", "/api/me/ppt/templates/:id/rename", requireAuth(d, aiPPTAuthorized(d, meAiPPTTemplateRenameHandler)))
	mux.handle("DELETE", "/api/me/ppt/templates/:id", requireAuth(d, aiPPTAuthorized(d, meAiPPTTemplateDeleteHandler)))
	mux.handle("GET", "/api/me/ppt/resource", requireAuth(d, aiPPTAuthorized(d, meAiPPTResourceHandler)))
	// Web images that refuse cross-origin embedding (search results, answer images)
	// are retried through the server; see meImageProxyHandler.
	mux.handle("GET", "/api/me/image-proxy", requireAuth(d, meImageProxyHandler))
	mux.handle("POST", "/api/me/ppt/tasks", requireAuth(d, aiPPTAuthorized(d, meAiPPTCreateTaskHandler)))
	mux.handle("GET", "/api/me/ppt/decks", requireAuth(d, aiPPTAuthorized(d, meAiPPTDecksHandler)))
	mux.handle("GET", "/api/me/ppt/decks/:id", requireAuth(d, aiPPTAuthorized(d, meAiPPTDeckHandler)))
	mux.handle("DELETE", "/api/me/ppt/decks/:id", requireAuth(d, aiPPTAuthorized(d, meAiPPTDeckHandler)))
	mux.handle("POST", "/api/me/ppt/decks/:id/outline", requireAuth(d, aiPPTAuthorized(d, meAiPPTOutlineHandler)))
	mux.handle("POST", "/api/me/ppt/decks/:id/pptx", requireAuth(d, aiPPTAuthorized(d, meAiPPTGenerateHandler)))
	mux.handle("POST", "/api/me/ppt/decks/:id/template", requireAuth(d, aiPPTAuthorized(d, meAiPPTDeckTemplateHandler)))
	mux.handle("POST", "/api/me/ppt/decks/:id/rename", requireAuth(d, aiPPTAuthorized(d, meAiPPTDeckRenameHandler)))
	mux.handle("GET", "/api/me/ppt/decks/:id/editor", requireAuth(d, aiPPTAuthorized(d, meAiPPTDeckEditorHandler)))
	mux.handle("POST", "/api/me/ppt/decks/:id/refresh-file", requireAuth(d, aiPPTAuthorized(d, meAiPPTDeckRefreshFileHandler)))
	mux.handle("GET", "/api/user-groups", requireAuth(d, listUserGroupsPublic))
	mux.handle("GET", "/api/payment-methods", requireAuth(d, listPaymentMethodsPublic))
	mux.handle("POST", "/api/payments/checkout", rateLimitedIP(d, "payment-checkout", rlPaymentCheckoutMax, rlPaymentCheckoutWindow, requireAuth(d, createPaymentCheckoutHandler)))
	mux.handle("GET", "/api/payments/orders", requireAuth(d, listPaymentOrdersForUserHandler))
	mux.handle("GET", "/api/payments/orders/:id", requireAuth(d, getPaymentOrderHandler))
	mux.handle("POST", "/api/payments/orders/:id/resume", rateLimitedIP(d, "payment-resume", rlPaymentCheckoutMax, rlPaymentCheckoutWindow, requireAuth(d, resumePaymentOrderHandler)))
	voicePermission := func(p store.UserGroupPermissions) bool { return p.AllowVoiceTranscription }
	mux.handle("POST", "/api/audio/transcriptions", requireAuth(d, requireCapabilityHandler(errVoiceGroupPermission, voicePermission, transcribeAudioHandler)))
	// Which STT provider is active (gpt = record-then-transcribe, volcano = live
	// streaming), so the composer picks the right mic flow.
	mux.handle("GET", "/api/audio/capabilities", requireAuth(d, requireCapabilityHandler(errVoiceGroupPermission, voicePermission, audioCapabilitiesHandler)))
	// Live Volcano (火山引擎 豆包) ASR relay: browser streams 16 kHz PCM over this
	// WebSocket, we proxy it to Volcano and stream transcripts back.
	mux.handle("GET", "/api/audio/stream", requireAuth(d, requireCapabilityHandler(errVoiceGroupPermission, voicePermission, audioStreamHandler)))

	// Workspaces (§workspaces) — collaborative spaces. Join is invite-link-only;
	// the token resolver + join are rate-limited per IP (uniform 404 on unknown
	// tokens) so the 192-bit token space can't be swept.
	mux.handle("GET", "/api/workspaces", requireAuth(d, listWorkspacesHandler))
	mux.handle("POST", "/api/workspaces", requireAuth(d, createWorkspaceHandler))
	mux.handle("DELETE", "/api/workspaces/:id", requireAuth(d, deleteWorkspaceHandler))
	mux.handle("PATCH", "/api/workspaces/:id/profile", requireAuth(d, updateWorkspaceProfileHandler))
	mux.handle("POST", "/api/workspaces/:id/icon", requireAuth(d, uploadWorkspaceIconHandler))
	mux.handle("GET", "/api/workspaces/:id/members", requireAuth(d, workspaceMembersHandler))
	mux.handle("PATCH", "/api/workspaces/:id/members/:uid/permissions", requireAuth(d, updateWorkspaceMemberPermissionsHandler))
	mux.handle("PATCH", "/api/workspaces/:id/members/:uid/role", requireAuth(d, updateWorkspaceMemberRoleHandler))
	mux.handle("DELETE", "/api/workspaces/:id/members/:uid", requireAuth(d, kickWorkspaceMemberHandler))
	mux.handle("POST", "/api/workspaces/:id/leave", requireAuth(d, leaveWorkspaceHandler))
	mux.handle("POST", "/api/workspaces/:id/invite/rotate", requireAuth(d, rotateWorkspaceInviteHandler))
	mux.handle("GET", "/api/workspaces/:id/invites", requireAuth(d, listWorkspaceInvitesHandler))
	mux.handle("POST", "/api/workspaces/:id/invites", requireAuth(d, createWorkspaceInviteHandler))
	mux.handle("DELETE", "/api/workspaces/:id/invites/:inviteId", requireAuth(d, revokeWorkspaceInviteHandler))
	mux.handle("POST", "/api/workspaces/:id/transfer", requireAuth(d, transferWorkspaceOwnershipHandler))
	mux.handle("GET", "/api/workspaces/:id/policy", requireAuth(d, getWorkspacePolicyHandler))
	mux.handle("GET", "/api/workspaces/:id/announcement", requireAuth(d, workspaceAnnouncementHandler))
	mux.handle("PATCH", "/api/workspaces/:id/announcement", requireAuth(d, updateWorkspaceAnnouncementHandler))
	mux.handle("POST", "/api/workspaces/:id/announcement/image", requireAuth(d, uploadWorkspaceAnnouncementImageHandler))
	mux.handle("GET", "/api/workspaces/:id/policy/models", requireAuth(d, listWorkspacePolicyModelsHandler))
	mux.handle("PATCH", "/api/workspaces/:id/policy", requireAuth(d, updateWorkspacePolicyHandler))
	mux.handle("GET", "/api/workspaces/:id/usage", requireAuth(d, workspaceUsageHandler))
	mux.handle("GET", "/api/workspaces/:id/audit", requireAuth(d, workspaceAuditLogHandler))
	mux.handle("GET", "/api/workspaces/join/:token", rateLimitedIP(d, "ws_join", rlWorkspaceJoinMax, rlWorkspaceJoinWindow, requireAuth(d, workspaceInviteInfoHandler)))
	mux.handle("POST", "/api/workspaces/join/:token", rateLimitedIP(d, "ws_join", rlWorkspaceJoinMax, rlWorkspaceJoinWindow, requireAuth(d, joinWorkspaceHandler)))

	mux.handle("GET", "/api/projects", requireAuth(d, listProjectsHandler))
	mux.handle("POST", "/api/projects", requireAuth(d, createProjectHandler))
	mux.handle("GET", "/api/projects/:id", requireAuth(d, getProjectHandler))
	mux.handle("PATCH", "/api/projects/:id", requireAuth(d, updateProjectHandler))
	mux.handle("DELETE", "/api/projects/:id", requireAuth(d, deleteProjectHandler))
	mux.handle("GET", "/api/projects/:id/documents", requireAuth(d, requireKnowledgeBaseHandler(listProjectDocsHandler)))
	mux.handle("POST", "/api/projects/:id/documents", requireAuth(d, requireKnowledgeBaseHandler(requireCapabilityHandler(errFileUploadGroupPermission, func(p store.UserGroupPermissions) bool { return p.AllowFileUpload }, uploadProjectDocHandler))))
	mux.handle("DELETE", "/api/projects/:id/documents/:docId", requireAuth(d, requireKnowledgeBaseHandler(deleteProjectDocHandler)))
	mux.handle("PATCH", "/api/projects/:id/documents/:docId", requireAuth(d, requireKnowledgeBaseHandler(renameProjectDocHandler)))

	mux.handle("GET", "/api/search", requireAuth(d, searchHandler))
	mux.handle("GET", "/api/conversations", requireAuth(d, listConversationsHandler))
	mux.handle("POST", "/api/conversations", requireAuth(d, createConversationHandler))
	mux.handle("POST", "/api/conversations/draft-scope", requireAuth(d, switchConversationDraftScopeHandler))
	mux.handle("DELETE", "/api/conversations", requireAuth(d, clearAllConversationsHandler))
	mux.handle("POST", "/api/conversations/archive-all", requireAuth(d, archiveAllConversationsHandler))
	mux.handle("POST", "/api/conversations/import", requireAuth(d, importConversationsHandler))
	mux.handle("GET", "/api/conversations/:id", requireAuth(d, getConversationHandler))
	mux.handle("PATCH", "/api/conversations/:id", requireAuth(d, updateConversationHandler))
	mux.handle("POST", "/api/conversations/:id/reorder", requireAuth(d, reorderConversationHandler))
	mux.handle("DELETE", "/api/conversations/:id", requireAuth(d, deleteConversationHandler))
	mux.handle("POST", "/api/conversations/:id/compact", requireAuth(d, compactConversationHandler))
	mux.handle("GET", "/api/conversations/:id/messages", requireAuth(d, listMessagesHandler))
	mux.handle("POST", "/api/conversations/:id/messages", requireAuth(d, postMessageHandler))
	mux.handle("POST", "/api/private-chat", rateLimitedIP(d, "private-chat", 30, time.Minute, requireAuth(d, privateChatHandler)))
	mux.handle("GET", "/api/conversations/:id/messages/:msgId/stream", requireAuth(d, streamMessageHandler))
	mux.handle("PATCH", "/api/conversations/:id/messages/:msgId", requireAuth(d, editMessageHandler))
	mux.handle("DELETE", "/api/conversations/:id/messages/:msgId", requireAuth(d, deleteMessageHandler))
	mux.handle("POST", "/api/conversations/:id/messages/:msgId/feedback", requireAuth(d, feedbackMessageHandler))
	mux.handle("POST", "/api/user-feedback", requireAuth(d, createUserFeedbackHandler))
	mux.handle("POST", "/api/conversations/:id/stop", requireAuth(d, stopHandler))
	mux.handle("POST", "/api/conversations/:id/regenerate", requireAuth(d, regenerateHandler))
	mux.handle("PATCH", "/api/conversations/:id/active-leaf", requireAuth(d, setActiveLeafHandler))
	mux.handle("POST", "/api/conversations/:id/fork", requireAuth(d, forkConversationHandler))
	mux.handle("GET", "/api/conversations/:id/inline-threads", requireAuth(d, listInlineThreadsHandler))
	mux.handle("POST", "/api/conversations/:id/inline-threads", requireAuth(d, createInlineThreadHandler))
	mux.handle("GET", "/api/conversations/:id/documents", requireAuth(d, listConversationDocsHandler))
	mux.handle("POST", "/api/conversations/:id/documents/:docId/retry", requireAuth(d, retryConversationDocumentHandler))
	mux.handle("POST", "/api/conversations/:id/documents/:docId/promote", requireAuth(d, requireKnowledgeBaseHandler(requireCapabilityHandler(errFileUploadGroupPermission, func(p store.UserGroupPermissions) bool { return p.AllowFileUpload }, promoteDocumentHandler))))
	// Conversation files drawer (§ conversation files): the authoritative set of
	// files the conversation references. Upload reuses POST /api/files; remove
	// detaches + drops the RAG doc.
	mux.handle("GET", "/api/conversations/:id/files", requireAuth(d, listConversationFilesHandler))
	mux.handle("DELETE", "/api/conversations/:id/files/:fileId", requireAuth(d, deleteConversationFileHandler))
	// Conversation sandbox browser: list and preview only. There is intentionally
	// no user-facing mutation route for sandbox workspace contents.
	mux.handle("GET", "/api/conversations/:id/sandbox", requireAuth(d, sandboxFilesHandler))
	mux.handle("GET", "/api/conversations/:id/sandbox/file", requireAuth(d, sandboxFileGetHandler))
	mux.handle("GET", "/api/sandbox/availability", requireAuth(d, sandboxUploadAvailabilityHandler))
	mux.handle("POST", "/api/conversations/:id/sandbox/folders", requireAuth(d, uploadSandboxFolderHandler))
	sharingPermission := func(p store.UserGroupPermissions) bool { return p.AllowSharing }
	mux.handle("POST", "/api/conversations/:id/export/pdf", rateLimitedIP(d, "conversation-pdf", 12, time.Minute, requireAuth(d, requireCapabilityHandler(errSharingGroupPermission, sharingPermission, requireCapabilityHandler(errConversationExportGroupPermission, func(p store.UserGroupPermissions) bool { return p.AllowConversationExport }, conversationPDFHandler)))))
	mux.handle("GET", "/api/conversations/:id/share", requireAuth(d, requireCapabilityHandler(errSharingGroupPermission, sharingPermission, getShareHandler)))
	mux.handle("POST", "/api/conversations/:id/share", requireAuth(d, requireCapabilityHandler(errSharingGroupPermission, sharingPermission, createShareHandler)))
	mux.handle("DELETE", "/api/conversations/:id/share", requireAuth(d, requireCapabilityHandler(errSharingGroupPermission, sharingPermission, deleteShareHandler)))
	for _, method := range []string{http.MethodGet, http.MethodPost, http.MethodDelete} {
		mux.handle(method, "/api/work/sessions/:id/share", requireAuth(d, requireCapabilityHandler(errSharingGroupPermission, sharingPermission, workShareHandler)))
	}
	mux.handle("POST", "/api/shared/:token/clone", requireAuth(d, cloneSharedConversationHandler))

	mux.handle("POST", "/api/files", requireAuth(d, requireCapabilityHandler(errFileUploadGroupPermission, func(p store.UserGroupPermissions) bool { return p.AllowFileUpload }, uploadFileHandler)))
	mux.handle("DELETE", "/api/conversations/:id/uploads/:uploadId", requireAuth(d, cancelChatUploadHandler))
	mux.handle("GET", "/api/files/:id/recording", requireAuth(d, getRecordingHandler))
	mux.handle("POST", "/api/files/:id/recording/cancel", requireAuth(d, cancelRecordingHandler))
	mux.handle("GET", "/api/files/:id", requireAuth(d, downloadFileHandler))
	mux.handle("GET", "/api/documents/:id/content", requireAuth(d, documentContentHandler))
	// User files page (§ user files page): inventory, meter, delete, preview.
	mux.handle("GET", "/api/me/files", requireAuth(d, listMyFilesHandler))
	mux.handle("POST", "/api/me/files/delete", requireAuth(d, deleteMyFilesHandler))
	mux.handle("GET", "/api/me/files/content", requireAuth(d, myFileContentHandler))
	mux.handle("GET", "/api/me/storage", requireAuth(d, myStorageHandler))
	mux.handle("GET", "/api/artifacts/:id", requireAuth(d, downloadArtifactHandler))
	mux.handle("GET", "/api/artifacts/:id/thumb", requireAuth(d, artifactThumbHandler))

	mux.handle("GET", "/api/kbs", requireAuth(d, requireKnowledgeBaseHandler(listKBsHandler)))
	mux.handle("POST", "/api/kbs", requireAuth(d, requireKnowledgeBaseHandler(createKBHandler)))
	mux.handle("GET", "/api/kbs/:id", requireAuth(d, requireKnowledgeBaseHandler(getKBHandler)))
	mux.handle("PATCH", "/api/kbs/:id", requireAuth(d, requireKnowledgeBaseHandler(updateKBHandler)))
	mux.handle("DELETE", "/api/kbs/:id", requireAuth(d, requireKnowledgeBaseHandler(deleteKBHandler)))
	mux.handle("POST", "/api/kbs/:id/documents", requireAuth(d, requireKnowledgeBaseHandler(uploadKBDocHandler)))
	mux.handle("GET", "/api/kbs/:id/documents", requireAuth(d, requireKnowledgeBaseHandler(listKBDocsHandler)))
	mux.handle("GET", "/api/kbs/:id/uploaders", requireAuth(d, requireKnowledgeBaseHandler(listKBDocumentUploadersHandler)))
	mux.handle("POST", "/api/kbs/:id/documents/:docId/retry", requireAuth(d, requireKnowledgeBaseHandler(retryKBDocHandler)))
	mux.handle("PATCH", "/api/kbs/:id/documents/:docId", requireAuth(d, requireKnowledgeBaseHandler(renameKBDocHandler)))
	mux.handle("DELETE", "/api/kbs/:id/documents/:docId", requireAuth(d, requireKnowledgeBaseHandler(deleteKBDocHandler)))
	mux.handle("GET", "/api/kbs/:id/shares", requireAuth(d, requireKnowledgeBaseHandler(listKBSharesHandler)))
	mux.handle("PUT", "/api/kbs/:id/shares", requireAuth(d, requireKnowledgeBaseHandler(upsertKBShareHandler)))
	mux.handle("DELETE", "/api/kbs/:id/shares/:uid", requireAuth(d, requireKnowledgeBaseHandler(deleteKBShareHandler)))
	mux.handle("GET", "/api/kbs/:id/share-candidates", requireAuth(d, requireKnowledgeBaseHandler(listKBShareCandidatesHandler)))
	mux.handle("GET", "/api/kbs/:id/workspace-members", requireAuth(d, requireKnowledgeBaseHandler(listWorkspaceKBMembersHandler)))
	mux.handle("PATCH", "/api/kbs/:id/workspace-members/:uid", requireAuth(d, requireKnowledgeBaseHandler(updateWorkspaceKBMemberHandler)))

	// Admin endpoints.
	// The setup guide is per administrator but derives every checklist item from
	// the live deployment configuration, so it belongs before the broad admin
	// resource surface below.
	mux.handle("GET", "/api/admin/onboarding", requireAdmin(d, adminOnboardingGet))
	mux.handle("PATCH", "/api/admin/onboarding", requireAdmin(d, adminOnboardingSet))
	mux.handle("GET", "/api/admin/channels", requireAdmin(d, listChannelsAdmin))
	mux.handle("GET", "/api/admin/channels/health", requireAdmin(d, channelsHealthAdmin))
	mux.handle("GET", "/api/admin/channels/capabilities", requireAdmin(d, listChannelCapabilitiesAdmin))
	mux.handle("POST", "/api/admin/channels/models/discover", requireAdmin(d, discoverDraftChannelModelsAdmin))
	mux.handle("POST", "/api/admin/channels", requireAdmin(d, createChannelAdmin))
	mux.handle("GET", "/api/admin/channels/:id/models", requireAdmin(d, listChannelModelsAdmin))
	mux.handle("GET", "/api/admin/channels/:id/health", requireAdmin(d, channelHealthAdmin))
	mux.handle("POST", "/api/admin/channels/:id/recover", requireAdmin(d, recoverChannelAdmin))
	mux.handle("PUT", "/api/admin/channels/:id/models", requireAdmin(d, replaceChannelModelsAdmin))
	mux.handle("POST", "/api/admin/channels/:id/models/discover", requireAdmin(d, discoverSavedChannelModelsAdmin))
	mux.handle("POST", "/api/admin/channels/:id/models/import", requireAdmin(d, importChannelModelsAdmin))
	mux.handle("POST", "/api/admin/channels/:id/models/batch", requireAdmin(d, createChannelModelsBatchAdmin))
	mux.handle("PATCH", "/api/admin/channels/reorder", requireAdmin(d, reorderChannelsAdmin))
	mux.handle("PATCH", "/api/admin/channels/:id", requireAdmin(d, updateChannelAdmin))
	mux.handle("DELETE", "/api/admin/channels/:id", requireAdmin(d, deleteChannelAdmin))
	mux.handle("GET", "/api/admin/models", requireAdmin(d, listModelsAdmin))
	mux.handle("POST", "/api/admin/models", requireAdmin(d, createModelAdmin))
	mux.handle("GET", "/api/admin/tools/builtins", requireAdmin(d, listBuiltinToolsAdmin))
	mux.handle("GET", "/api/admin/mcp", requireAdmin(d, listMCPServersAdmin))
	mux.handle("POST", "/api/admin/mcp", requireAdmin(d, createMCPServerAdmin))
	mux.handle("PATCH", "/api/admin/mcp/:id", requireAdmin(d, updateMCPServerAdmin))
	mux.handle("DELETE", "/api/admin/mcp/:id", requireAdmin(d, deleteMCPServerAdmin))
	mux.handle("POST", "/api/admin/mcp/:id/test", requireAdmin(d, testMCPServerAdmin))
	mux.handle("POST", "/api/admin/mcp/:id/sync", requireAdmin(d, syncMCPServerAdmin))
	mux.handle("GET", "/api/admin/work/channels", requireAdmin(d, listWorkChannelsAdmin))
	mux.handle("POST", "/api/admin/work/channels", requireAdmin(d, createWorkChannelAdmin))
	mux.handle("PATCH", "/api/admin/work/channels/:id", requireAdmin(d, updateWorkChannelAdmin))
	mux.handle("DELETE", "/api/admin/work/channels/:id", requireAdmin(d, deleteWorkChannelAdmin))
	mux.handle("GET", "/api/admin/work/models", requireAdmin(d, listWorkModelsAdmin))
	mux.handle("POST", "/api/admin/work/models", requireAdmin(d, createWorkModelAdmin))
	mux.handle("PATCH", "/api/admin/work/models/reorder", requireAdmin(d, reorderWorkModelsAdmin))
	mux.handle("PATCH", "/api/admin/work/models/:id", requireAdmin(d, updateWorkModelAdmin))
	mux.handle("DELETE", "/api/admin/work/models/:id", requireAdmin(d, deleteWorkModelAdmin))
	mux.handle("GET", "/api/admin/work/usage", requireAdmin(d, workUsageAdmin))
	mux.handle("DELETE", "/api/admin/work/usage", requireAdmin(d, workUsageDeleteFilteredAdmin))
	mux.handle("DELETE", "/api/admin/work/usage/:id", requireAdmin(d, workUsageDeleteOneAdmin))
	// Must precede the /:id PATCH — both are 4-segment PATCH routes and the mux
	// picks the first match, so /reorder would otherwise hit updateModelAdmin.
	mux.handle("PATCH", "/api/admin/models/reorder", requireAdmin(d, reorderModelsAdmin))
	mux.handle("PATCH", "/api/admin/models/:id", requireAdmin(d, updateModelAdmin))
	mux.handle("GET", "/api/admin/models/:id/channels", requireAdmin(d, listModelChannelsAdmin))
	mux.handle("PUT", "/api/admin/models/:id/channels", requireAdmin(d, replaceModelChannelsAdmin))
	mux.handle("POST", "/api/admin/models/:id/channels/:channel_id/recover", requireAdmin(d, recoverModelChannelAdmin))
	mux.handle("DELETE", "/api/admin/models/:id", requireAdmin(d, deleteModelAdmin))
	mux.handle("PUT", "/api/admin/models/:id/skills", requireAdmin(d, setModelSkillsAdmin))
	mux.handle("PUT", "/api/admin/models/:id/fast", requireAdmin(d, setFastModelAdmin))
	// Model tags (§ model tags): admin CRUD of the assignable label set.
	mux.handle("GET", "/api/admin/model-tags", requireAdmin(d, listModelTagsAdmin))
	mux.handle("POST", "/api/admin/model-tags", requireAdmin(d, createModelTagAdmin))
	mux.handle("PATCH", "/api/admin/model-tags/reorder", requireAdmin(d, reorderModelTagsAdmin))
	mux.handle("PATCH", "/api/admin/model-tags/:id", requireAdmin(d, updateModelTagAdmin))
	mux.handle("DELETE", "/api/admin/model-tags/:id", requireAdmin(d, deleteModelTagAdmin))
	// §4.20 Image styles — admin CRUD (full row incl. hidden_prompt). Example
	// images are uploaded via the existing POST /api/admin/icons.
	mux.handle("GET", "/api/admin/image-styles", requireAdmin(d, listImageStylesAdmin))
	mux.handle("POST", "/api/admin/image-styles", requireAdmin(d, createImageStyleAdmin))
	mux.handle("PATCH", "/api/admin/image-styles/reorder", requireAdmin(d, reorderImageStylesAdmin))
	mux.handle("PATCH", "/api/admin/image-styles/:id", requireAdmin(d, updateImageStyleAdmin))
	mux.handle("DELETE", "/api/admin/image-styles/:id", requireAdmin(d, deleteImageStyleAdmin))
	mux.handle("GET", "/api/admin/models/:id/quotas", requireAdmin(d, listModelQuotasAdmin))
	mux.handle("PUT", "/api/admin/models/:id/quotas", requireAdmin(d, setModelQuotasAdmin))
	mux.handle("GET", "/api/admin/user-groups", requireAdmin(d, listUserGroupsAdmin))
	mux.handle("POST", "/api/admin/user-groups", requireAdmin(d, createUserGroupAdmin))
	mux.handle("PATCH", "/api/admin/user-groups/reorder", requireAdmin(d, reorderUserGroupsAdmin))
	mux.handle("PATCH", "/api/admin/user-groups/:id", requireAdmin(d, updateUserGroupAdmin))
	mux.handle("DELETE", "/api/admin/user-groups/:id", requireAdmin(d, deleteUserGroupAdmin))
	mux.handle("GET", "/api/admin/user-groups/:id/users", requireAdmin(d, listUserGroupUsersAdmin))
	mux.handle("GET", "/api/admin/credit-packages", requireAdmin(d, listCreditPackagesAdmin))
	mux.handle("POST", "/api/admin/credit-packages", requireAdmin(d, createCreditPackageAdmin))
	mux.handle("PATCH", "/api/admin/credit-packages/reorder", requireAdmin(d, reorderCreditPackagesAdmin))
	mux.handle("PATCH", "/api/admin/credit-packages/:id", requireAdmin(d, updateCreditPackageAdmin))
	mux.handle("DELETE", "/api/admin/credit-packages/:id", requireAdmin(d, deleteCreditPackageAdmin))
	mux.handle("GET", "/api/admin/payment-channels", requireAdmin(d, listPaymentChannelsAdmin))
	mux.handle("POST", "/api/admin/payment-channels/prepare", requireAdmin(d, preparePaymentChannelAdmin))
	mux.handle("POST", "/api/admin/payment-channels", requireAdmin(d, createPaymentChannelAdmin))
	mux.handle("PATCH", "/api/admin/payment-channels/reorder", requireAdmin(d, reorderPaymentChannelsAdmin))
	mux.handle("PATCH", "/api/admin/payment-channels/:id", requireAdmin(d, updatePaymentChannelAdmin))
	mux.handle("DELETE", "/api/admin/payment-channels/:id", requireAdmin(d, deletePaymentChannelAdmin))
	mux.handle("GET", "/api/admin/payment-methods", requireAdmin(d, listPaymentMethodsAdmin))
	mux.handle("POST", "/api/admin/payment-methods", requireAdmin(d, createPaymentMethodAdmin))
	mux.handle("PATCH", "/api/admin/payment-methods/reorder", requireAdmin(d, reorderPaymentMethodsAdmin))
	mux.handle("PATCH", "/api/admin/payment-methods/:id", requireAdmin(d, updatePaymentMethodAdmin))
	mux.handle("DELETE", "/api/admin/payment-methods/:id", requireAdmin(d, deletePaymentMethodAdmin))
	mux.handle("GET", "/api/admin/payment-orders", requireAdmin(d, listPaymentOrdersAdmin))
	mux.handle("POST", "/api/admin/payment-orders/:id/reconcile", requireAdmin(d, reconcilePaymentOrderAdmin))
	mux.handle("DELETE", "/api/admin/payment-orders/:id", requireAdmin(d, deletePaymentOrderAdmin))
	mux.handle("POST", "/api/admin/users/:id/group", requireAdmin(d, setUserGroupAdmin))
	mux.handle("POST", "/api/admin/users/:id/credits", requireAdmin(d, adjustUserCreditsAdmin))
	mux.handle("GET", "/api/admin/skills", requireAdmin(d, listSkillsAdmin))
	mux.handle("POST", "/api/admin/skills", requireAdmin(d, createSkillAdmin))
	mux.handle("POST", "/api/admin/skills/assets", requireAdmin(d, uploadSkillAssetAdmin))
	mux.handle("POST", "/api/admin/skills/import-archive", requireAdmin(d, importSkillArchiveAdmin))
	mux.handle("POST", "/api/admin/skills/import-remote", requireAdmin(d, importSkillRemoteAdmin))
	mux.handle("PATCH", "/api/admin/skills/reorder", requireAdmin(d, reorderSkillsAdmin))
	mux.handle("PATCH", "/api/admin/skills/:id", requireAdmin(d, updateSkillAdmin))
	mux.handle("DELETE", "/api/admin/skills/:id", requireAdmin(d, deleteSkillAdmin))
	mux.handle("GET", "/api/admin/prompts", requireAdmin(d, listPromptsAdmin))
	mux.handle("POST", "/api/admin/prompts", requireAdmin(d, createPromptAdmin))
	mux.handle("PATCH", "/api/admin/prompts/reorder", requireAdmin(d, reorderPromptsAdmin))
	mux.handle("PATCH", "/api/admin/prompts/:id", requireAdmin(d, updatePromptAdmin))
	mux.handle("DELETE", "/api/admin/prompts/:id", requireAdmin(d, deletePromptAdmin))
	mux.handle("GET", "/api/admin/users", requireAdmin(d, listUsersAdmin))
	// Static route must precede /:id because the mux uses first-match routing.
	mux.handle("GET", "/api/admin/users/deletions", requireAdmin(d, listUserDeletionsAdmin))
	mux.handle("GET", "/api/admin/users/:id", requireAdmin(d, getUserAdmin))
	mux.handle("POST", "/api/admin/users", requireAdmin(d, createUserAdmin))
	mux.handle("PATCH", "/api/admin/users/reorder", requireAdmin(d, reorderUsersAdmin))
	mux.handle("DELETE", "/api/admin/users/:id", requireAdmin(d, deleteUserAdmin))
	mux.handle("POST", "/api/admin/users/:id/ban", requireAdmin(d, banUserAdmin))
	mux.handle("POST", "/api/admin/users/:id/unban", requireAdmin(d, unbanUserAdmin))
	mux.handle("POST", "/api/admin/users/:id/password", requireAdmin(d, setUserPasswordAdmin))
	mux.handle("POST", "/api/admin/users/:id/email", requireAdmin(d, setUserEmailAdmin))
	mux.handle("POST", "/api/admin/users/:id/role", requireAdmin(d, setUserRoleAdmin))
	mux.handle("POST", "/api/admin/users/:id/2fa/disable", requireAdmin(d, adminDisableTwofaHandler))
	// User drill-down for support / abuse triage. The list endpoint returns
	// the user's conversations; the thread endpoint returns the full message
	// timeline of one conversation (including assistant/tool turns) so an
	// admin can verify a report without needing to log in as the user.
	mux.handle("GET", "/api/admin/users/:id/conversations", requireAdmin(d, listUserConversationsAdmin))
	mux.handle("GET", "/api/admin/users/:id/projects", requireAdmin(d, listUserProjectsAdmin))
	mux.handle("GET", "/api/admin/users/:id/memories", requireAdmin(d, listUserMemoriesAdmin))
	mux.handle("GET", "/api/admin/users/:id/login-history", requireAdmin(d, listUserLoginHistoryAdmin))
	// §4.20/§8.1 admin drill-down: a user's generated-image gallery.
	mux.handle("GET", "/api/admin/users/:id/images", requireAdmin(d, listUserImagesAdmin))
	mux.handle("GET", "/api/admin/users/:id/kbs", requireAdmin(d, listUserKBsAdmin))
	mux.handle("GET", "/api/admin/kbs/:id/documents", requireAdmin(d, listKBDocumentsAdmin))
	// Global administrator resource inventory. Project-owned libraries stay under
	// their project so the knowledge-base list contains no duplicate resources.
	mux.handle("GET", "/api/admin/resources/knowledge-bases", requireAdmin(d, listKnowledgeBasesAdminResource))
	mux.handle("GET", "/api/admin/resources/knowledge-bases/:id", requireAdmin(d, getKnowledgeBaseAdminResource))
	mux.handle("GET", "/api/admin/resources/projects", requireAdmin(d, listProjectsAdminResource))
	mux.handle("GET", "/api/admin/resources/projects/:id/conversations", requireAdmin(d, listProjectConversationsAdminResource))
	mux.handle("GET", "/api/admin/resources/projects/:id", requireAdmin(d, getProjectAdminResource))
	mux.handle("GET", "/api/admin/resources/images", requireAdmin(d, listGeneratedImagesAdmin))
	mux.handle("GET", "/api/admin/resources/images/:id", requireAdmin(d, getGeneratedImageAdmin))
	mux.handle("GET", "/api/admin/conversations/:id", requireAdmin(d, getConversationAdmin))
	mux.handle("GET", "/api/admin/conversations/:id/sandbox", requireAdmin(d, sandboxFilesAdmin))
	mux.handle("GET", "/api/admin/conversations/:id/sandbox/file", requireAdmin(d, sandboxFileGetAdmin))
	mux.handle("DELETE", "/api/admin/conversations/:id/sandbox", requireAdmin(d, sandboxClearAdmin))
	mux.handle("GET", "/api/admin/conversations/:id/messages", requireAdmin(d, listConversationMessagesAdmin))
	mux.handle("GET", "/api/admin/conversations/:id/context", requireAdmin(d, getConversationContextAdmin))
	mux.handle("GET", "/api/admin/domains", requireAdmin(d, adminListDomainsHandler))
	mux.handle("POST", "/api/admin/domains", requireAdmin(d, adminSaveDomainHandler))
	mux.handle("PATCH", "/api/admin/domains/:domain", requireAdmin(d, adminSaveDomainHandler))
	mux.handle("DELETE", "/api/admin/domains/:domain", requireAdmin(d, adminDeleteDomainHandler))
	mux.handle("GET", "/api/admin/domains/:domain/users", requireAdmin(d, adminDomainUsersHandler))
	mux.handle("POST", "/api/admin/domains/:domain/users", requireAdmin(d, adminEnrollDomainUsersHandler))
	mux.handle("GET", "/api/admin/domains/:domain/candidates", requireAdmin(d, adminDomainUserCandidatesHandler))
	mux.handle("PATCH", "/api/admin/domains/:domain/users/:uid", requireAdmin(d, adminDomainUserAccessHandler))
	mux.handle("DELETE", "/api/admin/domains/:domain/users/:uid", requireAdmin(d, adminRemoveDomainUserHandler))
	mux.handle("POST", "/api/admin/workspaces", requireAdmin(d, adminCreateWorkspaceHandler))
	mux.handle("POST", "/api/admin/workspaces/:id/transfer", requireAdmin(d, adminTransferWorkspaceHandler))
	// Workspaces admin triage (§workspaces 管理端).
	mux.handle("GET", "/api/admin/workspaces", requireAdmin(d, adminListWorkspacesHandler))
	mux.handle("GET", "/api/admin/workspaces/:id", requireAdmin(d, adminWorkspaceDetailHandler))
	mux.handle("DELETE", "/api/admin/workspaces/:id", requireAdmin(d, adminDeleteWorkspaceHandler))
	mux.handle("DELETE", "/api/admin/conversations/:id", requireAdmin(d, deleteConversationAdmin))
	mux.handle("GET", "/api/admin/usage", requireAdmin(d, usageReportAdmin))
	mux.handle("GET", "/api/admin/tool-logs", requireAdmin(d, adminToolLogsHandler))
	mux.handle("GET", "/api/admin/tool-logs/:id", requireAdmin(d, adminToolLogDetailHandler))
	mux.handle("DELETE", "/api/admin/tool-logs", requireAdmin(d, deleteFilteredAdminToolLogsHandler))
	mux.handle("DELETE", "/api/admin/tool-logs/:id", requireAdmin(d, deleteAdminToolLogHandler))
	mux.handle("GET", "/api/admin/audit-logs", requireAdmin(d, adminAuditLogsHandler))
	mux.handle("GET", "/api/admin/audit-logs/export", requireAdmin(d, exportAdminAuditLogsHandler))
	mux.handle("DELETE", "/api/admin/audit-logs", requireAdmin(d, deleteFilteredAdminAuditLogsHandler))
	mux.handle("DELETE", "/api/admin/audit-logs/:id", requireAdmin(d, deleteAdminAuditLogHandler))
	mux.handle("DELETE", "/api/admin/usage", requireAdmin(d, usageDeleteFilteredAdmin))
	mux.handle("DELETE", "/api/admin/usage/:id", requireAdmin(d, usageDeleteOneAdmin))
	mux.handle("GET", "/api/admin/analytics", requireAdmin(d, analyticsAdmin))
	mux.handle("GET", "/api/admin/overview", requireAdmin(d, adminOverviewHandler))
	mux.handle("GET", "/api/admin/message-feedback", requireAdmin(d, listMessageFeedbackAdmin))
	mux.handle("GET", "/api/admin/user-feedback", requireAdmin(d, listUserFeedbackAdmin))
	mux.handle("GET", "/api/admin/user-feedback/:id/screenshot", requireAdmin(d, userFeedbackScreenshotAdmin))
	mux.handle("GET", "/api/admin/files", requireAdmin(d, listFilesAdmin))
	mux.handle("POST", "/api/admin/files/delete", requireAdmin(d, deleteFilesAdmin))
	mux.handle("GET", "/api/admin/files/content", requireAdmin(d, adminFileContentHandler))
	mux.handle("GET", "/api/admin/html-previews", requireAdmin(d, listHTMLPreviewSharesAdmin))
	mux.handle("GET", "/api/admin/conversation-shares", requireAdmin(d, listConversationSharesAdmin))
	mux.handle("DELETE", "/api/admin/html-previews/:id", requireAdmin(d, deleteHTMLPreviewShareAdmin))
	mux.handle("GET", "/api/admin/web-artifacts", requireAdmin(d, listWebArtifactsAdmin))
	mux.handle("DELETE", "/api/admin/web-artifacts/:id", requireAdmin(d, deleteWebArtifactAdmin))
	mux.handle("GET", "/api/admin/oauth-providers", requireAdmin(d, listOAuthProvidersAdmin))
	mux.handle("POST", "/api/admin/oauth-providers/prepare", requireAdmin(d, prepareOAuthProviderAdmin))
	mux.handle("POST", "/api/admin/oauth-providers", requireAdmin(d, createOAuthProviderAdmin))
	mux.handle("PATCH", "/api/admin/oauth-providers/reorder", requireAdmin(d, reorderOAuthProvidersAdmin))
	mux.handle("PATCH", "/api/admin/oauth-providers/:id", requireAdmin(d, updateOAuthProviderAdmin))
	mux.handle("DELETE", "/api/admin/oauth-providers/:id", requireAdmin(d, deleteOAuthProviderAdmin))
	mux.handle("GET", "/api/admin/settings", requireAdmin(d, adminSettingsGet))
	mux.handle("GET", "/api/admin/system-prompts", requireAdmin(d, adminSystemPromptsGet))
	mux.handle("PATCH", "/api/admin/system-prompts", requireAdmin(d, adminSystemPromptsSet))
	mux.handle("GET", "/api/admin/email/preview", requireAdmin(d, adminEmailPreview))
	mux.handle("PATCH", "/api/admin/settings", requireAdmin(d, adminSettingsSet))
	// § AI PPT: the deployment's remaining vendor (Docmee) balance, so an admin
	// can top up before users start hitting upstream rejections.
	mux.handle("GET", "/api/admin/aippt/vendor", requireAdmin(d, adminAiPPTVendorHandler))
	// Deployment templates (§ AI PPT): an Api-Key upload is account-owned and
	// invisible to users until it is published with `updateUserTemplate`.
	mux.handle("GET", "/api/admin/aippt/templates", requireAdmin(d, adminAiPPTTemplatesHandler))
	mux.handle("POST", "/api/admin/aippt/templates", requireAdmin(d, adminAiPPTTemplateUploadHandler))
	mux.handle("POST", "/api/admin/aippt/templates/:id/public", requireAdmin(d, adminAiPPTTemplatePublicHandler))
	mux.handle("DELETE", "/api/admin/aippt/templates/:id", requireAdmin(d, adminAiPPTTemplateDeleteHandler))
	// Database backup / migration (§ admin → data migration). Export streams a
	// logical, engine-neutral archive; import replaces ALL data from one.
	mux.handle("GET", "/api/admin/backup/export", requireAdmin(d, exportBackupAdmin))
	mux.handle("POST", "/api/admin/backup/export-jobs", requireAdmin(d, startBackupExportAdmin))
	mux.handle("GET", "/api/admin/backup/export-jobs", requireAdmin(d, listBackupExportsAdmin))
	mux.handle("GET", "/api/admin/system-update", requireAdmin(d, getSystemUpdateAdmin))
	mux.handle("GET", "/api/admin/desktop-update", requireAdmin(d, getDesktopUpdateAdmin))
	mux.handle("POST", "/api/admin/desktop-update/check", requireAdmin(d, checkDesktopUpdateAdmin))
	mux.handle("POST", "/api/admin/system-update/check", requireAdmin(d, checkSystemUpdateAdmin))
	mux.handle("POST", "/api/admin/system-update/start", requireAdmin(d, startSystemUpdateAdmin))
	mux.handle("GET", "/api/admin/backup/archives/:name", requireAdmin(d, downloadBackupArchiveAdmin))
	mux.handle("DELETE", "/api/admin/backup/archives/:name", requireAdmin(d, deleteBackupArchiveAdmin))
	mux.handle("POST", "/api/admin/backup/import", requireAdmin(d, importBackupAdmin))
	mux.handle("POST", "/api/admin/backup/import-jobs", requireAdmin(d, createBackupImportJobAdmin))
	mux.handle("POST", "/api/admin/backup/import-jobs/:id/chunks", requireAdmin(d, uploadBackupImportChunkAdmin))
	mux.handle("POST", "/api/admin/backup/import-jobs/:id/start", requireAdmin(d, startBackupImportJobAdmin))
	mux.handle("DELETE", "/api/admin/backup/import-jobs/:id", requireAdmin(d, cancelBackupImportUploadAdmin))
	mux.handle("GET", "/api/public/backup-import-jobs/:id", wrap(d, backupImportJobStatus))
	// Configuration migration. Exports/imports admin configuration tables and
	// admin assets (icons / skill-assets), deliberately leaving users,
	// conversations, user uploads, KBs, sessions, workspaces, and logs untouched.
	mux.handle("GET", "/api/admin/config/export", requireAdmin(d, exportConfigAdmin))
	mux.handle("POST", "/api/admin/config/import", requireAdmin(d, importConfigAdmin))
	// Vector index maintenance: checks DB chunks against Qdrant and can rebuild
	// missing/empty vector points asynchronously.
	mux.handle("GET", "/api/admin/vectors/jobs", requireAdmin(d, listVectorMaintenanceAdmin))
	mux.handle("POST", "/api/admin/vectors/check", requireAdmin(d, startVectorCheckAdmin))
	mux.handle("POST", "/api/admin/vectors/rebuild-missing", requireAdmin(d, startVectorRebuildAdmin))
	// Redeem codes (§ redeem codes). Admin lists/creates/patches/deletes;
	// individual codes can be revoked (enabled=false) without losing audit.
	mux.handle("GET", "/api/admin/redeem-codes", requireAdmin(d, listRedeemCodesAdmin))
	mux.handle("POST", "/api/admin/redeem-codes", requireAdmin(d, createRedeemCodeAdmin))
	mux.handle("PATCH", "/api/admin/redeem-codes/:id", requireAdmin(d, updateRedeemCodeAdmin))
	mux.handle("DELETE", "/api/admin/redeem-codes/:id", requireAdmin(d, deleteRedeemCodeAdmin))
	mux.handle("GET", "/api/admin/redeem-codes/:id/redemptions", requireAdmin(d, listRedeemCodeRedemptionsAdmin))
	mux.handle("DELETE", "/api/admin/redeem-batches/:name", requireAdmin(d, deleteRedeemBatchAdmin))
	// Icon upload — admin-only mint. The stored URL lands in models.icon so the
	// picker can render the image.
	mux.handle("POST", "/api/admin/icons", requireAdmin(d, uploadIconAdmin))
	// Model icons render in <img> tags (model picker, chat) for every user, so
	// they're served publicly: gating them behind requireAuth meant the
	// cookie-auth <img> request 401'd once the access token expired — and an
	// <img> can't trigger the client's token refresh — so the icon went blank
	// "after a while" until a full reload. Filenames are random hex with
	// validated image content, so there's nothing sensitive to protect.
	mux.handle("GET", "/api/icons/:filename", wrap(d, serveIcon))
	// Avatar objects live in a private configured backend. Serve them directly
	// from the API through a stable public application URL so shared conversations
	// and <img> requests do not depend on expiring presigned URLs or token refresh.
	mux.handle("GET", "/api/avatars/:filename", wrap(d, serveAvatar))

	// CORS wrapper around the API. When STATIC_DIR is set, the same process also
	// serves the built SPA (single-container deploy) — front + back share one
	// origin, so there's no cross-origin and any domain the server answers on
	// works without configuring PUBLIC_ORIGIN/ALLOWED_ORIGINS. Panic recovery
	// surrounds the application; the response logger sits outside it so the 500
	// written for a recovered panic is included in the common non-2xx log (§ FIX-7).
	var handler http.Handler = corsMiddleware(d.Config.AllowedOrigins, siteAccessMiddleware(d, mux))
	if d.Config.StaticDir != "" {
		handler = spaHandler(d.Config.StaticDir, handler)
	}
	return errorResponseLoggingMiddleware(d.Logger, recoverMiddleware(handler))
}

const (
	immutableAssetCacheControl = "public, max-age=31536000, immutable"
	noStoreCacheControl        = "no-cache, no-store, must-revalidate"
	revalidateCacheControl     = "no-cache, must-revalidate"
)

// spaHandler serves the built SPA from dir and routes /api/* to the API. Any
// non-asset path that doesn't resolve to a real file falls back to index.html
// so client-side router deep links keep working. Vite-fingerprinted assets are
// cached permanently; documents and deployment metadata always stay fresh.
func spaHandler(dir string, api http.Handler) http.Handler {
	indexPath := filepath.Join(dir, "index.html")
	fileServer := http.FileServer(http.Dir(dir))
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/api" || strings.HasPrefix(r.URL.Path, "/api/") {
			api.ServeHTTP(w, r)
			return
		}
		// path.Clean collapses any ../ so the join can't escape dir.
		rel := path.Clean("/" + r.URL.Path)
		fp := filepath.Join(dir, filepath.FromSlash(rel))
		if info, err := os.Stat(fp); err == nil && !info.IsDir() {
			switch {
			case strings.HasPrefix(rel, "/assets/"):
				// Vite changes the content hash whenever an asset changes, so this
				// URL can live in browser and CDN caches indefinitely.
				w.Header().Set("Cache-Control", immutableAssetCacheControl)
			case rel == "/index.html", rel == "/version.json", rel == "/sw.js":
				// These files select or detect the current deployment. Storing any
				// of them can keep a browser on asset URLs from an old build.
				w.Header().Set("Cache-Control", noStoreCacheControl)
			default:
				// Files copied verbatim from public/ have no content hash. They may
				// be stored locally, but must be revalidated before reuse.
				w.Header().Set("Cache-Control", revalidateCacheControl)
			}
			fileServer.ServeHTTP(w, r)
			return
		}
		// A missing old chunk must be a real 404. Returning index.html here
		// produces a JavaScript MIME error and can hide the deployment drift.
		if rel == "/assets" || strings.HasPrefix(rel, "/assets/") {
			w.Header().Set("Cache-Control", noStoreCacheControl)
			http.NotFound(w, r)
			return
		}
		// SPA fallback — serve index.html for unknown (client-routed) paths.
		w.Header().Set("Cache-Control", noStoreCacheControl)
		http.ServeFile(w, r, indexPath)
	})
}

// recoverMiddleware catches any handler panic, logs the stack trace, and
// returns a 500 to the client instead of crashing the process (§ FIX-7).
func recoverMiddleware(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		defer func() {
			if rec := recover(); rec != nil {
				slog.Error("panic recovered", "panic", rec, "stack", string(debug.Stack()))
				http.Error(w, "internal server error", http.StatusInternalServerError)
			}
		}()
		next.ServeHTTP(w, r)
	})
}

// corsMiddleware enables credentials so the frontend's fetch with
// `credentials: "include"` works. The browser refuses `*` when credentials
// are sent, so we echo the request's Origin if it's in the allow list.
func corsMiddleware(allowed []string, next http.Handler) http.Handler {
	allowSet := map[string]bool{}
	for _, o := range allowed {
		allowSet[strings.TrimRight(o, "/")] = true
	}
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		origin := r.Header.Get("Origin")
		origin = strings.TrimRight(origin, "/")
		if origin != "" && allowSet[origin] {
			w.Header().Set("Access-Control-Allow-Origin", origin)
			w.Header().Set("Vary", "Origin")
			w.Header().Set("Access-Control-Allow-Credentials", "true")
			// Must list every custom request header the client actually sends, or
			// a cross-origin preflight fails. The signed-request headers
			// (x-req-ts/nonce/token/content digest) are on every
			// authenticated call — omitting them breaks all cross-origin API use
			// (i.e. serving the app on a domain other than the API's origin).
			w.Header().Set("Access-Control-Allow-Headers", "content-type, authorization, x-req-ts, x-req-nonce, x-req-token, x-req-content-sha256, x-device-id, x-client-id")
			w.Header().Set("Access-Control-Expose-Headers", "Retry-After")
			w.Header().Set("Access-Control-Allow-Methods", "GET,POST,PATCH,PUT,DELETE,OPTIONS")
			w.Header().Set("Access-Control-Max-Age", strconv.Itoa(int(corsPreflightMaxAge.Seconds())))
		}
		if r.Method == "OPTIONS" {
			w.WriteHeader(http.StatusNoContent)
			return
		}
		next.ServeHTTP(w, r)
	})
}
