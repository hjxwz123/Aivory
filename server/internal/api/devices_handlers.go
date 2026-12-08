package api

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"regexp"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"aivory/server/internal/cache"
	"aivory/server/internal/envcfg"
	"aivory/server/internal/store"
)

// Desktop devices (§ devices). A signed-in desktop app registers itself, holds
// one long-lived SSE stream (`GET /api/devices/:id/connect`) and mirrors its
// local work-mode sessions here. The web lists the devices, reads the mirrored
// transcripts, and can hand an online device a line of text: either a message
// for an existing session or a new task in an empty folder.
//
// The server never runs an agent and never stores more than a capped display
// copy. A command is only relayed: the device decides, runs it locally and acks.
// Presence is a cache key refreshed by the stream's heartbeat, so it is shared
// across instances and lapses on its own when an instance dies.

var (
	deviceHeartbeatInterval = envcfg.Dur("AIVORY_API_DEVICE_HEARTBEAT", 25*time.Second)
	deviceOnlineTTL         = envcfg.Dur("AIVORY_API_DEVICE_ONLINE_TTL", 75*time.Second)
	deviceCommandTimeout    = envcfg.Dur("AIVORY_API_DEVICE_COMMAND_TIMEOUT", 20*time.Second)
)

const (
	deviceCommandTopic   = "device-commands"
	deviceViewMaxBytes   = 1536 << 10
	deviceLiveMaxBytes   = 64 << 10
	deviceLiveTTL        = 2 * time.Minute
	deviceTextMaxRunes   = 20000
	deviceSyncRequestTTL = 15 * time.Second
	deviceConnBuffer     = 16
)

var (
	deviceIDPattern        = regexp.MustCompile(`^[A-Za-z0-9_-]{16,64}$`)
	deviceSessionIDPattern = regexp.MustCompile(`^[A-Za-z0-9_.-]{1,160}$`)
	deviceCommandIDPattern = regexp.MustCompile(`^[A-Za-z0-9_-]{16,64}$`)
	deviceErrorCodePattern = regexp.MustCompile(`^[a-z_]{1,64}$`)

	errDeviceOffline       = errors.New("device_offline")
	errDeviceTimeout       = errors.New("device_timeout")
	errDeviceNotFound      = errors.New("device_not_found")
	errDeviceSessionAbsent = errors.New("session_not_found")
)

var devicePlatforms = map[string]bool{"darwin": true, "win32": true, "linux": true}

// ---- Connection hub -----------------------------------------------------------

type deviceConn struct {
	ch   chan string
	done chan struct{}
}

type deviceHubT struct {
	mu    sync.Mutex
	conns map[string]*deviceConn
	once  sync.Once
}

type deviceEnvelope struct {
	UserID   string `json:"u"`
	DeviceID string `json:"d"`
	Payload  string `json:"p"`
}

var deviceHub = &deviceHubT{conns: map[string]*deviceConn{}}

func deviceKey(userID, deviceID string) string { return userID + "\x00" + deviceID }

func (h *deviceHubT) ensureStarted(c cache.Cache) {
	if c == nil {
		return
	}
	h.once.Do(func() {
		ch, _ := c.Subscribe(deviceCommandTopic)
		go func() {
			for raw := range ch {
				var env deviceEnvelope
				if json.Unmarshal([]byte(raw), &env) == nil && env.UserID != "" && env.DeviceID != "" && env.Payload != "" {
					h.deliver(deviceKey(env.UserID, env.DeviceID), env.Payload)
				}
			}
		}()
	})
}

// register replaces any older stream of the same device on this instance.
func (h *deviceHubT) register(key string) *deviceConn {
	conn := &deviceConn{ch: make(chan string, deviceConnBuffer), done: make(chan struct{})}
	h.mu.Lock()
	defer h.mu.Unlock()
	if old := h.conns[key]; old != nil {
		close(old.done)
	}
	h.conns[key] = conn
	return conn
}

func (h *deviceHubT) unregister(key string, conn *deviceConn) {
	h.mu.Lock()
	defer h.mu.Unlock()
	if h.conns[key] == conn {
		delete(h.conns, key)
	}
}

func (h *deviceHubT) deliver(key, payload string) {
	h.mu.Lock()
	conn := h.conns[key]
	h.mu.Unlock()
	if conn == nil {
		return
	}
	select {
	case conn.ch <- payload:
	default:
	}
}

