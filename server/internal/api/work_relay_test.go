package api

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"errors"
	"io"
	"log"
	"math"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	authsvc "aivory/server/internal/auth"
	"aivory/server/internal/cache"
	"aivory/server/internal/store"
)

type workUpstream struct {
	*httptest.Server
	mu                    sync.Mutex
	bodies                map[string][]map[string]any
	auth                  map[string][]string
	queries               []string
	chatClientClosed      chan struct{}
	chatDone              chan error
	responsesClientClosed chan struct{}
	responsesDone         chan error
	flakyDown             bool
}

func (u *workUpstream) setFlakyDown(down bool) {
	u.mu.Lock()
	defer u.mu.Unlock()
	u.flakyDown = down
}

func startWorkUpstream(t *testing.T) *workUpstream {
	t.Helper()
	upstream := &workUpstream{
		bodies: map[string][]map[string]any{}, auth: map[string][]string{},
		chatClientClosed: make(chan struct{}), chatDone: make(chan error, 1),
		responsesClientClosed: make(chan struct{}), responsesDone: make(chan error, 1),
	}
	upstream.Server = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		raw, _ := io.ReadAll(r.Body)
		var body map[string]any
		_ = json.Unmarshal(raw, &body)
		upstream.mu.Lock()
		upstream.bodies[r.URL.Path] = append(upstream.bodies[r.URL.Path], body)
		upstream.queries = append(upstream.queries, r.URL.RawQuery)
		upstream.auth[r.URL.Path] = append(upstream.auth[r.URL.Path], r.Header.Get("Authorization")+"|"+r.Header.Get("x-api-key")+"|"+r.Header.Get("anthropic-version")+"|"+r.Header.Get("X-Team"))
		flakyDown := upstream.flakyDown
		upstream.mu.Unlock()
		path := r.URL.Path
		if path == "/flaky/chat/completions" {
			path = "/good/chat/completions"
			if flakyDown {
				path = "/bad/chat/completions"
			}
		}
		switch path {
		case "/bad/chat/completions":
			http.Error(w, `{"error":{"message":"overloaded"}}`, http.StatusInternalServerError)
		case "/good/chat/completions":
			w.Header().Set("Content-Type", "text/event-stream")
			flusher := w.(http.Flusher)
			if body["user"] == "stop-at-finish" {
				_, _ = io.WriteString(w, `data: {"choices":[{"delta":{"content":"hello"},"finish_reason":"stop"}]}`+"\n\n")
				flusher.Flush()
				select {
				case <-r.Context().Done():
					upstream.chatDone <- r.Context().Err()
				case <-time.After(time.Second):
					upstream.chatDone <- context.DeadlineExceeded
				}
				return
			}
			for _, line := range []string{
				`{"choices":[{"delta":{"content":"Hel"}}]}`,
				`{"choices":[{"delta":{"content":"lo"}}]}`,
				`{"choices":[],"usage":{"prompt_tokens":1000,"completion_tokens":500,"prompt_tokens_details":{"cached_tokens":200}}}`,
				`[DONE]`,
			} {
				_, _ = io.WriteString(w, "data: "+line+"\n\n")
				flusher.Flush()
			}
			if body["user"] == "close-at-done" {
				select {
				case <-upstream.chatClientClosed:
					_, _ = io.WriteString(w, ": tail\n\n")
					upstream.chatDone <- r.Context().Err()
				case <-r.Context().Done():
					upstream.chatDone <- r.Context().Err()
				case <-time.After(time.Second):
					upstream.chatDone <- context.DeadlineExceeded
				}
			}
		case "/good/messages":
			w.Header().Set("Content-Type", "application/json")
			_, _ = io.WriteString(w, `{"id":"msg_1","type":"message","content":[{"type":"text","text":"ok"}],"usage":{"input_tokens":100,"output_tokens":20,"cache_read_input_tokens":40,"cache_creation_input_tokens":10}}`)
		case "/strict/responses":
			input, _ := body["input"].([]any)
			var ready bool
			if len(input) == 6 {
				item, _ := input[1].(map[string]any)
				content, _ := item["content"].([]any)
				ready = len(content) > 0
			}
			if !ready {
				http.Error(w, `{"error":{"message":"The reasoning_text in the thinking mode must be passed back to the API."}}`, http.StatusBadRequest)
				return
			}
			w.Header().Set("Content-Type", "text/event-stream")
			_, _ = io.WriteString(w, `data: {"type":"response.completed","response":{"usage":{"input_tokens":10,"output_tokens":5}}}`+"\n\ndata: [DONE]\n\n")
		case "/good/responses":
			if body["stream"] == true {
				w.Header().Set("Content-Type", "text/event-stream")
				if body["input"] == "short body" {
					w.Header().Set("Content-Length", "1024")
				}
				_, _ = io.WriteString(w, "data: {\"type\":\"response.output_text.delta\",\"delta\":\"Hello\"}\n\n")
				switch body["input"] {
				case "failed frame":
					_, _ = io.WriteString(w, `data: {"type":"response.failed","response":{"error":{"message":"provider stopped"},"usage":{"input_tokens":11,"output_tokens":3}}}`+"\n\n")
					return
				case "missing final frame", "short body":
					return
				}
				if body["input"] == "stop during generation" {
					w.(http.Flusher).Flush()
					select {
					case <-r.Context().Done():
						upstream.responsesDone <- r.Context().Err()
					case <-time.After(time.Second):
						upstream.responsesDone <- context.DeadlineExceeded
					}
					return
				}
				_, _ = io.WriteString(w, "data: {\"type\":\"response.completed\",\"response\":{\"usage\":{\"input_tokens\":10,\"output_tokens\":5}}}\n\ndata: [DONE]\n\n")
				w.(http.Flusher).Flush()
				select {
				case <-r.Context().Done():
					upstream.responsesDone <- r.Context().Err()
					return
				case <-upstream.responsesClientClosed:
				}
				select {
				case <-r.Context().Done():
					upstream.responsesDone <- r.Context().Err()
				case <-time.After(50 * time.Millisecond):
					_, _ = io.WriteString(w, ": upstream finished\n\n")
					upstream.responsesDone <- nil
				}
				return
			}
			w.Header().Set("Content-Type", "application/json")
			_, _ = io.WriteString(w, `{"error":{"message":"bad tool schema"}}`)
		case "/bad/models/gemini-3.1-pro-preview:streamGenerateContent":
			http.Redirect(w, r, "/good/models/gemini-3.1-pro-preview:streamGenerateContent?alt=sse", http.StatusTemporaryRedirect)
		case "/bad/models/gemini-3.1-pro-preview:generateContent":
			http.Error(w, `{"error":{"message":"busy"}}`, http.StatusTooManyRequests)
		case "/good/models/gemini-3.1-pro-preview:streamGenerateContent", "/good/models/gemini-3.1-pro-preview:generateContent":
			if r.Header.Get("x-goog-api-key") != "sk-good" || r.Header.Get("Authorization") != "" || r.Header.Get("X-Aivory-Work-Proof") != "" ||
				r.Header.Get("x-api-key") != "" || r.Header.Get("X-Team") != "core" {
				http.Error(w, "invalid upstream headers", http.StatusBadRequest)
				return
			}
			if strings.HasSuffix(r.URL.Path, ":streamGenerateContent") {
				if r.URL.RawQuery != "alt=sse" {
					http.Error(w, "invalid upstream query", http.StatusBadRequest)
					return
				}
				w.Header().Set("Content-Type", "text/event-stream")
				for _, frame := range []string{
					`{"candidates":[{"content":{"role":"model","parts":[{"thought":true,"text":"Thinking"}]}}],"usageMetadata":{"promptTokenCount":1000,"cachedContentTokenCount":200,"thoughtsTokenCount":30}}`,
					`{"candidates":[{"finishReason":"STOP","content":{"role":"model","parts":[{"functionCall":{"name":"read","args":{"path":"README.md"}},"thoughtSignature":"opaque"}]}}],"usageMetadata":{"promptTokenCount":1000,"candidatesTokenCount":70,"toolUsePromptTokenCount":40}}`,
				} {
					_, _ = io.WriteString(w, "data: "+frame+"\n\n")
					w.(http.Flusher).Flush()
				}
				return
			}
			w.Header().Set("Content-Type", "application/json")
			_, _ = io.WriteString(w, `{"candidates":[{"content":{"parts":[{"text":"Hello"}]}}],"usageMetadata":{"promptTokenCount":120,"cachedContentTokenCount":20,"candidatesTokenCount":25,"thoughtsTokenCount":5}}`)
		default:
			http.NotFound(w, r)
		}
	}))
	t.Cleanup(upstream.Close)
	return upstream
}

