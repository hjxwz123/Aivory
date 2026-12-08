package api

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"aivory/server/internal/store"
)

func TestDevicesMirrorSessionsAndRelayTextOnlyWhileOnline(t *testing.T) {
	db := openMigrated(t, filepath.Join(t.TempDir(), "devices.db"))
	defer db.Close()
	mustExec(t, db, `INSERT INTO users(id,email,password_hash) VALUES
		('owner','owner@example.test','h'),('other','other@example.test','h')`)
	d := Deps{DB: db, Cache: eventsTestCache}
	const deviceID = "dv_0123456789abcdef"

	call := func(user, method, target string, params map[string]string, body any, handler func(Deps, http.ResponseWriter, *http.Request)) *httptest.ResponseRecorder {
		var reader *bytes.Reader
		if body != nil {
			raw, _ := json.Marshal(body)
			reader = bytes.NewReader(raw)
		} else {
			reader = bytes.NewReader(nil)
		}
		req := httptest.NewRequest(method, target, reader)
		ctx := context.WithValue(req.Context(), userCtxKey{}, &store.User{ID: user, Role: "user", Status: "active"})
		ctx = context.WithValue(ctx, pathCtxKey{}, params)
		rec := httptest.NewRecorder()
		handler(d, rec, req.WithContext(ctx))
		return rec
	}
	dev := map[string]string{"id": deviceID}
	sess := map[string]string{"id": deviceID, "sid": "s-1"}

	if rec := call("owner", "POST", "/api/devices/register", nil, map[string]string{"id": deviceID, "name": "  Studio Mac  ", "platform": "darwin", "app_version": "1.2.0"}, registerDeviceHandler); rec.Code != 200 {
		t.Fatalf("register: %d %s", rec.Code, rec.Body.String())
	}
	if rec := call("owner", "POST", "/api/devices/register", nil, map[string]string{"id": "short"}, registerDeviceHandler); rec.Code != 400 {
		t.Fatalf("invalid id accepted: %d", rec.Code)
	}
	var list struct {
		Devices []deviceView `json:"devices"`
	}
	rec := call("owner", "GET", "/api/devices", nil, nil, listDevicesHandler)
	if json.Unmarshal(rec.Body.Bytes(), &list) != nil || len(list.Devices) != 1 || list.Devices[0].Name != "Studio Mac" || list.Devices[0].Online {
		t.Fatalf("unexpected device list: %s", rec.Body.String())
	}
	if rec := call("other", "GET", "/api/devices", nil, nil, listDevicesHandler); strings.Contains(rec.Body.String(), deviceID) {
		t.Fatal("another account saw the device")
	}

	index := map[string]any{"sessions": []map[string]any{
		{"id": "s-1", "title": "Fix tests", "workspace": "app", "message_count": 4, "modified_at": 2000},
		{"id": "s-2", "title": "Old", "workspace": "app", "message_count": 2, "modified_at": 1000},
	}}
	if rec := call("owner", "PUT", "/api/devices/x/sessions", dev, index, putDeviceSessionIndexHandler); rec.Code != 200 {
		t.Fatalf("index: %d %s", rec.Code, rec.Body.String())
	}
	view := map[string]any{"session": map[string]any{"title": "Fix tests", "workspace": "app", "message_count": 4, "modified_at": 2000},
		"view": map[string]any{"messages": []any{map[string]any{"id": "m1", "role": "user"}}}}
	if rec := call("owner", "PUT", "/api/devices/x/sessions/s-1", sess, view, putDeviceSessionHandler); rec.Code != 200 {
		t.Fatalf("save session: %d %s", rec.Code, rec.Body.String())
	}
	if rec := call("owner", "PUT", "/api/devices/x/sessions/s-1", sess, map[string]any{"session": map[string]any{}, "view": []int{1}}, putDeviceSessionHandler); rec.Code != 400 {
		t.Fatalf("non-object view accepted: %d", rec.Code)
	}
	rec = call("owner", "GET", "/api/devices/x/sessions/s-1", sess, nil, getDeviceSessionHandler)
	if rec.Code != 200 || !strings.Contains(rec.Body.String(), `"m1"`) || strings.Contains(rec.Body.String(), `"pending"`) {
		t.Fatalf("session read: %d %s", rec.Code, rec.Body.String())
	}
	if rec := call("other", "GET", "/api/devices/x/sessions/s-1", sess, nil, getDeviceSessionHandler); rec.Code != 404 {
		t.Fatalf("other account read the transcript: %d", rec.Code)
	}

	// The index replaces the mirror: a session the device dropped disappears.
	if rec := call("owner", "PUT", "/api/devices/x/sessions", dev, map[string]any{"sessions": []map[string]any{{"id": "s-1", "title": "Fix tests", "modified_at": 3000}}}, putDeviceSessionIndexHandler); rec.Code != 200 {
		t.Fatalf("index replace: %d", rec.Code)
	}
	rec = call("owner", "GET", "/api/devices/x/sessions", dev, nil, listDeviceSessionsHandler)
	if strings.Contains(rec.Body.String(), `"s-2"`) || !strings.Contains(rec.Body.String(), `"has_view":true`) {
		t.Fatalf("index not replaced or transcript lost: %s", rec.Body.String())
	}

	// Offline devices never receive text.
	if rec := call("owner", "POST", "/api/devices/x/messages", dev, map[string]string{"session_id": "s-1", "text": "continue"}, sendDeviceMessageHandler); rec.Code != http.StatusConflict || !strings.Contains(rec.Body.String(), "device_offline") {
		t.Fatalf("offline send: %d %s", rec.Code, rec.Body.String())
	}

	// Online: the command reaches the device stream and the ack answers the web.
	deviceHub.ensureStarted(d.Cache)
	conn := deviceHub.register(deviceKey("owner", deviceID))
	defer deviceHub.unregister(deviceKey("owner", deviceID), conn)
	d.Cache.Set(devicePresenceKey("owner", deviceID), "token", time.Minute)
	defer d.Cache.Delete(devicePresenceKey("owner", deviceID))

	done := make(chan *httptest.ResponseRecorder, 1)
	go func() {
		done <- call("owner", "POST", "/api/devices/x/messages", dev, map[string]string{"text": "  build a todo app  "}, sendDeviceMessageHandler)
	}()
	var command map[string]string
	if err := json.Unmarshal([]byte(waitEvent(t, conn.ch, 3*time.Second)), &command); err != nil {
		t.Fatalf("command: %v", err)
	}
	if command["type"] != "command" || command["action"] != "create" || command["text"] != "build a todo app" || command["session_id"] != "" {
		t.Fatalf("unexpected command: %v", command)
	}
	// Another account cannot answer for the device.
	call("other", "POST", "/ack", map[string]string{"id": deviceID, "cid": command["id"]}, map[string]any{"ok": true, "session_id": "evil"}, ackDeviceCommandHandler)
	if rec := call("owner", "POST", "/ack", map[string]string{"id": deviceID, "cid": command["id"]}, map[string]any{"ok": true, "session_id": "s-new"}, ackDeviceCommandHandler); rec.Code != 200 {
		t.Fatalf("ack: %d %s", rec.Code, rec.Body.String())
	}
	select {
	case rec := <-done:
		if rec.Code != 200 || !strings.Contains(rec.Body.String(), `"session_id":"s-new"`) {
			t.Fatalf("send reply: %d %s", rec.Code, rec.Body.String())
		}
	case <-time.After(3 * time.Second):
		t.Fatal("send did not return after the ack")
	}

	// The browser follows the acknowledged URL before a legacy desktop has
	// uploaded its first index/transcript. It must be readable, never a 404.
	createdParams := map[string]string{"id": deviceID, "sid": "s-new"}
	if rec := call("owner", "GET", "/api/devices/x/sessions/s-new", createdParams, nil, getDeviceSessionHandler); rec.Code != 200 || !strings.Contains(rec.Body.String(), `"pending":true`) {
		t.Fatalf("newly acknowledged task missing: %d %s", rec.Code, rec.Body.String())
	}
	if rec := call("other", "GET", "/api/devices/x/sessions/s-new", createdParams, nil, getDeviceSessionHandler); rec.Code != 404 {
		t.Fatalf("task leaked to another account: %d", rec.Code)
	}
	// Consume the on-demand sync event before the next command assertion.
	if payload := waitEvent(t, conn.ch, 3*time.Second); !strings.Contains(payload, `"type":"sync"`) {
		t.Fatalf("expected mirror request: %s", payload)
	}

	// A device error code is passed through; free text is not.
	go func() {
		done <- call("owner", "POST", "/api/devices/x/messages", dev, map[string]string{"session_id": "s-1", "text": "go on"}, sendDeviceMessageHandler)
	}()
	if err := json.Unmarshal([]byte(waitEvent(t, conn.ch, 3*time.Second)), &command); err != nil || command["action"] != "send" || command["session_id"] != "s-1" {
		t.Fatalf("send command: %v %v", err, command)
	}
	call("owner", "POST", "/ack", map[string]string{"id": deviceID, "cid": command["id"]}, map[string]any{"ok": false, "error": "session_busy"}, ackDeviceCommandHandler)
	if rec := <-done; rec.Code != http.StatusConflict || !strings.Contains(rec.Body.String(), "session_busy") {
		t.Fatalf("rejected send: %d %s", rec.Code, rec.Body.String())
	}

	// Removing the device tells the open app and forgets the mirror.
	if rec := call("owner", "DELETE", "/api/devices/x", dev, nil, deleteDeviceHandler); rec.Code != 200 {
		t.Fatalf("delete: %d", rec.Code)
	}
	if payload := waitEvent(t, conn.ch, 3*time.Second); !strings.Contains(payload, "revoked") {
		t.Fatalf("expected revoke, got %s", payload)
	}
	if rec := call("owner", "GET", "/api/devices/x/sessions/s-1", sess, nil, getDeviceSessionHandler); rec.Code != 404 {
		t.Fatalf("mirror survived removal: %d", rec.Code)
	}
}

func TestDeviceRegistrationIsCapped(t *testing.T) {
	db := openMigrated(t, filepath.Join(t.TempDir(), "devices-cap.db"))
	defer db.Close()
	mustExec(t, db, `INSERT INTO users(id,email,password_hash) VALUES('owner','owner@example.test','h')`)
	ctx := context.Background()
	for i := 0; i < store.MaxUserDevices; i++ {
		if _, err := store.RegisterUserDevice(ctx, db, "owner", "dv_cap_device_"+string(rune('a'+i))+"xxxx", "PC", "", ""); err != nil {
			t.Fatalf("register %d: %v", i, err)
		}
	}
	if _, err := store.RegisterUserDevice(ctx, db, "owner", "dv_cap_device_zzzzzz", "PC", "", ""); err != store.ErrDeviceLimit {
		t.Fatalf("expected limit, got %v", err)
	}
	// Re-registering an existing device still works at the cap.
	if _, err := store.RegisterUserDevice(ctx, db, "owner", "dv_cap_device_axxxx", "Renamed", "", ""); err != nil {
		t.Fatalf("refresh at cap: %v", err)
	}
}
