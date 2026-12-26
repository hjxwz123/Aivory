package api

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"math"
	"net"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"

	"aivory/server/internal/auth"
	"aivory/server/internal/llm"
	"aivory/server/internal/requestheaders"
	"aivory/server/internal/store"
	"github.com/google/uuid"
)

// The work relay proxies each model's native wire format and settles credits
// from upstream usage. It maps the public model ID to the selected channel's
// upstream model and requests usage on streamed Chat Completions.

const (
	workRelayBodyCap      = 64 << 20
	workRelayMeterCap     = 16 << 20
	workKeyTTL            = 15 * time.Minute
	workProofWindow       = 60 * time.Second
	workClockCorrection   = "X-Aivory-Work-Time-Correction"
	workReservationTTL    = 2 * time.Hour
	workDefaultFirstByte  = 180 * time.Second
	workDefaultOutputCap  = 16_384
	workRelayErrorBodyCap = 16 << 10
	workStreamTailTime    = 2 * time.Second
	workStreamTailCap     = 1 << 20
)

// Relay endpoints, keyed by the path suffix appended to a channel's base URL.
const (
	workEndpointChat      = "chat/completions"
	workEndpointResponses = "responses"
	workEndpointMessages  = "messages"
)

var workRelayTransport = &http.Transport{
	Proxy:                 http.ProxyFromEnvironment,
	DialContext:           (&net.Dialer{Timeout: 15 * time.Second, KeepAlive: 30 * time.Second}).DialContext,
	TLSHandshakeTimeout:   15 * time.Second,
	MaxIdleConnsPerHost:   16,
	IdleConnTimeout:       90 * time.Second,
	ExpectContinueTimeout: time.Second,
	ForceAttemptHTTP2:     true,
}

// workRelayClient has no overall timeout: an agent turn can stream for
// minutes. The wait for the first byte is bounded per channel instead.
func workRelayClient(d Deps, endpoint string) *http.Client {
	client := http.Client{Transport: workRelayTransport}
	if d.WorkHTTPClient != nil {
		client = *d.WorkHTTPClient
	}
	checkRedirect := client.CheckRedirect
	client.CheckRedirect = func(req *http.Request, via []*http.Request) error {
		origin := via[0].URL
		if endpoint == workEndpointGemini || req.URL.Scheme != origin.Scheme || !strings.EqualFold(req.URL.Host, origin.Host) {
			return http.ErrUseLastResponse
		}
		if checkRedirect != nil {
			return checkRedirect(req, via)
		}
		if len(via) >= 10 {
			return errors.New("stopped after 10 redirects")
		}
		return nil
	}
	return &client
}

// workEndpointServes reports whether a model's wire format is served on endpoint.
func workEndpointServes(endpoint, api string) bool {
	switch endpoint {
	case workEndpointChat:
		return api == store.WorkAPIChat || api == store.WorkAPIDeepSeek
	case workEndpointResponses:
		return api == store.WorkAPIResponses
	case workEndpointMessages:
		return api == store.WorkAPIMessages
	case workEndpointGemini:
		return api == store.WorkAPIGemini
	}
	return false
}

func writeWorkRelayError(w http.ResponseWriter, endpoint string, status int, code, message string) {
	w.Header().Set("Cache-Control", "no-store")
	if endpoint == workEndpointMessages {
		writeJSON(w, status, map[string]any{"type": "error", "error": map[string]any{"type": code, "message": message}})
		return
	}
	if endpoint == workEndpointGemini {
		writeJSON(w, status, map[string]any{"error": map[string]any{"code": status, "status": workGeminiStatus(status), "message": message}})
		return
	}
	writeJSON(w, status, map[string]any{"error": map[string]any{"message": message, "type": code, "code": code}})
}

// workRelayKey reads the key from Authorization (OpenAI clients) or x-api-key
// (Anthropic clients).
func workRelayKey(r *http.Request) string {
	if header := strings.TrimSpace(r.Header.Get("Authorization")); len(header) > 7 && strings.EqualFold(header[:7], "bearer ") {
		return strings.TrimSpace(header[7:])
	}
	return strings.TrimSpace(r.Header.Get("x-api-key"))
}

// workRelayUser authenticates a relay request. The key must belong to an
// active account and a still-active login session.
func workRelayUser(d Deps, r *http.Request, claims *auth.Claims) (*store.User, error) {
	state, err := store.GetUserAuthStateForSession(r.Context(), d.DB, claims.UID, claims.SessionID)
	if err != nil || state.Status != "active" || state.TokenVer != claims.TV || !state.SessionActive {
		return nil, errSessionExpired
	}
	user, err := cachedAuthUser(r.Context(), d, claims.UID)
	if err != nil {
		return nil, errAuthRequired
	}
	user.Role, user.Status = state.Role, state.Status
	return user, nil
}

func workBodyDigest(body []byte) string {
	digest := sha256.Sum256(body)
	return hex.EncodeToString(digest[:])
}

func workProofMessage(timestamp, nonce, method, target, token, bodyDigest string) string {
	return strings.Join([]string{
		"aivory/work-proof/v1", timestamp, nonce, method, target,
		requestAccessTokenDigest(token), bodyDigest,
	}, "\x00")
}

type workProofFailure string

const (
	workProofMalformed   workProofFailure = "invalid_proof_fields"
	workProofTimestamp   workProofFailure = "outside_time_window"
	workProofSignature   workProofFailure = "signature_mismatch"
	workProofTarget      workProofFailure = "request_target_rewritten"
	workProofReplay      workProofFailure = "duplicate_nonce"
	workProofUnavailable workProofFailure = "replay_check_unavailable"
	workProofBody        workProofFailure = "body_digest_mismatch"
)