func (u *workUpstream) calls(path string) []map[string]any {
	u.mu.Lock()
	defer u.mu.Unlock()
	return append([]map[string]any(nil), u.bodies[path]...)
}

type workDisconnectingWriter struct {
	*httptest.ResponseRecorder
	needle string
	cancel func()
}

func (w *workDisconnectingWriter) Write(p []byte) (int, error) {
	n, err := w.ResponseRecorder.Write(p)
	if strings.Contains(w.Body.String(), w.needle) {
		w.cancel()
		return n, context.Canceled
	}
	return n, err
}

func TestWorkRelayForwardsMetersBillsAndFailsOver(t *testing.T) {
	store.InvalidateConfig()
	t.Cleanup(store.InvalidateConfig)
	db := openMigrated(t, filepath.Join(t.TempDir(), "work-relay.db"))
	t.Cleanup(func() { _ = db.Close() })
	mustExec(t, db, `INSERT INTO users(id,email,name,password_hash,role,status,credits_permanent,credits_permanent_micros) VALUES
		('u1','u1@example.test','Member','h','user','active',100,100000000),
		('u2','u2@example.test','Broke','h','user','active',0,0),
		('a1','a1@example.test','Admin','h','admin','active',0,0)`)
	if err := store.SetSetting(db, "credits_per_usd", 10); err != nil {
		t.Fatal(err)
	}
	upstream := startWorkUpstream(t)
	c := cache.NewMemory()
	var serverLog bytes.Buffer
	d := Deps{DB: db, Cache: c, Auth: authsvc.New("work-relay-test-secret-32-bytes!!", time.Hour, 24*time.Hour, c),
		WorkHTTPClient: upstream.Client(), Logger: log.New(&serverLog, "", 0)}
	ctx := context.Background()

	bad, err := store.CreateWorkChannel(ctx, db, store.WorkChannel{Name: "Bad", BaseURL: upstream.URL + "/bad", APIKey: "sk-bad", Enabled: true})
	if err != nil {
		t.Fatal(err)
	}
	good, err := store.CreateWorkChannel(ctx, db, store.WorkChannel{Name: "Good", BaseURL: upstream.URL + "/good", APIKey: "sk-good", Headers: map[string]string{"X-Team": "core"}, Enabled: true})
	if err != nil {
		t.Fatal(err)
	}
	chat, err := store.CreateWorkModel(ctx, db, store.WorkModel{
		Model: "aivory-chat", Label: "Aivory Chat", API: store.WorkAPIChat, ContextWindow: 128000, Enabled: true,
		Price:    store.WorkPrice{Input: 2, Output: 8, CacheRead: 0.5},
		Channels: []store.WorkModelChannel{{ChannelID: bad.ID, UpstreamModel: "gpt-up", Priority: 1, Weight: 1}, {ChannelID: good.ID, UpstreamModel: "gpt-up", Priority: 2, Weight: 1}},
	})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := store.CreateWorkModel(ctx, db, store.WorkModel{
		Model: "aivory-claude", Label: "Aivory Claude", API: store.WorkAPIMessages, ContextWindow: 200000, Enabled: true,
		Price:    store.WorkPrice{Input: 3, Output: 15, CacheRead: 0.3, CacheWrite: 3.75},
		Channels: []store.WorkModelChannel{{ChannelID: good.ID, UpstreamModel: "claude-up", Priority: 1, Weight: 1}},
	}); err != nil {
		t.Fatal(err)
	}
	if _, err := store.CreateWorkModel(ctx, db, store.WorkModel{
		Model: "aivory-resp", Label: "Aivory Responses", API: store.WorkAPIResponses, ContextWindow: 200000, Enabled: true,
		Price:    store.WorkPrice{Input: 1, Output: 1},
		Channels: []store.WorkModelChannel{{ChannelID: good.ID, Priority: 1, Weight: 1}},
	}); err != nil {
		t.Fatal(err)
	}
	if _, err := store.CreateWorkModel(ctx, db, store.WorkModel{
		Model: "aivory-gemini", Label: "Aivory Gemini", API: store.WorkAPIGemini, ContextWindow: 1000000, Enabled: true,
		Price: store.WorkPrice{Input: 2, Output: 8, CacheRead: 0.5},
		Channels: []store.WorkModelChannel{
			{ChannelID: bad.ID, UpstreamModel: "gemini-3.1-pro-preview", Priority: 1, Weight: 1},
			{ChannelID: good.ID, UpstreamModel: "gemini-3.1-pro-preview", Priority: 2, Weight: 1},
		},
	}); err != nil {
		t.Fatal(err)
	}

	pub, priv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	mx := newMux()
	mx.handle(http.MethodPost, "/api/work/key", requireAuth(d, issueWorkKeyHandler))
	mx.handle(http.MethodPost, "/api/work/v1/chat/completions", wrap(d, workRelayHandler(workEndpointChat)))
	mx.handle(http.MethodPost, "/api/work/v1/messages", wrap(d, workRelayHandler(workEndpointMessages)))
	mx.handle(http.MethodPost, "/api/work/v1/responses", wrap(d, workRelayHandler(workEndpointResponses)))
	mx.handle(http.MethodPost, "/api/work/v1beta/models/:operation", wrap(d, workRelayHandler(workEndpointGemini)))
	send := func(req *http.Request) *httptest.ResponseRecorder {
		recorder := httptest.NewRecorder()
		mx.ServeHTTP(recorder, req)
		return recorder
	}
	workKey := func(userID string) (string, string) {
		user, err := store.FindUserByID(ctx, db, userID)
		if err != nil {
			t.Fatal(err)
		}
		access := issueBoundTestAccessTokenWithSession(t, db, d.Auth, user, "session-"+userID)
		signingKey, err := d.Auth.RequestSigningKey("session-" + userID)
		if err != nil {
			t.Fatal(err)
		}
		body, _ := json.Marshal(map[string]string{"public_key": base64.RawURLEncoding.EncodeToString(pub)})
		unsigned := httptest.NewRequest(http.MethodPost, "/api/work/key", strings.NewReader(string(body)))
		unsigned.Header.Set("Authorization", "Bearer "+access)
		if rec := send(unsigned); rec.Code != http.StatusForbidden {
			t.Fatalf("bearer-only credential issuance: %d", rec.Code)
		}
		req := httptest.NewRequest(http.MethodPost, "/api/work/key", strings.NewReader(string(body)))
		attachRequestProof(req, access, signingKey, time.Now().Unix(), "work-issuance-12345678", http.MethodPost, "/work/key", requestProofTestDevice, requestProofDigest(body))
		result := send(req)
		var issued struct {
			Key        string `json:"key"`
			ExpiresAt  int64  `json:"expires_at"`
			ServerTime int64  `json:"server_time"`
		}
		if result.Code != http.StatusOK || json.Unmarshal(result.Body.Bytes(), &issued) != nil || issued.Key == "" ||
			issued.ExpiresAt <= time.Now().Unix() || issued.ExpiresAt > time.Now().Add(workKeyTTL).Unix() {
			t.Fatalf("issue work credential: %d %s", result.Code, result.Body.String())
		}
		if _, err := d.Auth.ParseAccess(issued.Key); err == nil {
			t.Fatal("work credential accepted as access token")
		}
		if remaining := issued.ExpiresAt*1000 - issued.ServerTime; remaining < (workKeyTTL-2*time.Second).Milliseconds() || remaining > workKeyTTL.Milliseconds() {
			t.Fatalf("work credential lifetime from server time = %d ms", remaining)
		}
		return issued.Key, access
	}
	memberKey, memberAccess := workKey("u1")
	brokeKey, _ := workKey("u2")
	adminKey, _ := workKey("a1")

	signRelay := func(req *http.Request, body string, key ed25519.PrivateKey, at time.Time) {
		nonce := req.Header.Get("X-Aivory-Work-Nonce")
		if nonce == "" {
			random := make([]byte, 18)
			if _, err := rand.Read(random); err != nil {
				t.Fatal(err)
			}
			nonce = base64.RawURLEncoding.EncodeToString(random)
		}
		ts := strconv.FormatInt(at.Unix(), 10)
		req.Header.Set("X-Aivory-Work-Time", ts)
		req.Header.Set("X-Aivory-Work-Nonce", nonce)
		req.Header.Set("X-Aivory-Work-Target", req.URL.RequestURI())
		digest := workBodyDigest([]byte(body))
		req.Header.Set("X-Aivory-Work-Body-Sha256", digest)
		message := workProofMessage(ts, nonce, req.Method, req.URL.RequestURI(), workRelayKey(req), digest)
		req.Header.Set("X-Aivory-Work-Proof", base64.RawURLEncoding.EncodeToString(ed25519.Sign(key, []byte(message))))
	}
	relay := func(path, body string, header map[string]string) *httptest.ResponseRecorder {
		req := httptest.NewRequest(http.MethodPost, path, strings.NewReader(body))
		req.Header.Set("Content-Type", "application/json")
		for name, value := range header {
			req.Header.Set(name, value)
		}
		signRelay(req, body, priv, time.Now())
		return send(req)
	}
	usageRows := func() []store.WorkUsage {
		rows, _, err := store.ListWorkUsage(ctx, db, store.WorkUsageFilter{Limit: 50})
		if err != nil {
			t.Fatal(err)
		}
		return rows
	}

	// Streamed Chat Completions: the failing first channel is skipped, the
	// model id is swapped, usage is requested, and the reported usage billed.
	recorder := relay("/api/work/v1/chat/completions", `{"model":"aivory-chat","stream":true,"messages":[{"role":"user","content":"hi"}],"temperature":0.3}`,
		map[string]string{"Authorization": "Bearer " + memberKey, "Accept": "text/event-stream", "X-Aivory-Work-Session": "work-test-session", "X-Aivory-Work-Title": "%E4%BF%AE%E5%A4%8D%E7%99%BB%E5%BD%95"})
	if recorder.Code != http.StatusOK || !strings.Contains(recorder.Body.String(), `"content":"lo"`) || !strings.Contains(recorder.Body.String(), "[DONE]") {
		t.Fatalf("stream: %d %s", recorder.Code, recorder.Body.String())
	}
	if got := recorder.Header().Get("Content-Type"); got != "text/event-stream" {
		t.Fatalf("content type = %q", got)
	}
	if len(upstream.calls("/bad/chat/completions")) != 1 {
		t.Fatalf("bad channel was not tried first")
	}
	forwarded := upstream.calls("/good/chat/completions")[0]
	if forwarded["model"] != "gpt-up" || forwarded["temperature"] != 0.3 || forwarded["stream_options"].(map[string]any)["include_usage"] != true {
		t.Fatalf("forwarded body = %#v", forwarded)
	}
	if got := upstream.auth["/good/chat/completions"][0]; got != "Bearer sk-good|||core" {
		t.Fatalf("upstream auth = %q", got)
	}
	rows := usageRows()
	if len(rows) != 1 {
		t.Fatalf("usage rows = %+v", rows)
	}
	row := rows[0]
	if row.WorkSessionID != "work-test-session" || row.WorkSessionTitle != "修复登录" {
		t.Fatalf("missing work task association: %+v", row)
	}
	// (800×2 + 500×8 + 200×0.5) / 1M USD × 10 credits/USD
	if row.Status != "ok" || row.ChannelID != good.ID || row.InputTokens != 800 || row.CacheReadTokens != 200 || row.OutputTokens != 500 ||
		!row.Stream || row.Estimated || math.Abs(row.Credits-0.057) > 1e-9 || math.Abs(row.Cost-0.0057) > 1e-12 || row.FirstByteMS <= 0 {
		t.Fatalf("usage row = %+v", row)
	}
	balance, err := store.GetCreditBalance(ctx, db, "u1")
	if err != nil || math.Abs(balance.Available-(100-0.057)) > 1e-6 {
		t.Fatalf("balance = %+v err=%v", balance, err)
	}
	refreshed, _ := store.GetWorkModel(ctx, db, chat.ID)
	if refreshed.Channels[0].ConsecutiveErrors != 1 || refreshed.Channels[1].ConsecutiveErrors != 0 {
		t.Fatalf("breaker = %+v", refreshed.Channels)
	}

	// Anthropic Messages, not streamed, authenticated with x-api-key.
	recorder = relay("/api/work/v1/messages?beta=true", `{"model":"aivory-claude","max_tokens":64,"messages":[{"role":"user","content":"hi"}]}`,
		map[string]string{"x-api-key": memberKey, "anthropic-version": "2023-06-01", "anthropic-beta": "prompt-caching"})
	if recorder.Code != http.StatusOK || !strings.Contains(recorder.Body.String(), `"msg_1"`) {
		t.Fatalf("messages: %d %s", recorder.Code, recorder.Body.String())
	}
	if got := upstream.auth["/good/messages"][0]; got != "|sk-good|2023-06-01|core" {
		t.Fatalf("anthropic auth = %q", got)
	}
	if upstream.queries[len(upstream.queries)-1] != "beta=true" {
		t.Fatalf("query not forwarded: %q", upstream.queries)
	}
	if upstream.calls("/good/messages")[0]["model"] != "claude-up" {
		t.Fatalf("anthropic body = %#v", upstream.calls("/good/messages")[0])
	}
	row = usageRows()[0]
	if row.Model != "aivory-claude" || row.InputTokens != 100 || row.OutputTokens != 20 || row.CacheReadTokens != 40 || row.CacheWriteTokens != 10 || row.Stream {
		t.Fatalf("anthropic usage = %+v", row)
	}

	// Some upstreams send an error document with HTTP 200. Keep the wire response and log the failure.
	recorder = relay("/api/work/v1/responses", `{"model":"aivory-resp","input":"hi"}`, map[string]string{"Authorization": "Bearer " + memberKey})
	if usage := usageRows()[0]; recorder.Code != http.StatusOK || usage.Status != "error" || usage.Error != "bad tool schema" || usage.Credits != 0 {
		t.Fatalf("responses: %d, usage %+v", recorder.Code, usage)
	}
	if forwardedResp := upstream.calls("/good/responses")[0]; forwardedResp["model"] != "aivory-resp" {
		t.Fatalf("responses fell back to the client model id: %#v", forwardedResp)
	}

	// The wrong endpoint for a model's format, an unknown model, and keys that
	// are not work keys are refused before any upstream call.
	if recorder := relay("/api/work/v1/chat/completions", `{"model":"aivory-claude","messages":[]}`, map[string]string{"Authorization": "Bearer " + memberKey}); recorder.Code != http.StatusBadRequest {
		t.Fatalf("format mismatch: %d %s", recorder.Code, recorder.Body.String())
	}
	if recorder := relay("/api/work/v1/chat/completions", `{"model":"nope","messages":[]}`, map[string]string{"Authorization": "Bearer " + memberKey}); recorder.Code != http.StatusNotFound {
		t.Fatalf("unknown model: %d", recorder.Code)
	}
	if recorder := relay("/api/work/v1/chat/completions", `{"model":"aivory-chat","messages":[]}`, map[string]string{"Authorization": "Bearer " + memberAccess}); recorder.Code != http.StatusUnauthorized {
		t.Fatalf("access token accepted as a work key: %d", recorder.Code)
	}
	recorder = relay("/api/work/v1/messages", `{"model":"aivory-claude","messages":[]}`, map[string]string{"x-api-key": "garbage"})
	if recorder.Code != http.StatusUnauthorized || !strings.Contains(recorder.Body.String(), `"type":"error"`) {
		t.Fatalf("bad key: %d %s", recorder.Code, recorder.Body.String())
	}

	// No credits: 402 in the endpoint's error format, and nothing forwarded.
	before := len(upstream.calls("/good/messages"))
	recorder = relay("/api/work/v1/messages", `{"model":"aivory-claude","max_tokens":64,"messages":[]}`, map[string]string{"x-api-key": brokeKey})
	if recorder.Code != http.StatusPaymentRequired || !strings.Contains(recorder.Body.String(), `"insufficient_credits"`) || len(upstream.calls("/good/messages")) != before {
		t.Fatalf("broke: %d %s", recorder.Code, recorder.Body.String())
	}

	const relayPath = "/api/work/v1/messages"
	const relayBody = `{"model":"aivory-claude","max_tokens":64,"messages":[]}`
	request := func(path, body, token string) *http.Request {
		req := httptest.NewRequest(http.MethodPost, path, strings.NewReader(body))
		req.Header.Set("x-api-key", token)
		return req
	}
	_, unrelated, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct {
		name   string
		reason workProofFailure
	}{
		{"copied key", workProofMalformed},
		{"wrong private key", workProofSignature},
		{"old proof with wrong private key", workProofSignature},
		{"old proof", workProofTimestamp},
		{"different body", workProofBody},
		{"different target", workProofTarget},
		{"different credential", workProofSignature},
	} {
		req := request(relayPath, relayBody, memberKey)
		userID := "u1"
		switch tc.name {
		case "copied key":
			req.Header.Set("User-Agent", "Aivory-Work")
			req.Header.Set("X-Device-Id", requestProofTestDevice)
		case "wrong private key":
			signRelay(req, relayBody, unrelated, time.Now())
		case "old proof with wrong private key":
			signRelay(req, relayBody, unrelated, time.Now().Add(-2*workProofWindow))
		case "old proof":
			signRelay(req, relayBody, priv, time.Now().Add(-2*workProofWindow))
		case "different body":
			signRelay(req, relayBody+" ", priv, time.Now())
		case "different target":
			signed := request(relayPath+"?beta=true", relayBody, memberKey)
			signRelay(signed, relayBody, priv, time.Now())
			req.Header = signed.Header
		case "different credential":
			signRelay(req, relayBody, priv, time.Now())
			req.Header.Set("x-api-key", adminKey)
			userID = "a1"
		}
		rec := send(req)
		if rec.Code != http.StatusUnauthorized || len(upstream.calls("/good/messages")) != before {
			t.Fatalf("%s reached relay: %d %s", tc.name, rec.Code, rec.Body.String())
		}
		if correction := rec.Header().Get(workClockCorrection); (correction != "") != (tc.reason == workProofTimestamp) {
			t.Fatalf("%s returned an unexpected time correction: %q", tc.name, correction)
		}
		requestID := rec.Header().Get("X-Request-ID")
		if requestID == "" || !strings.Contains(rec.Body.String(), requestID) ||
			!strings.Contains(serverLog.String(), "request_id="+requestID+" endpoint=\"messages\" user_id="+strconv.Quote(userID)+" status=401 reason="+strconv.Quote(string(tc.reason))) {
			t.Fatalf("%s is missing its relay proof diagnostics: %s", tc.name, rec.Body.String())
		}
	}

	admin := request(relayPath, relayBody, adminKey)
	signRelay(admin, relayBody, priv, time.Now().Add(-2*workProofWindow))
	nonce := admin.Header.Get("X-Aivory-Work-Nonce")
	rejected := send(admin)
	correction := strings.TrimPrefix(rejected.Header().Get(workClockCorrection), nonce+":")
	serverTime, err := strconv.ParseInt(correction, 10, 64)
	if rejected.Code != http.StatusUnauthorized || err != nil || time.Since(time.UnixMilli(serverTime)) > time.Second ||
		len(upstream.calls("/good/messages")) != before {
		t.Fatalf("clock rejection: %d %s", rejected.Code, rejected.Body.String())
	}
	admin = request(relayPath, relayBody, adminKey)
	admin.Header.Set("X-Aivory-Work-Nonce", nonce)
	signRelay(admin, relayBody, priv, time.Now())
	replay := request(relayPath, relayBody, adminKey)
	replay.Header.Set("X-Aivory-Work-Nonce", nonce)
	signRelay(replay, relayBody, priv, time.Now().Add(time.Second))
	if rec := send(admin); rec.Code != http.StatusOK || usageRows()[0].Credits != 0 {
		t.Fatalf("admin exemption: %d %s", rec.Code, rec.Body.String())
	}
	originalID := usageRows()[0].ID
	staleReplay := request(relayPath, relayBody, adminKey)
	staleReplay.Header.Set("X-Aivory-Work-Nonce", nonce)
	signRelay(staleReplay, relayBody, priv, time.Now().Add(-2*workProofWindow))
	for _, copy := range []*http.Request{replay, staleReplay} {
		rec := send(copy)
		if rec.Code != http.StatusUnauthorized || len(upstream.calls("/good/messages")) != before+1 ||
			rec.Header().Get(workClockCorrection) != "" || !strings.Contains(rec.Body.String(), "duplicate Aivory work request") {
			t.Fatalf("replayed request: %d %s", rec.Code, rec.Body.String())
		}
		rejectedID := rec.Header().Get("X-Request-ID")
		if rejectedID == "" || !strings.Contains(serverLog.String(),
			"request_id="+rejectedID+" endpoint=\"messages\" user_id=\"a1\" status=401 reason=\"duplicate_nonce\" original_request_id="+strconv.Quote(originalID)) {
			t.Fatalf("missing original request ID in replay diagnostics for %q", rejectedID)
		}
	}
	claims, err := d.Auth.ParseWorkKey(adminKey)
	if err != nil {
		t.Fatal(err)
	}
	if ttl, ok := c.TTL("worknonce:" + claims.ID + ":" + nonce); !ok || ttl < time.Until(claims.ExpiresAt.Time) {
		t.Fatalf("corrected request nonce was not retained for the work key lifetime: %s", ttl)
	}
	if err := store.SetSetting(db, store.AdminCreditChargingKey, true); err != nil {
		t.Fatal(err)
	}
	if rec := relay(relayPath, relayBody, map[string]string{"x-api-key": adminKey}); rec.Code != http.StatusPaymentRequired {
		t.Fatalf("admin without credits was not billed: %d", rec.Code)
	}
	mustExec(t, db, `UPDATE users SET credits_permanent=1, credits_permanent_micros=1000000 WHERE id='a1'`)
	if rec := relay(relayPath, relayBody, map[string]string{"x-api-key": adminKey}); rec.Code != http.StatusOK || usageRows()[0].Credits <= 0 {
		t.Fatalf("admin with credits: %d %s", rec.Code, rec.Body.String())
	}

	const geminiPath = "/api/work/v1beta/models/aivory-gemini:streamGenerateContent?alt=sse"
	const geminiBody = `{"contents":[{"role":"user","parts":[{"text":"hello"},{"inlineData":{"mimeType":"image/png","data":"AA=="}}]}],"generationConfig":{"maxOutputTokens":512,"thinkingConfig":{"thinkingLevel":"MEDIUM"}},"tools":[{"functionDeclarations":[{"name":"read"}]}]}`
	geminiHeaders := map[string]string{"Authorization": "Bearer " + memberKey, "x-goog-api-key": "client-key"}
	unsigned := httptest.NewRequest(http.MethodPost, geminiPath, strings.NewReader(geminiBody))
	unsigned.Header.Set("Authorization", "Bearer "+memberKey)
	if rec := send(unsigned); rec.Code != http.StatusUnauthorized || !strings.Contains(rec.Body.String(), `"status":"UNAUTHENTICATED"`) {
		t.Fatalf("unsigned Gemini request: %d %s", rec.Code, rec.Body.String())
	}
	for _, path := range []string{
		"/api/work/v1beta/models/aivory-gemini:countTokens",
		"/api/work/v1beta/models/aivory-gemini:streamGenerateContent?alt=sse&key=client-key",
		"/api/work/v1beta/models/aivory-chat:generateContent",
		"/api/work/v1/chat/completions",
	} {
		if rec := relay(path, `{"model":"aivory-gemini","contents":[]}`, geminiHeaders); rec.Code != http.StatusBadRequest {
			t.Fatalf("unexpected Gemini operation accepted at %s: %d %s", path, rec.Code, rec.Body.String())
		}
	}
	if rec := relay(geminiPath, geminiBody, geminiHeaders); rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), `"thoughtSignature":"opaque"`) {
		t.Fatalf("Gemini stream: %d %s", rec.Code, rec.Body.String())
	}
	if calls := upstream.calls("/good/models/gemini-3.1-pro-preview:streamGenerateContent"); len(calls) != 1 || calls[0]["model"] != nil ||
		calls[0]["generationConfig"].(map[string]any)["thinkingConfig"].(map[string]any)["thinkingLevel"] != "MEDIUM" ||
		calls[0]["contents"].([]any)[0].(map[string]any)["parts"].([]any)[1].(map[string]any)["inlineData"] == nil || calls[0]["tools"] == nil {
		t.Fatalf("Gemini upstream request: %+v", calls)
	}
	if rec := relay("/api/work/v1beta/models/aivory-gemini:generateContent", geminiBody, geminiHeaders); rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), `"text":"Hello"`) {
		t.Fatalf("Gemini non-stream: %d %s", rec.Code, rec.Body.String())
	}
	geminiUsage := map[bool]store.WorkUsage{}
	for _, usage := range usageRows() {
		if usage.API == store.WorkAPIGemini {
			geminiUsage[usage.Stream] = usage
		}
	}
	if usage := geminiUsage[true]; usage.Status != "ok" || usage.InputTokens != 840 || usage.CacheReadTokens != 200 || usage.OutputTokens != 100 ||
		math.Abs(usage.Credits-0.0258) > 1e-9 || usage.Estimated || usage.ChannelID != good.ID {
		t.Fatalf("Gemini stream usage: %+v", usage)
	}
	if usage := geminiUsage[false]; usage.InputTokens != 100 || usage.CacheReadTokens != 20 || usage.OutputTokens != 30 ||
		math.Abs(usage.Credits-0.0045) > 1e-9 || usage.Estimated {
		t.Fatalf("Gemini non-stream usage: %+v", usage)
	}

	for _, tc := range []struct {
		input, closeAfter, status string
		upstreamCanceled          bool
	}{
		{input: "read to completion", closeAfter: "[DONE]", status: "ok"},
		{input: "stop during generation", closeAfter: "response.output_text.delta", status: "aborted", upstreamCanceled: true},
	} {
		body := `{"model":"aivory-resp","stream":true,"input":` + strconv.Quote(tc.input) + `}`
		clientCtx, closeClient := context.WithTimeout(ctx, 5*time.Second)
		req := httptest.NewRequest(http.MethodPost, "/api/work/v1/responses", strings.NewReader(body)).WithContext(clientCtx)
		req.Header.Set("Authorization", "Bearer "+memberKey)
		signRelay(req, body, priv, time.Now())
		writer := &workDisconnectingWriter{ResponseRecorder: httptest.NewRecorder(), needle: tc.closeAfter, cancel: sync.OnceFunc(func() {
			closeClient()
			if !tc.upstreamCanceled {
				close(upstream.responsesClientClosed)
			}
		})}
		mx.ServeHTTP(writer, req)
		closeClient()
		select {
		case err := <-upstream.responsesDone:
			if (tc.upstreamCanceled && !errors.Is(err, context.Canceled)) || (!tc.upstreamCanceled && err != nil) {
				t.Fatalf("Responses %s: upstream ended with %v", tc.input, err)
			}
		case <-time.After(time.Second):
			t.Fatalf("Responses %s: upstream did not finish", tc.input)
		}
		var matched bool
		for _, usage := range usageRows() {
			if usage.API == store.WorkAPIResponses && usage.Stream && usage.Status == tc.status {
				matched = true
				if !tc.upstreamCanceled && (usage.InputTokens != 10 || usage.OutputTokens != 5 || usage.Estimated) {
					t.Fatalf("Responses finished usage: %+v", usage)
				}
				break
			}
		}
		if !matched {
			t.Fatalf("Responses %s: missing relay status %s", tc.input, tc.status)
		}
	}

	for _, tc := range []struct {
		input, detail string
		estimated     bool
	}{
		{"failed frame", "provider stopped", false},
		{"missing final frame", "before its final event", true},
		{"short body", "upstream read:", true},
	} {
		body := `{"model":"aivory-resp","stream":true,"input":` + strconv.Quote(tc.input) + `}`
		rec := relay("/api/work/v1/responses", body, map[string]string{"Authorization": "Bearer " + memberKey})
		row := usageRows()[0]
		if rec.Code != http.StatusOK || row.Status != "error" || !strings.Contains(row.Error, tc.detail) || row.Estimated != tc.estimated || row.Credits <= 0 {
			t.Fatalf("%s: response %d, usage %+v", tc.input, rec.Code, row)
		}
		if !tc.estimated && (row.InputTokens != 11 || row.OutputTokens != 3) {
			t.Fatalf("failed frame lost reported usage: %+v", row)
		}
	}

	t.Run("DeepSeek Responses tool continuation", func(t *testing.T) {
		strict, err := store.CreateWorkChannel(ctx, db, store.WorkChannel{Name: "Strict Responses", BaseURL: upstream.URL + "/strict", Enabled: true})
		if err != nil {
			t.Fatal(err)
		}
		if _, err := store.CreateWorkModel(ctx, db, store.WorkModel{
			Model: "deepseek-flash", Label: "DeepSeek Flash", API: store.WorkAPIResponses, Reasoning: true, Enabled: true,
			Channels: []store.WorkModelChannel{{ChannelID: strict.ID, UpstreamModel: "provider-flash", Priority: 1, Weight: 1}},
		}); err != nil {
			t.Fatal(err)
		}
		const input = `[
			{"role":"user","content":"use the tool"},
			{"type":"reasoning","id":"rs_summary","summary":[{"type":"summary_text","text":"inspect the file"}]},
			{"type":"reasoning","id":"rs_native","content":[{"type":"reasoning_text","text":"native thinking"}],"summary":[{"type":"summary_text","text":"shorter summary"}]},
			{"type":"reasoning","id":"rs_encrypted","encrypted_content":"opaque","summary":[{"type":"summary_text","text":"private thinking summary"}]},
			{"type":"function_call","call_id":"call_1","name":"read","arguments":"{}"},
			{"type":"function_call_output","call_id":"call_1","output":"file contents"}
		]`
		rec := relay("/api/work/v1/responses", `{"model":"deepseek-flash","stream":true,"input":`+input+`}`, map[string]string{"Authorization": "Bearer " + memberKey})
		if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), "response.completed") {
			t.Fatalf("tool continuation: %d %s", rec.Code, rec.Body.String())
		}
		calls := upstream.calls("/strict/responses")
		if len(calls) != 1 || calls[0]["model"] != "provider-flash" {
			t.Fatalf("upstream calls = %v", calls)
		}
		var original []map[string]any
		if err := json.Unmarshal([]byte(input), &original); err != nil {
			t.Fatal(err)
		}
		original[1]["content"] = []any{map[string]any{"type": "reasoning_text", "text": "inspect the file"}}
		want, _ := json.Marshal(original)
		got, _ := json.Marshal(calls[0]["input"])
		if string(got) != string(want) {
			t.Fatalf("replayed input = %s, want %s", got, want)
		}
	})

	for _, tc := range []struct{ user, needle, status string }{
		{"close-at-done", "[DONE]", "ok"},
		{"stop-at-finish", "finish_reason", "aborted"},
	} {
		body := `{"model":"aivory-chat","stream":true,"messages":[{"role":"user","content":"hi"}],"user":` + strconv.Quote(tc.user) + `}`
		clientCtx, closeClient := context.WithTimeout(ctx, 5*time.Second)
		req := httptest.NewRequest(http.MethodPost, "/api/work/v1/chat/completions", strings.NewReader(body)).WithContext(clientCtx)
		req.Header.Set("Authorization", "Bearer "+memberKey)
		signRelay(req, body, priv, time.Now())
		writer := &workDisconnectingWriter{ResponseRecorder: httptest.NewRecorder(), needle: tc.needle, cancel: sync.OnceFunc(func() {
			closeClient()
			if tc.status == "ok" {
				close(upstream.chatClientClosed)
			}
		})}
		mx.ServeHTTP(writer, req)
		closeClient()
		select {
		case err := <-upstream.chatDone:
			if (tc.status == "ok" && err != nil) || (tc.status == "aborted" && !errors.Is(err, context.Canceled)) {
				t.Fatalf("%s: upstream ended with %v", tc.user, err)
			}
		case <-time.After(time.Second):
			t.Fatalf("%s: upstream did not finish", tc.user)
		}
		row := usageRows()[0]
		if row.API != store.WorkAPIChat || row.Status != tc.status || (tc.status == "ok" && (row.Estimated || row.InputTokens != 800 || row.CacheReadTokens != 200 || row.OutputTokens != 500)) {
			t.Fatalf("%s: usage %+v", tc.user, row)
		}
	}

	// Channel affinity: after a failover the conversation stays on the channel
	// that answered, even once the preferred channel is back, until it has been
	// idle for the model's affinity time. Other conversations route normally.
	flaky, err := store.CreateWorkChannel(ctx, db, store.WorkChannel{Name: "Flaky", BaseURL: upstream.URL + "/flaky", APIKey: "sk-flaky", Enabled: true})
	if err != nil {
		t.Fatal(err)
	}
	stickyChannels := []store.WorkModelChannel{{ChannelID: flaky.ID, Priority: 1, Weight: 1}, {ChannelID: good.ID, Priority: 2, Weight: 1}}
	sticky, err := store.CreateWorkModel(ctx, db, store.WorkModel{
		Model: "aivory-sticky", Label: "Sticky", API: store.WorkAPIChat, ContextWindow: 128000, Enabled: true,
		ChannelAffinity: true, ChannelAffinityMinutes: 30, Channels: stickyChannels,
	})
	if err != nil || !sticky.ChannelAffinity || sticky.ChannelAffinityMinutes != 30 {
		t.Fatalf("sticky model: %+v %v", sticky, err)
	}
	if _, err := store.CreateWorkModel(ctx, db, store.WorkModel{
		Model: "aivory-loose", Label: "Loose", API: store.WorkAPIChat, ContextWindow: 128000, Enabled: true, Channels: stickyChannels,
	}); err != nil {
		t.Fatal(err)
	}
	served := func(model, session string) string {
		t.Helper()
		headers := map[string]string{"Authorization": "Bearer " + memberKey}
		if session != "" {
			headers["X-Aivory-Work-Session"] = session
		}
		flakyBefore, goodBefore := len(upstream.calls("/flaky/chat/completions")), len(upstream.calls("/good/chat/completions"))
		rec := relay("/api/work/v1/chat/completions", `{"model":"`+model+`","stream":true,"messages":[{"role":"user","content":"hi"}]}`, headers)
		if rec.Code != http.StatusOK {
			t.Fatalf("%s %s: %d %s", model, session, rec.Code, rec.Body.String())
		}
		usage := usageRows()[0]
		tried := len(upstream.calls("/flaky/chat/completions")) - flakyBefore
		switch {
		case usage.ChannelID == good.ID && len(upstream.calls("/good/chat/completions")) == goodBefore+1 && tried == 1:
			return "flaky→good"
		case usage.ChannelID == good.ID && len(upstream.calls("/good/chat/completions")) == goodBefore+1 && tried == 0:
			return "good"
		case usage.ChannelID == flaky.ID && tried == 1 && len(upstream.calls("/good/chat/completions")) == goodBefore:
			return "flaky"
		}
		t.Fatalf("%s %s: unexpected route: usage %+v, flaky tried %d", model, session, usage, tried)
		return ""
	}
	upstream.setFlakyDown(true)
	if got := served("aivory-sticky", "task-1"); got != "flaky→good" {
		t.Fatalf("failover = %s", got)
	}
	if got := served("aivory-loose", "task-1"); got != "flaky→good" {
		t.Fatalf("loose failover = %s", got)
	}
	upstream.setFlakyDown(false)
	if got := served("aivory-sticky", "task-1"); got != "good" {
		t.Fatalf("affinity ignored after recovery: %s", got)
	}
	if got := served("aivory-loose", "task-1"); got != "flaky" {
		t.Fatalf("model without affinity stuck: %s", got)
	}
	if got := served("aivory-sticky", "task-2"); got != "flaky" {
		t.Fatalf("other conversation = %s", got)
	}
	if got := served("aivory-sticky", ""); got != "flaky" {
		t.Fatalf("request without a conversation = %s", got)
	}
	if got := served("aivory-sticky", "bad key!"); got != "flaky" {
		t.Fatalf("invalid conversation key = %s", got)
	}
	// Idle past the affinity time: priority and weight apply again, and the
	// conversation is bound to the channel that answers next.
	mustExec(t, db, `UPDATE work_channel_affinity SET updated_at=updated_at-31*60 WHERE session_key='task-1' AND model_id='`+sticky.ID+`'`)
	if got := served("aivory-sticky", "task-1"); got != "flaky" {
		t.Fatalf("expired affinity = %s", got)
	}
	// The bound channel failing moves the conversation, and it stays moved.
	upstream.setFlakyDown(true)
	if got := served("aivory-sticky", "task-1"); got != "flaky→good" {
		t.Fatalf("bound channel failing = %s", got)
	}
	upstream.setFlakyDown(false)
	if got := served("aivory-sticky", "task-1"); got != "good" {
		t.Fatalf("rebound affinity = %s", got)
	}
	// A channel switched off is skipped even when a conversation is bound to it.
	good.Enabled = false
	if _, err := store.UpdateWorkChannel(ctx, db, *good); err != nil {
		t.Fatal(err)
	}
	if got := served("aivory-sticky", "task-1"); got != "flaky" {
		t.Fatalf("disabled bound channel = %s", got)
	}
	good.Enabled = true
	if _, err := store.UpdateWorkChannel(ctx, db, *good); err != nil {
		t.Fatal(err)
	}
	var bindings int
	if err := db.QueryRow(`SELECT COUNT(*) FROM work_channel_affinity WHERE user_id='u1'`).Scan(&bindings); err != nil || bindings != 2 {
		t.Fatalf("affinity rows = %d %v", bindings, err)
	}

	// Signing out of the session invalidates its work key.
	if _, err := db.Exec(`UPDATE refresh_tokens SET revoked=1 WHERE user_id='u1'`); err != nil {
		t.Fatal(err)
	}
	if recorder := relay("/api/work/v1/messages", `{"model":"aivory-claude","messages":[]}`, map[string]string{"x-api-key": memberKey}); recorder.Code != http.StatusUnauthorized {
		t.Fatalf("revoked session: %d", recorder.Code)
	}
	if recorder := relay(geminiPath, geminiBody, geminiHeaders); recorder.Code != http.StatusUnauthorized {
		t.Fatalf("Gemini revoked session: %d", recorder.Code)
	}
}

