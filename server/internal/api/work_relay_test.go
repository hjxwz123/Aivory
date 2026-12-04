package api

import (
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"io"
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
	mu      sync.Mutex
	bodies  map[string][]map[string]any
	auth    map[string][]string
	queries []string
}

func startWorkUpstream(t *testing.T) *workUpstream {
	t.Helper()
	upstream := &workUpstream{bodies: map[string][]map[string]any{}, auth: map[string][]string{}}
	upstream.Server = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		raw, _ := io.ReadAll(r.Body)
		var body map[string]any
		_ = json.Unmarshal(raw, &body)
		upstream.mu.Lock()
		upstream.bodies[r.URL.Path] = append(upstream.bodies[r.URL.Path], body)
		upstream.queries = append(upstream.queries, r.URL.RawQuery)
		upstream.auth[r.URL.Path] = append(upstream.auth[r.URL.Path], r.Header.Get("Authorization")+"|"+r.Header.Get("x-api-key")+"|"+r.Header.Get("anthropic-version")+"|"+r.Header.Get("X-Team"))
		upstream.mu.Unlock()
		switch r.URL.Path {
		case "/bad/chat/completions":
			http.Error(w, `{"error":{"message":"overloaded"}}`, http.StatusInternalServerError)
		case "/good/chat/completions":
			w.Header().Set("Content-Type", "text/event-stream")
			flusher := w.(http.Flusher)
			for _, line := range []string{
				`{"choices":[{"delta":{"content":"Hel"}}]}`,
				`{"choices":[{"delta":{"content":"lo"}}]}`,
				`{"choices":[],"usage":{"prompt_tokens":1000,"completion_tokens":500,"prompt_tokens_details":{"cached_tokens":200}}}`,
				`[DONE]`,
			} {
				_, _ = io.WriteString(w, "data: "+line+"\n\n")
				flusher.Flush()
			}
		case "/good/messages":
			w.Header().Set("Content-Type", "application/json")
			_, _ = io.WriteString(w, `{"id":"msg_1","type":"message","content":[{"type":"text","text":"ok"}],"usage":{"input_tokens":100,"output_tokens":20,"cache_read_input_tokens":40,"cache_creation_input_tokens":10}}`)
		case "/good/responses":
			w.Header().Set("Content-Type", "application/json")
			_, _ = io.WriteString(w, `{"error":{"message":"bad tool schema"}}`)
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

func TestWorkRelayForwardsMetersBillsAndFailsOver(t *testing.T) {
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
	d := Deps{DB: db, Cache: c, Auth: authsvc.New("work-relay-test-secret-32-bytes!!", time.Hour, 24*time.Hour, c), WorkHTTPClient: upstream.Client()}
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

	pub, priv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	mx := newMux()
	mx.handle(http.MethodPost, "/api/work/key", requireAuth(d, issueWorkKeyHandler))
	mx.handle(http.MethodPost, "/api/work/v1/chat/completions", wrap(d, workRelayHandler(workEndpointChat)))
	mx.handle(http.MethodPost, "/api/work/v1/messages", wrap(d, workRelayHandler(workEndpointMessages)))
	mx.handle(http.MethodPost, "/api/work/v1/responses", wrap(d, workRelayHandler(workEndpointResponses)))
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
			Key       string `json:"key"`
			ExpiresAt int64  `json:"expires_at"`
		}
		if result.Code != http.StatusOK || json.Unmarshal(result.Body.Bytes(), &issued) != nil || issued.Key == "" ||
			issued.ExpiresAt <= time.Now().Unix() || issued.ExpiresAt > time.Now().Add(workKeyTTL).Unix() {
			t.Fatalf("issue work credential: %d %s", result.Code, result.Body.String())
		}
		if _, err := d.Auth.ParseAccess(issued.Key); err == nil {
			t.Fatal("work credential accepted as access token")
		}
		return issued.Key, access
	}
	memberKey, memberAccess := workKey("u1")
	brokeKey, _ := workKey("u2")
	adminKey, _ := workKey("a1")

	signRelay := func(req *http.Request, body string, key ed25519.PrivateKey, at time.Time) {
		random := make([]byte, 18)
		if _, err := rand.Read(random); err != nil {
			t.Fatal(err)
		}
		nonce := base64.RawURLEncoding.EncodeToString(random)
		ts := strconv.FormatInt(at.Unix(), 10)
		req.Header.Set("X-Aivory-Work-Time", ts)
		req.Header.Set("X-Aivory-Work-Nonce", nonce)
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
		map[string]string{"Authorization": "Bearer " + memberKey, "Accept": "text/event-stream"})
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

	// Upstream 4xx answers pass through unchanged and are logged without charge.
	recorder = relay("/api/work/v1/responses", `{"model":"aivory-resp","input":"hi"}`, map[string]string{"Authorization": "Bearer " + memberKey})
	if recorder.Code != http.StatusOK && recorder.Code != http.StatusBadRequest {
		t.Fatalf("responses: %d", recorder.Code)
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
	for _, name := range []string{"copied key", "wrong private key", "old proof", "different body", "different target", "different credential"} {
		req := request(relayPath, relayBody, memberKey)
		switch name {
		case "copied key":
			req.Header.Set("User-Agent", "Aivory-Work")
			req.Header.Set("X-Device-Id", requestProofTestDevice)
		case "wrong private key":
			signRelay(req, relayBody, unrelated, time.Now())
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
		}
		if rec := send(req); rec.Code != http.StatusUnauthorized || len(upstream.calls("/good/messages")) != before {
			t.Fatalf("%s reached relay: %d %s", name, rec.Code, rec.Body.String())
		}
	}

	admin := request(relayPath, relayBody, adminKey)
	signRelay(admin, relayBody, priv, time.Now())
	replay := request(relayPath, relayBody, adminKey)
	replay.Header = admin.Header.Clone()
	if rec := send(admin); rec.Code != http.StatusOK || usageRows()[0].Credits != 0 {
		t.Fatalf("admin exemption: %d %s", rec.Code, rec.Body.String())
	}
	if rec := send(replay); rec.Code != http.StatusUnauthorized || len(upstream.calls("/good/messages")) != before+1 {
		t.Fatalf("replayed request: %d %s", rec.Code, rec.Body.String())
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

	// Signing out of the session invalidates its work key.
	if _, err := db.Exec(`UPDATE refresh_tokens SET revoked=1 WHERE user_id='u1'`); err != nil {
		t.Fatal(err)
	}
	if recorder := relay("/api/work/v1/messages", `{"model":"aivory-claude","messages":[]}`, map[string]string{"x-api-key": memberKey}); recorder.Code != http.StatusUnauthorized {
		t.Fatalf("revoked session: %d", recorder.Code)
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
	responses.Write([]byte("data: {\"type\":\"response.completed\",\"response\":{\"usage\":{\"input_tokens\":900,\"output_tokens\":70,\"input_tokens_details\":{\"cached_tokens\":600}}}}\r\n\r\n"))
	responses.Close()
	if !responses.seen || responses.tokens != (workTokens{Input: 300, Output: 70, CacheRead: 600}) {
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
		"price_periods":[{"label":"夜间","start":"00:30","end":"08:30","input":0.3,"output":1.1}],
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
	if strings.Join(created.ThinkingLevels, ",") != "low,high" || len(created.Channels) != 1 || created.Channels[0].UpstreamModel != "z-ai/glm-4.6" {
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
	if strings.Contains(recorder.Body.String(), "z-ai/glm-4.6") || strings.Contains(recorder.Body.String(), channel.ID) {
		t.Fatalf("catalog leaks routing: %s", recorder.Body.String())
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
