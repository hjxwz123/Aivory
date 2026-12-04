package api

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"

	"aivory/server/internal/store"
)

func TestWorkShareSnapshotLifecycle(t *testing.T) {
	db := openMigrated(t, filepath.Join(t.TempDir(), "work-share.db"))
	defer db.Close()
	permissions := store.DefaultUserGroupPermissions()
	allowed, _ := json.Marshal(permissions)
	mustExec(t, db, `INSERT INTO user_groups(id,name,permissions) VALUES('sharing-group','Sharing',?)`, string(allowed))
	mustExec(t, db, `INSERT INTO users(id,email,name,password_hash,role,group_id) VALUES('publisher','publisher@example.test','Publisher','h','user','sharing-group')`)
	mustExec(t, db, `INSERT INTO users(id,email,password_hash,role) VALUES('viewer','viewer@example.test','h','user')`)
	deps := Deps{DB: db}
	call := func(h handler, method, user string, params map[string]string, body string, want int) *httptest.ResponseRecorder {
		t.Helper()
		req := httptest.NewRequest(method, "/api/test", strings.NewReader(body))
		ctx := context.WithValue(req.Context(), pathCtxKey{}, params)
		if user != "" {
			ctx = context.WithValue(ctx, userCtxKey{}, &store.User{ID: user, Role: "user", Status: "active"})
		}
		rec := httptest.NewRecorder()
		h(deps, rec, req.WithContext(ctx))
		if rec.Code != want {
			t.Fatalf("%s %v returned %d, want %d: %s", method, params, rec.Code, want, rec.Body.String())
		}
		return rec
	}
	session := map[string]string{"id": "local-session"}
	ownerRequest := func(method, user, body string, want int) *httptest.ResponseRecorder {
		t.Helper()
		return call(workShareHandler, method, user, session, body, want)
	}
	create := func(body string) string {
		t.Helper()
		rec := ownerRequest(http.MethodPost, "publisher", body, http.StatusCreated)
		var info shareInfo
		if err := json.Unmarshal(rec.Body.Bytes(), &info); err != nil || !store.IsWorkShareToken(info.ID) {
			t.Fatalf("invalid share descriptor: %s", rec.Body.String())
		}
		return info.ID
	}
	public := func(id string, want int) string {
		t.Helper()
		return call(publicSharedHandler, http.MethodGet, "", map[string]string{"token": id}, "", want).Body.String()
	}

	ownerRequest(http.MethodPost, "publisher", `{"messages":[{"role":"tool","text":"private"}]}`, http.StatusBadRequest)
	first := create(`{"title":"Work task","cwd":"private path","messages":[
		{"role":"user","text":"Prompt","author_name":"spoofed name","attachments":[{"url":"private file"}]},
		{"role":"assistant","text":"First answer","blocks":[{"kind":"thinking","text":"private reasoning"}]}
	]}`)
	if got := ownerRequest(http.MethodGet, "viewer", "", http.StatusOK).Body.String(); !strings.Contains(got, `"share":null`) {
		t.Fatalf("another account saw the owner share: %s", got)
	}
	ownerRequest(http.MethodDelete, "viewer", "", http.StatusOK)
	call(deleteUserConversationShare, http.MethodDelete, "viewer", map[string]string{"id": first}, "", http.StatusNotFound)
	if got := public(first, http.StatusOK); !strings.Contains(got, "First answer") || !strings.Contains(got, "Publisher") || strings.Contains(got, "private") || strings.Contains(got, "spoofed") {
		t.Fatalf("unexpected public snapshot: %s", got)
	}
	if got := ownerRequest(http.MethodGet, "publisher", "", http.StatusOK).Body.String(); !strings.Contains(got, first) || strings.Contains(got, "First answer") {
		t.Fatalf("unexpected owner descriptor: %s", got)
	}
	cloned := call(cloneSharedConversationHandler, http.MethodPost, "viewer", map[string]string{"token": first}, "", http.StatusCreated)
	var conv store.Conversation
	if err := json.Unmarshal(cloned.Body.Bytes(), &conv); err != nil || conv.UserID != "viewer" || conv.Title != "Work task" {
		t.Fatalf("unexpected cloned conversation: %s", cloned.Body.String())
	}
	messages, err := store.ListMessages(t.Context(), db, conv.ID, "")
	if err != nil || len(messages) != 2 || !strings.Contains(string(messages[1].Blocks), "First answer") {
		t.Fatalf("clone did not preserve the published text: %v, %v", messages, err)
	}

	second := create(`{"title":"Work task","messages":[{"role":"assistant","text":"Second answer"}]}`)
	if second == first {
		t.Fatal("updating a share must replace the token")
	}
	public(first, http.StatusNotFound)
	links := call(listUserConversationShares, http.MethodGet, "publisher", nil, "", http.StatusOK).Body.String()
	if !strings.Contains(links, second) || strings.Contains(links, first) || strings.Contains(links, "Second answer") {
		t.Fatalf("unexpected owner link list: %s", links)
	}
	permissions.AllowSharing = false
	denied, _ := json.Marshal(permissions)
	mustExec(t, db, `UPDATE user_groups SET permissions=? WHERE id='sharing-group'`, string(denied))
	public(second, http.StatusNotFound)
	ownerRequest(http.MethodPost, "publisher", `{"messages":[{"role":"assistant","text":"Blocked"}]}`, http.StatusForbidden)
	call(deleteUserConversationShare, http.MethodDelete, "publisher", map[string]string{"id": second}, "", http.StatusOK)
	mustExec(t, db, `UPDATE user_groups SET permissions=? WHERE id='sharing-group'`, string(allowed))
	public(second, http.StatusNotFound)
	third := create(`{"title":"Work task","messages":[{"role":"assistant","text":"Third answer"}]}`)
	ownerRequest(http.MethodDelete, "publisher", "", http.StatusOK)
	public(third, http.StatusNotFound)
}