func TestWorkRelayRedirectPolicy(t *testing.T) {
	origin := httptest.NewRequest(http.MethodPost, "https://channel.example/v1/messages", nil)
	for _, tc := range []struct {
		endpoint, target string
		allowed          bool
	}{
		{workEndpointMessages, "https://channel.example/next", true},
		{workEndpointMessages, "https://other.example/next", false},
		{workEndpointMessages, "https://channel.example:8443/next", false},
		{workEndpointChat, "http://channel.example/next", false},
		{workEndpointGemini, "https://channel.example/next", false},
	} {
		err := workRelayClient(Deps{}, tc.endpoint).CheckRedirect(httptest.NewRequest(http.MethodPost, tc.target, nil), []*http.Request{origin})
		if (err == nil) != tc.allowed || (!tc.allowed && !errors.Is(err, http.ErrUseLastResponse)) {
			t.Errorf("%s redirect to %s: %v", tc.endpoint, tc.target, err)
		}
	}
}

func TestWorkRelayMetersStreamedMessagesAndResponses(t *testing.T) {
	messages := newWorkMeter(workEndpointMessages, true)
	for _, chunk := range []string{
		"event: message_start\ndata: {\"type\":\"message_start\",\"message\":{\"usage\":{\"input_tokens\":12,\"cache_read_input_tokens\":300,\"cache_creation_input_tokens\":5,\"output_tokens\":1}}}\n\n",
		"event: content_block_delta\ndata: {\"type\":\"content_block_delta\",\"delta\":{\"type\":\"text_delta\",\"text\":\"hello\"}}\n\nevent: message_delta\nda",
		"ta: {\"type\":\"message_delta\",\"usage\":{\"output_tokens\":42}}\n\n",
	} {
		messages.Write([]byte(chunk))
	}
	messages.Close()
	if !messages.seen || messages.tokens != (workTokens{Input: 12, Output: 42, CacheRead: 300, CacheWrite: 5}) || messages.contentBytes != 5 {
		t.Fatalf("messages meter = %+v seen=%v content=%d", messages.tokens, messages.seen, messages.contentBytes)
	}

	responses := newWorkMeter(workEndpointResponses, true)
	responses.Write([]byte("event: response.output_text.delta\ndata: {\"type\":\"response.output_text.delta\",\"delta\":\"abc\"}\n\n"))
	responses.Write([]byte("data: {\"type\":\"response.completed\",\"response\":{\"usage\":{\"input_tokens\":900,\"output_tokens\":70,\"input_tokens_details\":{\"cached_tokens\":600}}}}\r\n"))
	if responses.streamComplete {
		t.Fatal("Responses marked complete before its terminal SSE frame ended")
	}
	responses.Write([]byte("\r\n"))
	responses.Close()
	if !responses.streamComplete || !responses.seen || responses.tokens != (workTokens{Input: 300, Output: 70, CacheRead: 600}) {
		t.Fatalf("responses meter = %+v", responses.tokens)
	}

	deepseek := newWorkMeter(workEndpointChat, false)
	deepseek.Write([]byte(`{"choices":[{"message":{"content":"x"}}],"usage":{"prompt_tokens":50,"completion_tokens":5,"prompt_cache_hit_tokens":30}}`))
	deepseek.Close()
	if deepseek.tokens != (workTokens{Input: 20, Output: 5, CacheRead: 30}) {
		t.Fatalf("deepseek meter = %+v", deepseek.tokens)
	}

	stopped := newWorkMeter(workEndpointChat, true)
	stopped.Write([]byte("data: {\"choices\":[{\"delta\":{\"content\":\"partial answer\"}}]}\n\n"))
	stopped.Close()
	if stopped.seen || stopped.contentBytes != len("partial answer") {
		t.Fatalf("stopped meter = %+v", stopped)
	}
}