func verifyWorkRelayProof(d Deps, r *http.Request, claims *auth.Claims, token, bodyDigest, requestID string, now time.Time) (failure workProofFailure, originalRequestID string) {
	timestamp := r.Header.Get("X-Aivory-Work-Time")
	nonce := r.Header.Get("X-Aivory-Work-Nonce")
	proof := r.Header.Get("X-Aivory-Work-Proof")
	seconds, err := strconv.ParseInt(timestamp, 10, 64)
	window := int64(workProofWindow / time.Second)
	if err != nil || !validRequestProofIdentifier(nonce, 24, 24) ||
		len(proof) != base64.RawURLEncoding.EncodedLen(ed25519.SignatureSize) || len(bodyDigest) != sha256.Size*2 {
		return workProofMalformed, ""
	}
	sig, err := base64.RawURLEncoding.Strict().DecodeString(proof)
	if err != nil {
		return workProofMalformed, ""
	}
	key, err := auth.ParseWorkPublicKey(claims.WorkPublicKey)
	if err != nil {
		return workProofSignature, ""
	}
	signedFor := func(target string) bool {
		return ed25519.Verify(key, []byte(workProofMessage(timestamp, nonce, r.Method, target, token, bodyDigest)), sig)
	}
	target := r.URL.RequestURI()
	if !signedFor(target) {
		// The original target is only diagnostic. Never forward a request
		// whose verified signature doesn't bind it to the actual target.
		original := r.Header.Get("X-Aivory-Work-Target")
		if len(original) <= 2048 && strings.HasPrefix(original, "/") && original != target && signedFor(original) {
			return workProofTarget, ""
		}
		return workProofSignature, ""
	}
	if d.Cache == nil {
		return workProofUnavailable, ""
	}
	nonceKey := "worknonce:" + claims.ID + ":" + nonce
	if seconds < now.Unix()-window || seconds > now.Unix()+window {
		// A proxy may send a second copy after the proof window has closed.
		// An already accepted nonce should not trigger clock correction.
		if original, ok := d.Cache.Get(nonceKey); ok {
			return workProofReplay, original
		}
		return workProofTimestamp, ""
	}
	// A clock correction re-signs the same nonce. Keep accepted nonces for
	// the credential's lifetime so corrected timestamps cannot reopen them.
	ttl := max(claims.ExpiresAt.Time.Sub(now), 2*workProofWindow) + time.Second
	inserted, err := d.Cache.SetNXResult(nonceKey, requestID, ttl)
	if err != nil {
		return workProofUnavailable, ""
	}
	if !inserted {
		original, _ := d.Cache.Get(nonceKey)
		return workProofReplay, original
	}
	return "", ""
}

func rejectWorkRelayProof(d Deps, w http.ResponseWriter, endpoint, userID string, reason workProofFailure, originalRequestID string) {
	status := http.StatusUnauthorized
	message := "The Aivory work request signature could not be verified. Check that the reverse proxy preserves the request path, query, and Work headers."
	switch reason {
	case workProofMalformed:
		message = "The Aivory work request is missing valid signature fields. Check that the reverse proxy forwards the Work headers."
	case workProofTimestamp:
		message = "The Aivory work request was outside the verification time window. Check the device and server clocks, then retry."
	case workProofTarget:
		message = "The signed Aivory work request path or query changed in transit. Check the reverse proxy rewrite rules."
	case workProofReplay:
		message = "A duplicate Aivory work request was rejected."
	case workProofUnavailable:
		status = http.StatusServiceUnavailable
		message = "Aivory work request verification is temporarily unavailable."
	case workProofBody:
		message = "The work request body does not match its signature."
	}
	// Previous releases stored a boolean marker for accepted nonces.
	if !strings.HasPrefix(originalRequestID, "wu_") {
		originalRequestID = ""
	}
	requestID := uuid.NewString()
	if d.Logger != nil {
		d.Logger.Printf("work relay proof rejected: request_id=%s endpoint=%q user_id=%q status=%d reason=%q original_request_id=%q", requestID, endpoint, userID, status, reason, originalRequestID)
	} else {
		slog.Warn("work relay proof rejected", "request_id", requestID, "endpoint", endpoint, "user_id", userID, "status", status, "reason", reason, "original_request_id", originalRequestID)
	}
	w.Header().Set("X-Request-ID", requestID)
	writeWorkRelayError(w, endpoint, status, "authentication_error", message+" (request_id: "+requestID+")")
}

// workCreditsPerUSD is the global USD→credit rate; 0 means credits are off.
func workCreditsPerUSD(d Deps) float64 {
	raw, err := store.GetSetting(d.DB, "credits_per_usd")
	if err != nil {
		return 0
	}
	var ratio float64
	if json.Unmarshal(raw, &ratio) != nil || math.IsNaN(ratio) || math.IsInf(ratio, 0) || ratio < 0 {
		return 0
	}
	return ratio
}

func workPriceZero(price store.WorkPrice) bool {
	return price.Input == 0 && price.Output == 0 && price.CacheRead == 0 && price.CacheWrite == 0
}

// workTokens is usage in the client's accounting: Input excludes cached reads.
type workTokens struct {
	Input      int
	Output     int
	CacheRead  int
	CacheWrite int
}