// sendToDevice relays a payload to the device's stream on whichever instance holds it.
func sendToDevice(d Deps, userID, deviceID string, payload any) bool {
	if d.Cache == nil {
		return false
	}
	deviceHub.ensureStarted(d.Cache)
	body, err := json.Marshal(payload)
	if err != nil {
		return false
	}
	env, err := json.Marshal(deviceEnvelope{UserID: userID, DeviceID: deviceID, Payload: string(body)})
	if err != nil {
		return false
	}
	d.Cache.Publish(deviceCommandTopic, string(env))
	return true
}

func devicePresenceKey(userID, deviceID string) string {
	return "device:online:" + userID + ":" + deviceID
}

func deviceLiveKey(userID, deviceID, sessionID string) string {
	return "device:live:" + userID + ":" + deviceID + ":" + sessionID
}

func deviceOnline(d Deps, userID, deviceID string) bool {
	if d.Cache == nil {
		return false
	}
	_, ok := d.Cache.Get(devicePresenceKey(userID, deviceID))
	return ok
}

// publishDeviceEvent tells the user's open tabs that a device or one of its
// sessions changed. Like every realtime event it carries ids only.
func publishDeviceEvent(d Deps, userID string, fields map[string]string) {
	if d.Cache == nil || userID == "" {
		return
	}
	eventsHub.ensureStarted(d.Cache)
	payload, err := json.Marshal(fields)
	if err != nil {
		return
	}
	env, err := json.Marshal(userEventEnvelope{UserID: userID, Payload: string(payload)})
	if err != nil {
		return
	}
	d.Cache.Publish(eventsTopic, string(env))
}

// ---- Request helpers ----------------------------------------------------------

type deviceView struct {
	store.UserDevice
	Online bool `json:"online"`
}

func clipRunes(s string, max int) string {
	s = strings.TrimSpace(s)
	if utf8.RuneCountInString(s) <= max {
		return s
	}
	return string([]rune(s)[:max])
}

// loadDevice resolves the :id path parameter to one of the caller's devices.
func loadDevice(d Deps, w http.ResponseWriter, r *http.Request) (*store.User, store.UserDevice, bool) {
	u := authUser(r)
	id := pathParam(r, "id")
	if !deviceIDPattern.MatchString(id) {
		writeError(w, http.StatusNotFound, errDeviceNotFound)
		return u, store.UserDevice{}, false
	}
	device, err := store.GetUserDevice(r.Context(), d.DB, u.ID, id)
	if errors.Is(err, store.ErrNotFound) {
		writeError(w, http.StatusNotFound, errDeviceNotFound)
		return u, device, false
	}
	if err != nil {
		writeError(w, http.StatusInternalServerError, err)
		return u, device, false
	}
	return u, device, true
}

func deviceSessionParam(w http.ResponseWriter, r *http.Request) (string, bool) {
	id := pathParam(r, "sid")
	if !deviceSessionIDPattern.MatchString(id) {
		writeError(w, http.StatusNotFound, errDeviceSessionAbsent)
		return "", false
	}
	return id, true
}

type deviceSessionInput struct {
	ID           string `json:"id"`
	Title        string `json:"title"`
	Workspace    string `json:"workspace"`
	Scratch      bool   `json:"scratch"`
	Running      bool   `json:"running"`
	MessageCount int    `json:"message_count"`
	ModifiedAt   int64  `json:"modified_at"`
}

func (in deviceSessionInput) meta() (store.DeviceSessionMeta, bool) {
	if !deviceSessionIDPattern.MatchString(in.ID) || in.MessageCount < 0 || in.ModifiedAt < 0 {
		return store.DeviceSessionMeta{}, false
	}
	return store.DeviceSessionMeta{
		ID: in.ID, Title: clipRunes(in.Title, 200), Workspace: clipRunes(in.Workspace, 200),
		Scratch: in.Scratch, Running: in.Running, MessageCount: min(in.MessageCount, 1_000_000), ModifiedAt: in.ModifiedAt,
	}, true
}

// isJSONObject accepts a non-empty JSON object (the only transcript shape).
func isJSONObject(raw json.RawMessage) bool {
	trimmed := strings.TrimSpace(string(raw))
	if !strings.HasPrefix(trimmed, "{") {
		return false
	}
	var probe map[string]json.RawMessage
	return json.Unmarshal(raw, &probe) == nil
}