func TestWorkRelayProtocolSpecificDrain(t *testing.T) {
	for _, endpoint := range []string{workEndpointChat, workEndpointResponses, workEndpointMessages, workEndpointGemini} {
		meter := newWorkMeter(endpoint, true)
		meter.Write([]byte("data: [DONE]\r\n"))
		if meter.streamComplete {
			t.Fatalf("%s accepted an incomplete frame", endpoint)
		}
		meter.Write([]byte("\r\n"))
		if meter.streamComplete != (endpoint == workEndpointChat) {
			t.Fatalf("%s handled the chat terminator incorrectly", endpoint)
		}
		meter = newWorkMeter(endpoint, true)
		meter.Write([]byte(`data: {"type":"response.completed","response":{}}` + "\n\n"))
		if meter.streamComplete != (endpoint == workEndpointResponses) {
			t.Fatalf("%s handled the Responses terminator incorrectly", endpoint)
		}
	}
	for _, frame := range []string{"data: [DONE]\ndata: extra\n\n", "data: extra\ndata: [DONE]\n\n"} {
		meter := newWorkMeter(workEndpointChat, true)
		meter.Write([]byte(frame))
		if meter.streamComplete {
			t.Fatalf("accepted a multiline frame: %q", frame)
		}
	}
}

func TestWorkRelayStreamTerminalEvents(t *testing.T) {
	for _, tc := range []struct{ endpoint, partial, done, failure string }{
		{workEndpointChat, `{"choices":[{"delta":{"content":"partial"}}]}`, `{"choices":[{"finish_reason":"stop"}]}`, `{"error":{"message":"upstream failure"}}`},
		{workEndpointMessages, `{"type":"message_delta","delta":{"stop_reason":"end_turn"}}`, `{"type":"message_stop"}`, `{"type":"error","error":{"message":"upstream failure"}}`},
		{workEndpointGemini, `{"candidates":[{"content":{"parts":[{"text":"partial"}]}}]}`, `{"candidates":[{"finishReason":"STOP"}]}`, `{"error":{"message":"upstream failure"}}`},
		{workEndpointResponses, `{"type":"response.output_text.delta","delta":"partial"}`, `{"type":"response.incomplete","response":{"incomplete_details":{"reason":"max_output_tokens"}}}`, `{"type":"error","message":"upstream failure"}`},
	} {
		for _, tail := range []string{"", tc.done, tc.failure} {
			meter := newWorkMeter(tc.endpoint, true)
			meter.Write([]byte("data: " + tc.partial + "\n\n"))
			if tail != "" {
				meter.Write([]byte("data: " + tail + "\n\n"))
			}
			meter.Close()
			if meter.finished != (tail == tc.done) || (meter.failure == "upstream failure") != (tail == tc.failure) {
				t.Errorf("%s tail %q: finished=%t failure=%q", tc.endpoint, tail, meter.finished, meter.failure)
			}
		}
	}
}