func (t workTokens) cost(price store.WorkPrice) float64 {
	return (float64(t.Input)*price.Input + float64(t.Output)*price.Output +
		float64(t.CacheRead)*price.CacheRead + float64(t.CacheWrite)*price.CacheWrite) / 1_000_000
}

// workOutputLimit is the most output tokens the request may produce.
func workOutputLimit(fields map[string]json.RawMessage, model store.WorkModel) int {
	limit := model.MaxOutputTokens
	if limit <= 0 {
		limit = workDefaultOutputCap
	}
	if model.API == store.WorkAPIGemini {
		var config struct {
			MaxOutputTokens int `json:"maxOutputTokens"`
		}
		if json.Unmarshal(fields["generationConfig"], &config) == nil && config.MaxOutputTokens > 0 {
			return config.MaxOutputTokens
		}
		return limit
	}
	for _, key := range []string{"max_tokens", "max_completion_tokens", "max_output_tokens"} {
		var value int
		if raw, ok := fields[key]; ok && json.Unmarshal(raw, &value) == nil && value > 0 {
			return value
		}
	}
	return limit
}

// workEstimatedInput approximates input tokens from the request size, capped at
// the model's context window (base64 images make the body much larger than
// their token cost).
func workEstimatedInput(bodyBytes int, model store.WorkModel) int {
	tokens := bodyBytes / 4
	if model.ContextWindow > 0 {
		tokens = min(tokens, model.ContextWindow)
	}
	return tokens
}

// reserveWorkCredits holds credits for the request: the estimate, or what is
// left when the balance is smaller. The settled charge never exceeds what the
// account can cover.
func reserveWorkCredits(ctx context.Context, d Deps, userID, sourceID string, estimate float64) (float64, error) {
	balance, err := store.GetCreditBalance(ctx, d.DB, userID)
	if err != nil {
		return 0, err
	}
	if balance.Available <= 0 {
		return 0, store.ErrInsufficientCredits
	}
	amount := min(math.Max(estimate, 0.000001), balance.Available)
	if _, err := store.ReserveCredits(ctx, d.DB, userID, amount, store.WorkUsageSourceType, sourceID, workReservationTTL); err != nil {
		return 0, err
	}
	return amount, nil
}

// settleWorkCredits charges actual credits against the reservation. When the
// account cannot cover the full amount, the reserved amount is charged.
func settleWorkCredits(ctx context.Context, d Deps, sourceID string, actual, reserved float64) float64 {
	if reserved <= 0 {
		return 0
	}
	if actual <= 0 {
		_ = store.ReleaseCreditReservation(ctx, d.DB, store.WorkUsageSourceType, sourceID)
		return 0
	}
	if debit, err := store.SettleCreditReservation(ctx, d.DB, store.WorkUsageSourceType, sourceID, actual); err == nil {
		return debit.Total
	} else if !errors.Is(err, store.ErrInsufficientCredits) {
		if d.Logger != nil {
			d.Logger.Printf("work relay: settle %s: %v", sourceID, err)
		}
		_ = store.ReleaseCreditReservation(ctx, d.DB, store.WorkUsageSourceType, sourceID)
		return 0
	}
	debit, err := store.SettleCreditReservation(ctx, d.DB, store.WorkUsageSourceType, sourceID, reserved)
	if err != nil {
		_ = store.ReleaseCreditReservation(ctx, d.DB, store.WorkUsageSourceType, sourceID)
		return 0
	}
	return debit.Total
}

// workRequestBody adapts the client's fields to the upstream model and format.
func workRequestBody(fields map[string]json.RawMessage, endpoint, modelName, upstreamModel string, stream bool) ([]byte, error) {
	out := make(map[string]json.RawMessage, len(fields)+1)
	for key, value := range fields {
		out[key] = value
	}
	model, _ := json.Marshal(upstreamModel)
	out["model"] = model
	if endpoint == workEndpointChat && stream {
		options := map[string]json.RawMessage{}
		if raw, ok := fields["stream_options"]; ok {
			_ = json.Unmarshal(raw, &options)
		}
		options["include_usage"] = json.RawMessage("true")
		raw, _ := json.Marshal(options)
		out["stream_options"] = raw
	}
	if input, present := fields["input"]; present && endpoint == workEndpointResponses && (workDeepSeekModel(modelName) || workDeepSeekModel(upstreamModel)) {
		// Some DeepSeek Responses gateways emit only summary_text but require
		// reasoning_text when the client returns the tool results.
		prepared, err := llm.PrepareResponsesReasoningInput(input)
		if err != nil {
			return nil, err
		}
		out["input"] = prepared
	}
	return json.Marshal(out)
}

func workDeepSeekModel(name string) bool {
	name = strings.ToLower(name[strings.LastIndexByte(name, '/')+1:])
	return name == "deepseek" || strings.HasPrefix(name, "deepseek-")
}

func workRetryable(status int) bool {
	return status == http.StatusUnauthorized || status == http.StatusForbidden || status == http.StatusRequestTimeout ||
		status == http.StatusTooManyRequests || status >= 500
}

func workUpstreamContext(client context.Context, drainAfterTerminal bool) (context.Context, context.CancelFunc, func() bool) {
	if !drainAfterTerminal {
		ctx, cancel := context.WithCancel(client)
		return ctx, cancel, nil
	}
	ctx, cancel := context.WithCancel(context.WithoutCancel(client))
	stopClientCancel := context.AfterFunc(client, cancel)
	return ctx, func() {
		stopClientCancel()
		cancel()
	}, stopClientCancel
}