// ---- Web: devices ---------------------------------------------------------------

func listDevicesHandler(d Deps, w http.ResponseWriter, r *http.Request) {
	u := authUser(r)
	devices, err := store.ListUserDevices(r.Context(), d.DB, u.ID)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err)
		return
	}
	items := make([]deviceView, 0, len(devices))
	for _, device := range devices {
		items = append(items, deviceView{UserDevice: device, Online: deviceOnline(d, u.ID, device.ID)})
	}
	writeJSON(w, http.StatusOK, map[string]any{"devices": items})
}

func deleteDeviceHandler(d Deps, w http.ResponseWriter, r *http.Request) {
	u, device, ok := loadDevice(d, w, r)
	if !ok {
		return
	}
	if err := store.DeleteUserDevice(r.Context(), d.DB, u.ID, device.ID); err != nil && !errors.Is(err, store.ErrNotFound) {
		writeError(w, http.StatusInternalServerError, err)
		return
	}
	// An open app stops mirroring and switches its local sync off.
	sendToDevice(d, u.ID, device.ID, map[string]string{"type": "revoked"})
	publishDeviceEvent(d, u.ID, map[string]string{"type": "device.updated", "device_id": device.ID})
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

func listDeviceSessionsHandler(d Deps, w http.ResponseWriter, r *http.Request) {
	u, device, ok := loadDevice(d, w, r)
	if !ok {
		return
	}
	sessions, err := store.ListDeviceSessions(r.Context(), d.DB, u.ID, device.ID)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"device":   deviceView{UserDevice: device, Online: deviceOnline(d, u.ID, device.ID)},
		"sessions": sessions,
	})
}

func readDeviceLive(d Deps, userID, deviceID, sessionID string) json.RawMessage {
	if d.Cache == nil {
		return nil
	}
	raw, ok := d.Cache.Get(deviceLiveKey(userID, deviceID, sessionID))
	if !ok || raw == "" {
		return nil
	}
	return json.RawMessage(raw)
}

func getDeviceSessionHandler(d Deps, w http.ResponseWriter, r *http.Request) {
	u, device, ok := loadDevice(d, w, r)
	if !ok {
		return
	}
	sid, ok := deviceSessionParam(w, r)
	if !ok {
		return
	}
	session, err := store.GetDeviceSession(r.Context(), d.DB, u.ID, device.ID, sid)
	if errors.Is(err, store.ErrNotFound) {
		writeError(w, http.StatusNotFound, errDeviceSessionAbsent)
		return
	}
	if err != nil {
		writeError(w, http.StatusInternalServerError, err)
		return
	}
	online := deviceOnline(d, u.ID, device.ID)
	body := map[string]any{"session": session.DeviceSessionMeta, "online": online}
	if session.View != "" {
		body["view"] = json.RawMessage(session.View)
	}
	if live := readDeviceLive(d, u.ID, device.ID, sid); live != nil {
		body["live"] = live
	}
	// Older sessions are mirrored on demand: ask the device once in a while.
	if session.View == "" && online {
		if d.Cache.SetNX("device:syncreq:"+u.ID+":"+device.ID+":"+sid, "1", deviceSyncRequestTTL) {
			sendToDevice(d, u.ID, device.ID, map[string]string{"type": "sync", "session_id": sid})
		}
		body["pending"] = true
	}
	writeJSON(w, http.StatusOK, body)
}

func getDeviceSessionLiveHandler(d Deps, w http.ResponseWriter, r *http.Request) {
	u, device, ok := loadDevice(d, w, r)
	if !ok {
		return
	}
	sid, ok := deviceSessionParam(w, r)
	if !ok {
		return
	}
	body := map[string]any{"live": nil}
	if live := readDeviceLive(d, u.ID, device.ID, sid); live != nil {
		body["live"] = live
	}
	writeJSON(w, http.StatusOK, body)
}