func TestWorkRelayGeminiEstimates(t *testing.T) {
	model := store.WorkModel{API: store.WorkAPIGemini, MaxOutputTokens: 8192}
	fields := map[string]json.RawMessage{"generationConfig": json.RawMessage(`{"maxOutputTokens":512}`)}
	if limit := workOutputLimit(fields, model); limit != 512 || workOutputLimit(nil, model) != 8192 {
		t.Fatalf("Gemini output reservation limit: %d", limit)
	}
	meter := newWorkMeter(workEndpointGemini, true)
	const call = `{"name":"read","args":{"path":"README.md"}}`
	meter.Write([]byte(`data: {"candidates":[{"content":{"parts":[{"thought":true,"text":"abc"},{"functionCall":` + call + `,"thoughtSignature":"opaque"}]}}]}`))
	meter.Close()
	if meter.seen || meter.contentBytes != 3+len(call) {
		t.Fatalf("incomplete Gemini response: seen=%v content=%d", meter.seen, meter.contentBytes)
	}
}

func TestWorkModelPricePeriods(t *testing.T) {
	loc := time.FixedZone("CST", 8*3600)
	model := store.WorkModel{
		Price: store.WorkPrice{Input: 2, Output: 8},
		PricePeriods: []store.WorkPricePeriod{
			{Label: "Off-peak", Start: "00:30", End: "08:30", WorkPrice: store.WorkPrice{Input: 0.5, Output: 2}},
			{Start: "22:00", End: "23:00", WorkPrice: store.WorkPrice{Input: 1, Output: 4}},
		},
	}
	if err := store.ValidateWorkPricePeriods(model.PricePeriods); err != nil {
		t.Fatal(err)
	}
	at := func(clock string) time.Time {
		parsed, _ := time.ParseInLocation("2006-01-02 15:04", "2026-12-04 "+clock, loc)
		return parsed
	}
	if price, period := model.PriceAt(at("03:00"), loc); period == nil || period.Label != "Off-peak" || price.Input != 0.5 {
		t.Fatalf("03:00 = %+v %+v", price, period)
	}
	if price, period := model.PriceAt(at("12:00"), loc); period != nil || price.Input != 2 {
		t.Fatalf("12:00 = %+v %+v", price, period)
	}
	if next := model.NextPriceChange(at("12:00"), loc); !next.Equal(at("22:00")) {
		t.Fatalf("next change from 12:00 = %v", next)
	}
	if next := model.NextPriceChange(at("23:30"), loc); !next.Equal(at("00:30").Add(24 * time.Hour)) {
		t.Fatalf("next change from 23:30 = %v", next)
	}
	wrap := []store.WorkPricePeriod{{Start: "22:00", End: "06:00"}, {Start: "05:00", End: "07:00"}}
	if err := store.ValidateWorkPricePeriods(wrap); err == nil {
		t.Fatal("overlapping periods across midnight were accepted")
	}
}