func workUpstreamRequest(ctx context.Context, route store.WorkRoute, endpoint string, body []byte, client *http.Request, stream bool) (*http.Request, error) {
	url := strings.TrimRight(route.Channel.BaseURL, "/") + "/" + endpoint
	if endpoint == workEndpointGemini {
		if !validWorkGeminiID(route.UpstreamModel, 200) {
			return nil, errors.New("invalid Gemini upstream model ID")
		}
		url += "/" + route.UpstreamModel + ":"
		if stream {
			url += workGeminiStream + "?alt=sse"
		} else {
			url += workGeminiGenerate
		}
	} else if client.URL.RawQuery != "" {
		// Passed through as-is (the Anthropic SDK sends ?beta=true).
		url += "?" + client.URL.RawQuery
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, url, bytes.NewReader(body))
	if err != nil {
		return nil, err
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("User-Agent", "Aivory-Work-Relay")
	if accept := client.Header.Get("Accept"); accept != "" {
		req.Header.Set("Accept", accept)
	}
	if endpoint == workEndpointMessages {
		req.Header.Set("x-api-key", route.Channel.APIKey)
		version := client.Header.Get("anthropic-version")
		if version == "" {
			version = "2023-06-01"
		}
		req.Header.Set("anthropic-version", version)
		if beta := client.Header.Get("anthropic-beta"); beta != "" {
			req.Header.Set("anthropic-beta", beta)
		}
	} else if endpoint == workEndpointGemini {
		req.Header.Set("x-goog-api-key", route.Channel.APIKey)
	} else if route.Channel.APIKey != "" {
		req.Header.Set("Authorization", "Bearer "+route.Channel.APIKey)
	}
	requestheaders.Apply(req, requestheaders.Headers(route.Channel.Headers))
	return req, nil
}

// workConnectRetryDelay spaces a second connection attempt to the same channel.
const workConnectRetryDelay = 300 * time.Millisecond

// workConnectFailed reports an upstream call that failed while connecting,
// before any of the request was written, so it is safe to send again.
func workConnectFailed(err error) bool {
	var opErr *net.OpError
	return errors.As(err, &opErr) && opErr.Op == "dial"
}

// sleepCtx waits d unless ctx ends first; it reports whether the wait completed.
func sleepCtx(ctx context.Context, d time.Duration) bool {
	timer := time.NewTimer(d)
	defer timer.Stop()
	select {
	case <-timer.C:
		return true
	case <-ctx.Done():
		return false
	}
}

// workUnreachableMessage describes a failed upstream call for the member.
// The error from the HTTP client names the channel's URL and address, which
// stay in the admin usage log.
func workUnreachableMessage(err error, timedOut bool) string {
	var netErr net.Error
	if timedOut || (errors.As(err, &netErr) && netErr.Timeout()) {
		return "upstream unreachable (timed out)"
	}
	return "upstream unreachable"
}

func workUpstreamMessage(status int, body []byte) string {
	var parsed struct {
		Error   json.RawMessage `json:"error"`
		Message string          `json:"message"`
	}
	if json.Unmarshal(body, &parsed) == nil {
		var nested struct {
			Message string `json:"message"`
		}
		if json.Unmarshal(parsed.Error, &nested) == nil && nested.Message != "" {
			return fmt.Sprintf("upstream %d: %s", status, nested.Message)
		}
		var text string
		if json.Unmarshal(parsed.Error, &text) == nil && text != "" {
			return fmt.Sprintf("upstream %d: %s", status, text)
		}
		if parsed.Message != "" {
			return fmt.Sprintf("upstream %d: %s", status, parsed.Message)
		}
	}
	text := strings.TrimSpace(string(body))
	if len(text) > 300 {
		text = text[:300]
	}
	if text == "" {
		return fmt.Sprintf("upstream %d", status)
	}
	return fmt.Sprintf("upstream %d: %s", status, text)
}

// workRelayHandler serves one relay endpoint.
func workRelayHandler(endpoint string) func(Deps, http.ResponseWriter, *http.Request) {
	return func(d Deps, w http.ResponseWriter, r *http.Request) {
		started := time.Now()
		token := workRelayKey(r)
		if d.Auth == nil || token == "" {
			writeWorkRelayError(w, endpoint, http.StatusUnauthorized, "authentication_error", "Use the Aivory desktop work mode to access account models.")
			return
		}
		claims, err := d.Auth.ParseWorkKey(token)
		if err != nil {
			message := "Sign in to Aivory again to use account models."
			if r.Header.Get("X-Aivory-Work-Proof") == "" {
				message = "Use the Aivory desktop work mode to access account models."
			}
			writeWorkRelayError(w, endpoint, http.StatusUnauthorized, "authentication_error", message)
			return
		}
		bodyDigest := r.Header.Get("X-Aivory-Work-Body-Sha256")
		requestID := store.NewWorkUsageID()
		if failure, originalID := verifyWorkRelayProof(d, r, claims, token, bodyDigest, requestID, started); failure != "" {
			if failure == workProofTimestamp {
				w.Header().Set(workClockCorrection, r.Header.Get("X-Aivory-Work-Nonce")+":"+strconv.FormatInt(time.Now().UnixMilli(), 10))
			}
			rejectWorkRelayProof(d, w, endpoint, claims.UID, failure, originalID)
			return
		}
		user, err := workRelayUser(d, r, claims)
		if err != nil {
			writeWorkRelayError(w, endpoint, http.StatusUnauthorized, "authentication_error", "Sign in to Aivory again to use account models.")
			return
		}
		body, err := io.ReadAll(http.MaxBytesReader(w, r.Body, workRelayBodyCap))
		if err != nil {
			writeWorkRelayError(w, endpoint, http.StatusRequestEntityTooLarge, "invalid_request_error", "Request is too large.")
			return
		}
		if workBodyDigest(body) != bodyDigest {
			rejectWorkRelayProof(d, w, endpoint, user.ID, workProofBody, "")
			return
		}
		var fields map[string]json.RawMessage
		if json.Unmarshal(body, &fields) != nil || fields == nil {
			writeWorkRelayError(w, endpoint, http.StatusBadRequest, "invalid_request_error", "Request body must be a JSON object.")
			return
		}
		var modelName string
		var stream bool
		if endpoint == workEndpointGemini {
			var valid bool
			modelName, stream, valid = workGeminiOperation(r)
			if !valid {
				writeWorkRelayError(w, endpoint, http.StatusBadRequest, "invalid_request_error", "Use generateContent or streamGenerateContent with alt=sse.")
				return
			}
		} else {
			_ = json.Unmarshal(fields["model"], &modelName)
			_ = json.Unmarshal(fields["stream"], &stream)
		}
		model, err := store.GetWorkModelByName(r.Context(), d.DB, modelName)
		if err != nil || !model.Enabled {
			writeWorkRelayError(w, endpoint, http.StatusNotFound, "model_not_found", fmt.Sprintf("Model %q is not available.", modelName))
			return
		}
		if !workEndpointServes(endpoint, model.API) {
			writeWorkRelayError(w, endpoint, http.StatusBadRequest, "invalid_request_error", fmt.Sprintf("Model %q uses the %s format.", model.Model, model.API))
			return
		}
		price, period := model.PriceAt(started, store.SystemLocation(d.DB))
		periodLabel := ""
		if period != nil {
			periodLabel = period.Start + "-" + period.End
			if period.Label != "" {
				periodLabel = period.Label + " " + periodLabel
			}
		}
		ratio := workCreditsPerUSD(d)
		charge := !workPriceZero(price) && store.CreditBillingApplies(d.DB, user.Role)
		sessionID := r.Header.Get("X-Aivory-Work-Session")
		if !store.ValidWorkSessionKey(sessionID) {
			sessionID = ""
		}
		sessionTitle, _ := url.PathUnescape(r.Header.Get("X-Aivory-Work-Title"))
		sessionTitle = clipRunes(strings.TrimSpace(sessionTitle), 120)
		if sessionID == "" {
			sessionTitle = ""
		}
		usage := store.WorkUsage{
			ID: requestID, UserID: user.ID, ModelID: model.ID, Model: model.Model, ModelLabel: model.Label, API: model.API,
			Period: periodLabel, Stream: stream, CreatedAt: started.Unix(),
			WorkSessionID: sessionID, WorkSessionTitle: sessionTitle,
		}
		background := func() (context.Context, context.CancelFunc) {
			return context.WithTimeout(context.WithoutCancel(r.Context()), 15*time.Second)
		}
		if sessionTitle != "" {
			_ = store.UpdateWorkSessionTitle(r.Context(), d.DB, user.ID, sessionID, sessionTitle)
		}
		var reserved float64
		if charge {
			if ratio <= 0 {
				writeWorkRelayError(w, endpoint, http.StatusPaymentRequired, "insufficient_credits", "Credits are not enabled on this Aivory server.")
				return
			}
			estimate := workTokens{Input: workEstimatedInput(len(body), *model), Output: workOutputLimit(fields, *model)}.cost(price) * ratio
			reserved, err = reserveWorkCredits(r.Context(), d, user.ID, requestID, estimate)
			if err != nil {
				if errors.Is(err, store.ErrInsufficientCredits) {
					writeWorkRelayError(w, endpoint, http.StatusPaymentRequired, "insufficient_credits", "Not enough credits. Top up your Aivory credits to keep using account models.")
					return
				}
				writeWorkRelayError(w, endpoint, http.StatusInternalServerError, "api_error", "Credits could not be reserved.")
				return
			}
		}
		release := func() {
			if reserved > 0 {
				ctx, cancel := background()
				defer cancel()
				_ = store.ReleaseCreditReservation(ctx, d.DB, store.WorkUsageSourceType, requestID)
			}
		}

		routes, err := store.WorkRoutes(r.Context(), d.DB, *model, started.Unix(), nil)
		if err != nil || len(routes) == 0 {
			release()
			writeWorkRelayError(w, endpoint, http.StatusServiceUnavailable, "overloaded_error", "No channel is available for this model right now.")
			return
		}
		// Channel affinity: a conversation goes back to the channel that answered
		// it last, whose prompt cache is warm, instead of moving to a channel that
		// would have to write a new one. Failures there still fall over.
		session := r.Header.Get("X-Aivory-Work-Session")
		affinity := model.ChannelAffinity && store.ValidWorkSessionKey(session)
		affinityTTL := time.Duration(model.ChannelAffinityMinutes) * time.Minute
		if affinity {
			if bound := store.WorkAffinityChannel(r.Context(), d.DB, user.ID, model.ID, session, affinityTTL, started); bound != "" {
				routes = store.PreferWorkRoute(routes, bound)
			}
		}

		client := workRelayClient(d, endpoint)
		// lastError goes to the usage log for admins; clientError is what the
		// member sees, which never names a channel's address.
		lastStatus, lastError, clientError := http.StatusBadGateway, "no upstream response", "no upstream response"
		for _, route := range routes {
			if r.Context().Err() != nil {
				break
			}
			upstreamBody := body
			if endpoint != workEndpointGemini {
				upstreamBody, err = workRequestBody(fields, endpoint, model.Model, route.UpstreamModel, stream)
				if err != nil {
					lastError, clientError = err.Error(), err.Error()
					break
				}
			}
			ctx, cancel, stopClientCancel := workUpstreamContext(r.Context(), stream && (endpoint == workEndpointResponses || endpoint == workEndpointChat))
			req, err := workUpstreamRequest(ctx, route, endpoint, upstreamBody, r, stream)
			if err != nil {
				cancel()
				lastError, clientError = err.Error(), "the channel is misconfigured"
				continue
			}
			firstByte := workDefaultFirstByte
			if route.Channel.TimeoutSec > 0 {
				firstByte = time.Duration(route.Channel.TimeoutSec) * time.Second
			}
			timer := time.AfterFunc(firstByte, cancel)
			resp, err := client.Do(req)
			if err != nil && workConnectFailed(err) && ctx.Err() == nil {
				// Nothing was sent, so the same channel gets one more try before
				// the next one: a dropped connection attempt is often momentary.
				if retry, retryErr := workUpstreamRequest(ctx, route, endpoint, upstreamBody, r, stream); retryErr == nil && sleepCtx(ctx, workConnectRetryDelay) {
					resp, err = client.Do(retry)
				}
			}
			timer.Stop()
			if err != nil {
				timedOut := ctx.Err() != nil && r.Context().Err() == nil
				cancel()
				lastStatus, lastError, clientError = http.StatusBadGateway, "upstream unreachable: "+err.Error(), workUnreachableMessage(err, timedOut)
				if r.Context().Err() == nil {
					store.RecordWorkRouteResult(context.WithoutCancel(r.Context()), d.DB, model.ID, route.Channel, false)
				}
				continue
			}
			if workRetryable(resp.StatusCode) || (resp.StatusCode >= 300 && resp.StatusCode < 400) {
				detail, _ := io.ReadAll(io.LimitReader(resp.Body, workRelayErrorBodyCap))
				_ = resp.Body.Close()
				cancel()
				lastStatus, lastError = resp.StatusCode, workUpstreamMessage(resp.StatusCode, detail)
				clientError = lastError
				store.RecordWorkRouteResult(context.WithoutCancel(r.Context()), d.DB, model.ID, route.Channel, false)
				continue
			}
			usage.ChannelID, usage.HTTPStatus = route.Channel.ID, resp.StatusCode
			meter := newWorkMeter(endpoint, strings.Contains(resp.Header.Get("Content-Type"), "text/event-stream"))
			var tailTimer *time.Timer
			var endedNormally bool
			var onStreamComplete func() bool
			if stopClientCancel != nil && resp.StatusCode < 400 {
				onStreamComplete = func() bool {
					// The SDK can close its HTTP stream at [DONE] while the upstream
					// is still writing trailers or finalizing its request record.
					endedNormally = stopClientCancel()
					if endedNormally {
						tailTimer = time.AfterFunc(workStreamTailTime, cancel)
					}
					return endedNormally
				}
			}
			clientGone, readErr := workCopyResponse(w, resp, meter, &usage, started, onStreamComplete)
			if tailTimer != nil {
				tailTimer.Stop()
			}
			_ = resp.Body.Close()
			cancel()
			aborted := (clientGone || r.Context().Err() != nil) && !endedNormally

			tokens, measured := meter.tokens, meter.seen
			if !measured && resp.StatusCode < 400 && meter.contentBytes > 0 {
				// The stream ended before the upstream reported usage (usually
				// the user stopped the turn): charge an estimate.
				tokens = workTokens{Input: workEstimatedInput(len(body), *model), Output: (meter.contentBytes + 3) / 4}
				usage.Estimated = true
			}
			usage.InputTokens, usage.OutputTokens = tokens.Input, tokens.Output
			usage.CacheReadTokens, usage.CacheWriteTokens = tokens.CacheRead, tokens.CacheWrite
			usage.Cost = tokens.cost(price)
			switch {
			case resp.StatusCode >= 400:
				usage.Status, usage.Error = "error", workUpstreamMessage(resp.StatusCode, meter.raw.Bytes())
			case meter.failure != "":
				usage.Status, usage.Error = "error", meter.failure
			case aborted:
				usage.Status = "aborted"
			case readErr != nil && !meter.finished:
				usage.Status, usage.Error = "error", "upstream read: "+readErr.Error()
			case meter.sse && !meter.finished:
				usage.Status, usage.Error = "error", "upstream stream ended before its final event"
			default:
				usage.Status = "ok"
			}
			usage.DurationMS = time.Since(started).Milliseconds()
			ctxBG, cancelBG := background()
			if resp.StatusCode < 400 && usage.Status != "aborted" {
				store.RecordWorkRouteResult(ctxBG, d.DB, model.ID, route.Channel, usage.Status == "ok")
				if affinity && usage.Status == "ok" {
					store.TouchWorkAffinity(ctxBG, d.DB, user.ID, model.ID, session, route.Channel.ID, affinityTTL, time.Now())
				}
			}
			if charge {
				usage.Credits = settleWorkCredits(ctxBG, d, requestID, usage.Cost*ratio, reserved)
			}
			if err := store.InsertWorkUsage(ctxBG, d.DB, usage); err != nil && d.Logger != nil {
				d.Logger.Printf("work relay: usage log %s: %v", requestID, err)
			}
			cancelBG()
			return
		}

		release()
		usage.Status, usage.HTTPStatus, usage.Error = "error", lastStatus, lastError
		usage.DurationMS = time.Since(started).Milliseconds()
		ctxBG, cancelBG := background()
		_ = store.InsertWorkUsage(ctxBG, d.DB, usage)
		cancelBG()
		if r.Context().Err() != nil {
			return
		}
		status := http.StatusBadGateway
		if lastStatus == http.StatusTooManyRequests {
			status = http.StatusTooManyRequests
		}
		writeWorkRelayError(w, endpoint, status, "upstream_error", "The model's upstream service failed: "+clientError)
	}
}

// workCopyResponse streams the upstream answer to the client while metering it.
func workCopyResponse(w http.ResponseWriter, resp *http.Response, meter *workMeter, usage *store.WorkUsage, started time.Time, onStreamComplete func() bool) (clientGone bool, readErr error) {
	defer meter.Close()
	header := w.Header()
	for _, name := range []string{"Content-Type", "Retry-After", "X-Request-Id", "Request-Id"} {
		if value := resp.Header.Get(name); value != "" {
			header.Set(name, value)
		}
	}
	header.Set("Cache-Control", "no-cache")
	if meter.sse {
		header.Set("X-Accel-Buffering", "no")
	}
	w.WriteHeader(resp.StatusCode)
	flusher, _ := w.(http.Flusher)
	buf := make([]byte, 32<<10)
	downstreamOpen := true
	keepReading := false
	tailBytes := 0
	for {
		n, err := resp.Body.Read(buf)
		if n > 0 {
			if keepReading {
				tailBytes += n
				if tailBytes > workStreamTailCap {
					return false, nil
				}
			}
			if usage.FirstByteMS == 0 {
				usage.FirstByteMS = max(time.Since(started).Milliseconds(), 1)
			}
			meter.Write(buf[:n])
			if meter.streamComplete && onStreamComplete != nil {
				keepReading = onStreamComplete()
				onStreamComplete = nil
			}
			if downstreamOpen {
				if _, writeErr := w.Write(buf[:n]); writeErr != nil {
					if !keepReading {
						return true, nil
					}
					downstreamOpen = false
				} else if flusher != nil {
					flusher.Flush()
				}
			}
		}
		if err == io.EOF {
			return false, nil
		}
		if err != nil {
			return false, err
		}
	}
}

// ---- Usage metering ---------------------------------------------------------------

// workMeter reads token usage out of the upstream answer as it streams by: SSE
// events for streamed answers, the JSON document otherwise.
type workMeter struct {
	endpoint         string
	sse              bool
	pending          []byte
	raw              bytes.Buffer
	tokens           workTokens
	seen             bool
	finished         bool
	failure          string
	contentBytes     int
	gemini           workGeminiUsage
	terminalFrame    bool
	chatFrameHasData bool
	streamComplete   bool
}

func newWorkMeter(endpoint string, sse bool) *workMeter {
	return &workMeter{endpoint: endpoint, sse: sse}
}

func (m *workMeter) Write(chunk []byte) {
	if !m.sse {
		if m.raw.Len()+len(chunk) <= workRelayMeterCap {
			m.raw.Write(chunk)
		}
		return
	}
	if m.raw.Len() < workRelayErrorBodyCap {
		m.raw.Write(chunk[:min(len(chunk), workRelayErrorBodyCap-m.raw.Len())])
	}
	m.pending = append(m.pending, chunk...)
	for {
		index := bytes.IndexByte(m.pending, '\n')
		if index < 0 {
			if len(m.pending) > workRelayMeterCap {
				m.pending = m.pending[:0]
			}
			return
		}
		m.line(bytes.TrimRight(m.pending[:index], "\r"))
		m.pending = m.pending[index+1:]
	}
}

func (m *workMeter) Close() {
	if m.sse {
		if len(m.pending) > 0 {
			m.line(bytes.TrimRight(m.pending, "\r"))
			m.pending = nil
		}
		return
	}
	m.event(m.raw.Bytes(), true)
}

func (m *workMeter) line(line []byte) {
	if len(line) == 0 {
		if m.terminalFrame {
			m.streamComplete = true
			m.finished = true
		}
		m.terminalFrame = false
		m.chatFrameHasData = false
		return
	}
	data, ok := bytes.CutPrefix(line, []byte("data:"))
	if !ok {
		return
	}
	data = bytes.TrimSpace(data)
	if m.endpoint == workEndpointChat {
		// The SDK disconnects at a standalone [DONE] frame. A finish_reason
		// can precede the usage chunk and still permits a normal user abort.
		m.terminalFrame = !m.chatFrameHasData && bytes.Equal(data, []byte("[DONE]"))
		m.chatFrameHasData = true
	}
	if bytes.Equal(data, []byte("[DONE]")) {
		return
	}
	if len(data) == 0 {
		return
	}
	m.event(data, false)
}

// Stream errors can arrive after HTTP 200. Keep only the upstream error message.
func (m *workMeter) frameError(raw json.RawMessage, failed bool, message string) {
	if !failed && (len(raw) == 0 || string(raw) == "null") {
		return
	}
	var detail struct{ Message string }
	if json.Unmarshal(raw, &detail) == nil && detail.Message != "" {
		message = detail.Message
	}
	if message == "" {
		message = "upstream stream reported an error"
	}
	m.failure, _ = truncateRunes(message, 500)
}

type workChatUsage struct {
	PromptTokens        int `json:"prompt_tokens"`
	CompletionTokens    int `json:"completion_tokens"`
	PromptCacheHit      int `json:"prompt_cache_hit_tokens"`
	PromptTokensDetails struct {
		CachedTokens     int `json:"cached_tokens"`
		CacheWriteTokens int `json:"cache_write_tokens"`
	} `json:"prompt_tokens_details"`
}

func (u workChatUsage) tokens() workTokens {
	cached := u.PromptTokensDetails.CachedTokens
	if cached == 0 {
		cached = u.PromptCacheHit
	}
	write := u.PromptTokensDetails.CacheWriteTokens
	return workTokens{Input: max(u.PromptTokens-cached-write, 0), Output: u.CompletionTokens, CacheRead: cached, CacheWrite: write}
}

type workResponsesUsage struct {
	InputTokens        int `json:"input_tokens"`
	OutputTokens       int `json:"output_tokens"`
	InputTokensDetails struct {
		CachedTokens int `json:"cached_tokens"`
	} `json:"input_tokens_details"`
}

func (u workResponsesUsage) tokens() workTokens {
	cached := u.InputTokensDetails.CachedTokens
	return workTokens{Input: max(u.InputTokens-cached, 0), Output: u.OutputTokens, CacheRead: cached}
}

type workMessagesUsage struct {
	InputTokens              *int `json:"input_tokens"`
	OutputTokens             *int `json:"output_tokens"`
	CacheCreationInputTokens *int `json:"cache_creation_input_tokens"`
	CacheReadInputTokens     *int `json:"cache_read_input_tokens"`
}

func (m *workMeter) applyMessagesUsage(usage *workMessagesUsage) {
	if usage == nil {
		return
	}
	m.seen = true
	if usage.InputTokens != nil {
		m.tokens.Input = *usage.InputTokens
	}
	if usage.OutputTokens != nil {
		m.tokens.Output = *usage.OutputTokens
	}
	if usage.CacheCreationInputTokens != nil {
		m.tokens.CacheWrite = *usage.CacheCreationInputTokens
	}
	if usage.CacheReadInputTokens != nil {
		m.tokens.CacheRead = *usage.CacheReadInputTokens
	}
}

func (m *workMeter) event(data []byte, document bool) {
	switch m.endpoint {
	case workEndpointGemini:
		m.geminiEvent(data)
	case workEndpointChat:
		var chunk struct {
			Error   json.RawMessage `json:"error"`
			Usage   *workChatUsage  `json:"usage"`
			Choices []struct {
				FinishReason string `json:"finish_reason"`
				Delta        struct {
					Content          string `json:"content"`
					ReasoningContent string `json:"reasoning_content"`
					Reasoning        string `json:"reasoning"`
				} `json:"delta"`
			} `json:"choices"`
		}
		if json.Unmarshal(data, &chunk) != nil {
			return
		}
		m.frameError(chunk.Error, false, "")
		if chunk.Usage != nil && (chunk.Usage.PromptTokens > 0 || chunk.Usage.CompletionTokens > 0) {
			m.tokens, m.seen = chunk.Usage.tokens(), true
		}
		for _, choice := range chunk.Choices {
			if choice.FinishReason != "" {
				m.finished = true
			}
			m.contentBytes += len(choice.Delta.Content) + len(choice.Delta.ReasoningContent) + len(choice.Delta.Reasoning)
		}
	case workEndpointResponses:
		var event struct {
			Type     string              `json:"type"`
			Error    json.RawMessage     `json:"error"`
			Message  string              `json:"message"`
			Delta    json.RawMessage     `json:"delta"`
			Usage    *workResponsesUsage `json:"usage"`
			Response *struct {
				Error json.RawMessage     `json:"error"`
				Usage *workResponsesUsage `json:"usage"`
			} `json:"response"`
		}
		if json.Unmarshal(data, &event) != nil {
			return
		}
		failed := event.Type == "response.failed" || event.Type == "error"
		if failed && event.Response != nil && len(event.Response.Error) != 0 {
			event.Error = event.Response.Error
		}
		m.frameError(event.Error, failed, event.Message)
		if !document && event.Response != nil && (failed || event.Type == "response.completed" || event.Type == "response.incomplete") {
			m.terminalFrame = true
		}
		if event.Response != nil && event.Response.Usage != nil {
			m.tokens, m.seen = event.Response.Usage.tokens(), true
		} else if document && event.Usage != nil {
			m.tokens, m.seen = event.Usage.tokens(), true
		}
		m.contentBytes += len(event.Delta)
	case workEndpointMessages:
		var event struct {
			Type    string             `json:"type"`
			Error   json.RawMessage    `json:"error"`
			Usage   *workMessagesUsage `json:"usage"`
			Message *struct {
				Usage *workMessagesUsage `json:"usage"`
			} `json:"message"`
			Delta struct {
				Text        string `json:"text"`
				Thinking    string `json:"thinking"`
				PartialJSON string `json:"partial_json"`
			} `json:"delta"`
		}
		if json.Unmarshal(data, &event) != nil {
			return
		}
		m.frameError(event.Error, event.Type == "error", "")
		if event.Type == "message_stop" {
			m.finished = true
		}
		if event.Message != nil {
			m.applyMessagesUsage(event.Message.Usage)
		}
		m.applyMessagesUsage(event.Usage)
		m.contentBytes += len(event.Delta.Text) + len(event.Delta.Thinking) + len(event.Delta.PartialJSON)
	}
}