// sendDeviceMessageHandler relays text to an online device and waits for its
// ack. Without session_id the device starts a new task in an empty folder.
func sendDeviceMessageHandler(d Deps, w http.ResponseWriter, r *http.Request) {
	u, device, ok := loadDevice(d, w, r)
	if !ok {
		return
	}
	var req struct {
		SessionID string `json:"session_id"`
		Text      string `json:"text"`
	}
	if err := decodeJSON(r, &req); err != nil {
		writeError(w, http.StatusBadRequest, errInvalidInput)
		return
	}
	text := strings.TrimSpace(req.Text)
	if text == "" || utf8.RuneCountInString(text) > deviceTextMaxRunes {
		writeError(w, http.StatusBadRequest, errInvalidInput)
		return
	}
	action := "create"
	if req.SessionID != "" {
		if !deviceSessionIDPattern.MatchString(req.SessionID) {
			writeError(w, http.StatusNotFound, errDeviceSessionAbsent)
			return
		}
		if _, err := store.GetDeviceSession(r.Context(), d.DB, u.ID, device.ID, req.SessionID); err != nil {
			if errors.Is(err, store.ErrNotFound) {
				writeError(w, http.StatusNotFound, errDeviceSessionAbsent)
			} else {
				writeError(w, http.StatusInternalServerError, err)
			}
			return
		}
		action = "send"
	}
	if d.Cache == nil || !deviceOnline(d, u.ID, device.ID) {
		writeError(w, http.StatusConflict, errDeviceOffline)
		return
	}
	if !rateLimitUser(d, u.ID, "device.message", 30, time.Minute) {
		writeError(w, http.StatusTooManyRequests, errRateLimited)
		return
	}
	commandID := randToken(18)
	if commandID == "" {
		writeError(w, http.StatusInternalServerError, errors.New("could not create command id"))
		return
	}
	acks, unsubscribe := d.Cache.Subscribe("device-ack:" + commandID)
	defer unsubscribe()
	command := map[string]string{"type": "command", "id": commandID, "action": action, "text": text}
	if action == "send" {
		command["session_id"] = req.SessionID
	}
	sendToDevice(d, u.ID, device.ID, command)

	timer := time.NewTimer(deviceCommandTimeout)
	defer timer.Stop()
	for {
		select {
		case <-r.Context().Done():
			return
		case <-timer.C:
			writeError(w, http.StatusGatewayTimeout, errDeviceTimeout)
			return
		case raw := <-acks:
			var ack deviceAck
			if json.Unmarshal([]byte(raw), &ack) != nil || ack.UserID != u.ID || ack.DeviceID != device.ID {
				continue
			}
			if !ack.OK {
				code := ack.Error
				if !deviceErrorCodePattern.MatchString(code) {
					code = "device_rejected"
				}
				writeError(w, http.StatusConflict, errors.New(code))
				return
			}
			if !deviceSessionIDPattern.MatchString(ack.SessionID) || (action == "send" && ack.SessionID != req.SessionID) {
				writeError(w, http.StatusConflict, errDeviceSessionAbsent)
				return
			}
			if action == "create" {
				if err := store.EnsureDeviceSession(r.Context(), d.DB, u.ID, device.ID, ack.SessionID, clipRunes(text, 120)); err != nil {
					writeError(w, http.StatusInternalServerError, err)
					return
				}
			}
			writeJSON(w, http.StatusOK, map[string]any{"ok": true, "session_id": ack.SessionID})
			return
		}
	}
}

type deviceAck struct {
	UserID    string `json:"u"`
	DeviceID  string `json:"d"`
	OK        bool   `json:"ok"`
	Error     string `json:"error,omitempty"`
	SessionID string `json:"session_id,omitempty"`
}

// ---- Device side ------------------------------------------------------------------

func registerDeviceHandler(d Deps, w http.ResponseWriter, r *http.Request) {
	u := authUser(r)
	var req struct {
		ID         string `json:"id"`
		Name       string `json:"name"`
		Platform   string `json:"platform"`
		AppVersion string `json:"app_version"`
	}
	if err := decodeJSON(r, &req); err != nil || !deviceIDPattern.MatchString(req.ID) {
		writeError(w, http.StatusBadRequest, errInvalidInput)
		return
	}
	name := clipRunes(req.Name, 80)
	if name == "" {
		name = "Desktop"
	}
	platform := req.Platform
	if !devicePlatforms[platform] {
		platform = ""
	}
	device, err := store.RegisterUserDevice(r.Context(), d.DB, u.ID, req.ID, name, platform, clipRunes(req.AppVersion, 32))
	if errors.Is(err, store.ErrDeviceLimit) {
		writeError(w, http.StatusConflict, err)
		return
	}
	if err != nil {
		writeError(w, http.StatusInternalServerError, err)
		return
	}
	publishDeviceEvent(d, u.ID, map[string]string{"type": "device.updated", "device_id": device.ID})
	writeJSON(w, http.StatusOK, deviceView{UserDevice: device, Online: deviceOnline(d, u.ID, device.ID)})
}