func TestWorkModelAdminAndMemberCatalog(t *testing.T) {
	db := openMigrated(t, filepath.Join(t.TempDir(), "work-admin.db"))
	t.Cleanup(func() { _ = db.Close() })
	mustExec(t, db, `INSERT INTO users(id,email,password_hash,role,status) VALUES ('u1','u1@example.test','h','user','active')`)
	if err := store.SetSetting(db, "credits_per_usd", 100); err != nil {
		t.Fatal(err)
	}
	d := Deps{DB: db}
	mx := newMux()
	mx.handle(http.MethodGet, "/api/admin/work/channels", wrap(d, listWorkChannelsAdmin))
	mx.handle(http.MethodPost, "/api/admin/work/channels", wrap(d, createWorkChannelAdmin))
	mx.handle(http.MethodPatch, "/api/admin/work/channels/:id", wrap(d, updateWorkChannelAdmin))
	mx.handle(http.MethodDelete, "/api/admin/work/channels/:id", wrap(d, deleteWorkChannelAdmin))
	mx.handle(http.MethodPost, "/api/admin/work/models", wrap(d, createWorkModelAdmin))
	mx.handle(http.MethodGet, "/api/work/models", wrap(d, listWorkModelsHandler))
	mx.handle(http.MethodGet, "/api/me/work-usage", wrap(d, myWorkUsageHandler))
	request := func(method, path, body string) *httptest.ResponseRecorder {
		recorder := httptest.NewRecorder()
		mx.ServeHTTP(recorder, libraryRequest(t, method, path, body, "u1"))
		return recorder
	}

	for _, body := range []string{
		`{"name":"","base_url":"https://api.example.test/v1","api_key":"sk"}`,
		`{"name":"X","base_url":"ftp://api.example.test","api_key":"sk"}`,
		`{"name":"X","base_url":"https://api.example.test/v1"}`,
		`{"name":"X","base_url":"https://api.example.test/v1","api_key":"sk","headers":{"Bad Header":"1"}}`,
	} {
		if recorder := request(http.MethodPost, "/api/admin/work/channels", body); recorder.Code != http.StatusBadRequest {
			t.Fatalf("channel %s: %d %s", body, recorder.Code, recorder.Body.String())
		}
	}
	recorder := request(http.MethodPost, "/api/admin/work/channels", `{"name":"OpenRouter","base_url":"https://openrouter.example.test/api/v1/","api_key":"sk-or-1234567890"}`)
	if recorder.Code != http.StatusCreated || strings.Contains(recorder.Body.String(), "sk-or-1234567890") || !strings.Contains(recorder.Body.String(), `"key_preview":"sk-••••7890"`) {
		t.Fatalf("create channel: %d %s", recorder.Code, recorder.Body.String())
	}
	var channel struct {
		ID      string `json:"id"`
		BaseURL string `json:"base_url"`
	}
	_ = json.Unmarshal(recorder.Body.Bytes(), &channel)
	if channel.BaseURL != "https://openrouter.example.test/api/v1" {
		t.Fatalf("base url = %q", channel.BaseURL)
	}
	if recorder := request(http.MethodPost, "/api/admin/work/channels", `{"name":" openrouter ","base_url":"https://x.example.test","api_key":"k"}`); recorder.Code != http.StatusConflict {
		t.Fatalf("duplicate channel: %d", recorder.Code)
	}
	// An empty key on update keeps the stored one.
	if recorder := request(http.MethodPatch, "/api/admin/work/channels/"+channel.ID, `{"name":"OpenRouter","base_url":"https://openrouter.example.test/api/v1","timeout_sec":90}`); recorder.Code != http.StatusOK {
		t.Fatalf("update channel: %d %s", recorder.Code, recorder.Body.String())
	}
	if stored, _ := store.GetWorkChannel(context.Background(), db, channel.ID); stored.APIKey != "sk-or-1234567890" || stored.TimeoutSec != 90 {
		t.Fatalf("stored channel = %+v", stored)
	}

	model := `{"model":"glm-4.6","label":"GLM 4.6","api":"openai-completions","reasoning":true,"thinking_levels":["high","bogus","low"],
		"context_window":200000,"max_output_tokens":32000,"price":{"input":0.6,"output":2.2,"cache_read":0.11},
		"price_periods":[{"label":"夜间","start":"00:30","end":"08:30","input":0.3,"output":1.1}],"channel_affinity":true,"channel_affinity_minutes":99999,
		"channels":[{"channel_id":"` + channel.ID + `","upstream_model":"z-ai/glm-4.6","priority":1,"weight":100}]}`
	if recorder := request(http.MethodPost, "/api/admin/work/models", strings.Replace(model, `"openai-completions"`, `"gemini"`, 1)); recorder.Code != http.StatusBadRequest {
		t.Fatalf("bad api: %d", recorder.Code)
	}
	if recorder := request(http.MethodPost, "/api/admin/work/models", strings.Replace(model, `"end":"08:30"`, `"end":"8:30pm"`, 1)); recorder.Code != http.StatusBadRequest {
		t.Fatalf("bad period: %d", recorder.Code)
	}
	if recorder := request(http.MethodPost, "/api/admin/work/models", strings.Replace(model, channel.ID, "wch_missing", 1)); recorder.Code != http.StatusBadRequest {
		t.Fatalf("unknown channel: %d", recorder.Code)
	}
	recorder = request(http.MethodPost, "/api/admin/work/models", model)
	if recorder.Code != http.StatusCreated {
		t.Fatalf("create model: %d %s", recorder.Code, recorder.Body.String())
	}
	var created store.WorkModel
	_ = json.Unmarshal(recorder.Body.Bytes(), &created)
	if strings.Join(created.ThinkingLevels, ",") != "low,high" || len(created.Channels) != 1 || created.Channels[0].UpstreamModel != "z-ai/glm-4.6" ||
		!created.ChannelAffinity || created.ChannelAffinityMinutes != store.WorkAffinityMaxMinutes {
		t.Fatalf("created model = %+v", created)
	}
	if recorder := request(http.MethodDelete, "/api/admin/work/channels/"+channel.ID, ""); recorder.Code != http.StatusConflict {
		t.Fatalf("deleting a bound channel: %d", recorder.Code)
	}

	// The member catalog prices in credits per million tokens.
	recorder = request(http.MethodGet, "/api/work/models", "")
	var catalog struct {
		Models         []workCatalogModel `json:"models"`
		CreditsEnabled bool               `json:"credits_enabled"`
	}
	if recorder.Code != http.StatusOK || json.Unmarshal(recorder.Body.Bytes(), &catalog) != nil || len(catalog.Models) != 1 || !catalog.CreditsEnabled {
		t.Fatalf("catalog: %d %s", recorder.Code, recorder.Body.String())
	}
	item := catalog.Models[0]
	if item.ID != "glm-4.6" || item.ContextWindow != 200000 || item.BasePrice.Input != 60 || item.BasePrice.Output != 220 ||
		len(item.Periods) != 1 || item.Periods[0].Price.Input != 30 || item.NextChangeAt == 0 || item.Free {
		t.Fatalf("catalog item = %+v", item)
	}
	if strings.Contains(recorder.Body.String(), "z-ai/glm-4.6") || strings.Contains(recorder.Body.String(), channel.ID) || strings.Contains(recorder.Body.String(), "affinity") {
		t.Fatalf("catalog leaks routing: %s", recorder.Body.String())
	}
	const geminiKey = "gemini-server-only-fixture"
	recorder = request(http.MethodPost, "/api/admin/work/channels", `{"name":"Gemini","base_url":"https://generativelanguage.googleapis.com/v1beta","api_key":"`+geminiKey+`"}`)
	var geminiChannel struct{ ID string }
	if recorder.Code != http.StatusCreated || json.Unmarshal(recorder.Body.Bytes(), &geminiChannel) != nil || strings.Contains(recorder.Body.String(), geminiKey) {
		t.Fatalf("create Gemini channel: %d %s", recorder.Code, recorder.Body.String())
	}
	geminiModel := `{"model":"studio-pro","label":"Gemini Pro","api":"google-generative-ai","reasoning":true,"vision":true,
		"thinking_levels":["low","medium","high"],"context_window":1000000,"max_output_tokens":64000,
		"channels":[{"channel_id":"` + geminiChannel.ID + `","upstream_model":"gemini-3.1-pro-preview","priority":1,"weight":100}]}`
	for _, invalid := range []string{
		strings.Replace(geminiModel, "studio-pro", "models/studio-pro", 1),
		strings.Replace(geminiModel, "gemini-3.1-pro-preview", "gemini-3.1-pro-preview:countTokens", 1),
	} {
		if rec := request(http.MethodPost, "/api/admin/work/models", invalid); rec.Code != http.StatusBadRequest {
			t.Fatalf("invalid Gemini model: %d %s", rec.Code, rec.Body.String())
		}
	}
	if rec := request(http.MethodPost, "/api/admin/work/models", geminiModel); rec.Code != http.StatusCreated {
		t.Fatalf("create Gemini model: %d %s", rec.Code, rec.Body.String())
	}
	recorder = request(http.MethodGet, "/api/work/models", "")
	if recorder.Code != http.StatusOK || json.Unmarshal(recorder.Body.Bytes(), &catalog) != nil || len(catalog.Models) != 2 ||
		strings.Contains(recorder.Body.String(), geminiKey) || strings.Contains(recorder.Body.String(), geminiChannel.ID) {
		t.Fatalf("Gemini catalog: %d %s", recorder.Code, recorder.Body.String())
	}
	for _, item := range catalog.Models {
		if item.ID == "studio-pro" && (item.API != store.WorkAPIGemini || item.GeminiModel != "gemini-3.1-pro-preview" ||
			!item.Vision || strings.Join(item.ThinkingLevels, ",") != "low,medium,high") {
			t.Fatalf("Gemini catalog item: %+v", item)
		}
	}

	if err := store.InsertWorkUsage(context.Background(), db, store.WorkUsage{UserID: "u1", ModelID: created.ID, Model: "glm-4.6", ChannelID: channel.ID,
		InputTokens: 10, OutputTokens: 2, Cost: 0.01, Credits: 1, Status: "error", Error: "upstream 500: secret detail", CreatedAt: time.Now().Unix()}); err != nil {
		t.Fatal(err)
	}
	recorder = request(http.MethodGet, "/api/me/work-usage", "")
	if recorder.Code != http.StatusOK || strings.Contains(recorder.Body.String(), "secret detail") || strings.Contains(recorder.Body.String(), channel.ID) ||
		!strings.Contains(recorder.Body.String(), `"credits":1`) {
		t.Fatalf("my usage: %d %s", recorder.Code, recorder.Body.String())
	}
}