// deviceConnectHandler is the device's long-lived stream: it marks the device
// online, carries relayed commands, and drops when the login session ends.
func deviceConnectHandler(d Deps, w http.ResponseWriter, r *http.Request) {
	u, device, ok := loadDevice(d, w, r)
	if !ok {
		return
	}
	fl, ok := w.(http.Flusher)
	if !ok || d.Cache == nil {
		writeError(w, http.StatusInternalServerError, fmt.Errorf("streaming unsupported"))
		return
	}
	claims, err := d.Auth.ParseAccess(readAccessToken(r))
	if err != nil {
		writeError(w, http.StatusUnauthorized, errAuthRequired)
		return
	}
	deviceHub.ensureStarted(d.Cache)
	_ = http.NewResponseController(w).SetWriteDeadline(time.Time{})
	w.Header().Set("Content-Type", "text/event-stream")
	w.Header().Set("Cache-Control", "no-cache")
	w.Header().Set("Connection", "keep-alive")
	w.Header().Set("X-Accel-Buffering", "no")

	key := deviceKey(u.ID, device.ID)
	conn := deviceHub.register(key)
	presence := devicePresenceKey(u.ID, device.ID)
	token := randToken(12)
	d.Cache.Set(presence, token, deviceOnlineTTL)
	_ = store.TouchUserDevice(r.Context(), d.DB, u.ID, device.ID)
	publishDeviceEvent(d, u.ID, map[string]string{"type": "device.updated", "device_id": device.ID})
	defer func() {
		deviceHub.unregister(key, conn)
		// A newer stream of the same device owns the key now; leave it online.
		if d.Cache.CompareAndDelete(presence, token) {
			publishDeviceEvent(d, u.ID, map[string]string{"type": "device.updated", "device_id": device.ID})
		}
		// The request context is already cancelled once the device disconnects.
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		_ = store.TouchUserDevice(ctx, d.DB, u.ID, device.ID)
	}()

	killCh, unsubKill := d.Cache.Subscribe("user:" + u.ID + ":kill")
	defer unsubKill()

	fmt.Fprint(w, "data: {\"type\":\"hello\"}\n\n")
	fl.Flush()

	heartbeat := time.NewTicker(deviceHeartbeatInterval)
	defer heartbeat.Stop()
	beats := 0
	for {
		select {
		case <-r.Context().Done():
			return
		case <-conn.done:
			return
		case <-killCh:
			return
		case p := <-conn.ch:
			fmt.Fprintf(w, "data: %s\n\n", p)
			fl.Flush()
		case <-heartbeat.C:
			// A signed-out or revoked desktop must stop receiving commands.
			state, err := store.GetUserAuthStateForSession(r.Context(), d.DB, u.ID, claims.SessionID)
			if err != nil || state.Status != "active" || state.TokenVer != claims.TV || !state.SessionActive {
				return
			}
			if current, ok := d.Cache.Get(presence); ok && current != token {
				return
			}
			d.Cache.Set(presence, token, deviceOnlineTTL)
			if beats++; beats%12 == 0 {
				_ = store.TouchUserDevice(r.Context(), d.DB, u.ID, device.ID)
			}
			fmt.Fprint(w, ": ping\n\n")
			fl.Flush()
		}
	}
}

func putDeviceSessionIndexHandler(d Deps, w http.ResponseWriter, r *http.Request) {
	u, device, ok := loadDevice(d, w, r)
	if !ok {
		return
	}
	var req struct {
		Sessions []deviceSessionInput `json:"sessions"`
	}
	if err := decodeJSON(r, &req); err != nil || len(req.Sessions) > store.MaxDeviceSessions {
		writeError(w, http.StatusBadRequest, errInvalidInput)
		return
	}
	metas := make([]store.DeviceSessionMeta, 0, len(req.Sessions))
	seen := map[string]bool{}
	for _, in := range req.Sessions {
		meta, valid := in.meta()
		if !valid || seen[meta.ID] {
			writeError(w, http.StatusBadRequest, errInvalidInput)
			return
		}
		seen[meta.ID] = true
		metas = append(metas, meta)
	}
	if err := store.ReplaceDeviceSessionIndex(r.Context(), d.DB, u.ID, device.ID, metas); err != nil {
		writeError(w, http.StatusInternalServerError, err)
		return
	}
	publishDeviceEvent(d, u.ID, map[string]string{"type": "device.session.updated", "device_id": device.ID, "kind": "index"})
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

func putDeviceSessionHandler(d Deps, w http.ResponseWriter, r *http.Request) {
	u, device, ok := loadDevice(d, w, r)
	if !ok {
		return
	}
	sid, ok := deviceSessionParam(w, r)
	if !ok {
		return
	}
	var req struct {
		Session deviceSessionInput `json:"session"`
		View    json.RawMessage    `json:"view"`
	}
	if err := decodeJSON(r, &req); err != nil {
		writeError(w, http.StatusBadRequest, errInvalidInput)
		return
	}
	req.Session.ID = sid
	meta, valid := req.Session.meta()
	if !valid || len(req.View) > deviceViewMaxBytes || !isJSONObject(req.View) {
		writeError(w, http.StatusBadRequest, errInvalidInput)
		return
	}
	rev, err := store.SaveDeviceSession(r.Context(), d.DB, u.ID, device.ID, meta, string(req.View))
	if errors.Is(err, store.ErrDeviceSessionLimit) {
		writeError(w, http.StatusConflict, err)
		return
	}
	if err != nil {
		writeError(w, http.StatusInternalServerError, err)
		return
	}
	publishDeviceEvent(d, u.ID, map[string]string{
		"type": "device.session.updated", "device_id": device.ID, "session_id": sid, "kind": "view", "rev": fmt.Sprint(rev),
	})
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "rev": rev})
}

// putDeviceSessionLiveHandler relays the in-progress turn (the streaming reply
// and running tools). It lives briefly in the cache, never in the database.
func putDeviceSessionLiveHandler(d Deps, w http.ResponseWriter, r *http.Request) {
	u, device, ok := loadDevice(d, w, r)
	if !ok {
		return
	}
	sid, ok := deviceSessionParam(w, r)
	if !ok {
		return
	}
	var req struct {
		Live json.RawMessage `json:"live"`
	}
	if err := decodeJSON(r, &req); err != nil || len(req.Live) > deviceLiveMaxBytes {
		writeError(w, http.StatusBadRequest, errInvalidInput)
		return
	}
	if d.Cache == nil {
		writeError(w, http.StatusServiceUnavailable, errors.New("unavailable"))
		return
	}
	key := deviceLiveKey(u.ID, device.ID, sid)
	if len(req.Live) == 0 || strings.TrimSpace(string(req.Live)) == "null" {
		d.Cache.Delete(key)
	} else if isJSONObject(req.Live) {
		d.Cache.Set(key, string(req.Live), deviceLiveTTL)
	} else {
		writeError(w, http.StatusBadRequest, errInvalidInput)
		return
	}
	publishDeviceEvent(d, u.ID, map[string]string{"type": "device.session.updated", "device_id": device.ID, "session_id": sid, "kind": "live"})
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

func ackDeviceCommandHandler(d Deps, w http.ResponseWriter, r *http.Request) {
	u, device, ok := loadDevice(d, w, r)
	if !ok {
		return
	}
	commandID := pathParam(r, "cid")
	if !deviceCommandIDPattern.MatchString(commandID) || d.Cache == nil {
		writeError(w, http.StatusBadRequest, errInvalidInput)
		return
	}
	var req struct {
		OK        bool   `json:"ok"`
		Error     string `json:"error"`
		SessionID string `json:"session_id"`
	}
	if err := decodeJSON(r, &req); err != nil {
		writeError(w, http.StatusBadRequest, errInvalidInput)
		return
	}
	ack := deviceAck{UserID: u.ID, DeviceID: device.ID, OK: req.OK}
	if !req.OK && deviceErrorCodePattern.MatchString(req.Error) {
		ack.Error = req.Error
	}
	if deviceSessionIDPattern.MatchString(req.SessionID) {
		ack.SessionID = req.SessionID
	}
	raw, _ := json.Marshal(ack)
	d.Cache.Publish("device-ack:"+commandID, string(raw))
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}
