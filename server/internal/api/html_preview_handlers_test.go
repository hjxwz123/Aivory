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

	"aivory/server/internal/store"
)

func TestHTMLPreviewShareReturnsOnlySandboxedHTML(t *testing.T) {
	db := openMigrated(t, filepath.Join(t.TempDir(), "html-preview.db"))
	defer db.Close()
	mustExec(t, db, `INSERT INTO users(id,email,password_hash,role,status) VALUES('preview-admin','preview@example.test','h','admin','active')`)

	html := `<!doctype html><title>Shared</title><script>document.body.dataset.ready='yes'</script>`
	body, _ := json.Marshal(map[string]string{"html": html})
	req := httptest.NewRequest(http.MethodPost, "/api/html-previews", bytes.NewReader(body))
	req = req.WithContext(context.WithValue(req.Context(), userCtxKey{}, &store.User{ID: "preview-admin", Role: "admin", Status: "active"}))
	rec := httptest.NewRecorder()
	createHTMLPreviewShareHandler(Deps{DB: db}, rec, req)
	if rec.Code != http.StatusCreated {
		t.Fatalf("create status=%d body=%s", rec.Code, rec.Body.String())
	}
	var created struct {
		ID  string `json:"id"`
		URL string `json:"url"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &created); err != nil || !strings.HasPrefix(created.ID, "hp_") || created.URL == "" {
		t.Fatalf("invalid create response: body=%s err=%v", rec.Body.String(), err)
	}

	publicReq := httptest.NewRequest(http.MethodGet, created.URL, nil)
	publicReq = publicReq.WithContext(context.WithValue(publicReq.Context(), pathCtxKey{}, map[string]string{"token": created.ID}))
	publicRec := httptest.NewRecorder()
	publicHTMLPreviewShareHandler(Deps{DB: db}, publicRec, publicReq)
	if publicRec.Code != http.StatusOK || publicRec.Body.String() != html {
		t.Fatalf("public status=%d body=%q", publicRec.Code, publicRec.Body.String())
	}
	if got := publicRec.Header().Get("Content-Type"); got != "text/html; charset=utf-8" {
		t.Fatalf("Content-Type=%q", got)
	}
	csp := publicRec.Header().Get("Content-Security-Policy")
	if !strings.Contains(csp, "sandbox allow-scripts") || strings.Contains(csp, "allow-same-origin") {
		t.Fatalf("unsafe Content-Security-Policy=%q", csp)
	}
	// The upgrade directive has to be conditional on the transport. On plain HTTP
	// it rewrites the shared page's OWN /tailwind-browser.js to https, which
	// fails with ERR_SSL_PROTOCOL_ERROR and leaves the artifact unstyled — the
	// "blank preview" symptom. httptest requests carry no TLS and no forwarding
	// header, so this is the plain-HTTP case.
	if strings.Contains(csp, "upgrade-insecure-requests") {
		t.Fatalf("plain-http CSP must not upgrade insecure requests: %q", csp)
	}

	secureReq := httptest.NewRequest(http.MethodGet, created.URL, nil)
	secureReq = secureReq.WithContext(context.WithValue(secureReq.Context(), pathCtxKey{}, map[string]string{"token": created.ID}))
	secureReq.Header.Set("X-Forwarded-Proto", "https")
	secureRec := httptest.NewRecorder()
	publicHTMLPreviewShareHandler(Deps{DB: db}, secureRec, secureReq)
	if got := secureRec.Header().Get("Content-Security-Policy"); !strings.Contains(got, "upgrade-insecure-requests") {
		t.Fatalf("https Content-Security-Policy must upgrade insecure requests: %q", got)
	}
	if got := publicRec.Header().Get("Referrer-Policy"); got != "no-referrer" {
		t.Fatalf("Referrer-Policy=%q", got)
	}
	if got := publicRec.Header().Get("Cache-Control"); got != "no-store" {
		t.Fatalf("revocable previews must not be cached: %q", got)
	}
}

func TestHTMLPreviewShareRejectsOversizedHTML(t *testing.T) {
	reqBody, _ := json.Marshal(map[string]string{"html": strings.Repeat("x", maxHTMLPreviewShareBytes+1)})
	req := httptest.NewRequest(http.MethodPost, "/api/html-previews", bytes.NewReader(reqBody))
	req = req.WithContext(context.WithValue(req.Context(), userCtxKey{}, &store.User{ID: "unused"}))
	rec := httptest.NewRecorder()
	createHTMLPreviewShareHandler(Deps{}, rec, req)
	if rec.Code != http.StatusRequestEntityTooLarge {
		t.Fatalf("status=%d body=%s", rec.Code, rec.Body.String())
	}
}

func TestHTMLPreviewShareFollowsCurrentArtifactPermission(t *testing.T) {
	db := openMigrated(t, filepath.Join(t.TempDir(), "html-preview-permission.db"))
	defer db.Close()
	permissions := store.DefaultUserGroupPermissions()
	allowedRaw, _ := json.Marshal(permissions)
	mustExec(t, db, `INSERT INTO user_groups(id,name,permissions) VALUES('preview-group','Preview group',?)`, string(allowedRaw))
	mustExec(t, db, `INSERT INTO users(id,email,password_hash,role,status,group_id) VALUES('preview-user','preview-user@example.test','h','user','active','preview-group')`)

	share, err := store.CreateHTMLPreviewShare(t.Context(), db, "preview-user", "<h1>Preview</h1>")
	if err != nil {
		t.Fatalf("create preview share: %v", err)
	}
	open := func() int {
		req := httptest.NewRequest(http.MethodGet, "/api/public/html-previews/"+share.ID, nil)
		req = req.WithContext(context.WithValue(req.Context(), pathCtxKey{}, map[string]string{"token": share.ID}))
		rec := httptest.NewRecorder()
		publicHTMLPreviewShareHandler(Deps{DB: db}, rec, req)
		return rec.Code
	}
	setPermissions := func(update func(*store.UserGroupPermissions)) {
		next := store.DefaultUserGroupPermissions()
		update(&next)
		raw, _ := json.Marshal(next)
		mustExec(t, db, `UPDATE user_groups SET permissions=? WHERE id='preview-group'`, string(raw))
	}

	// Conversation sharing is a separate switch: turning it off leaves the page up.
	setPermissions(func(p *store.UserGroupPermissions) { p.AllowSharing = false })
	if code := open(); code != http.StatusOK {
		t.Fatalf("status=%d, want the preview to stay up when only conversation sharing is off", code)
	}
	setPermissions(func(p *store.UserGroupPermissions) { p.AllowArtifacts = false })
	if code := open(); code != http.StatusNotFound {
		t.Fatalf("status=%d, want not found after the Artifacts permission is revoked", code)
	}
}

func TestAdminCanListSearchAndDeleteHTMLPreviewShares(t *testing.T) {
	db := openMigrated(t, filepath.Join(t.TempDir(), "html-preview-admin.db"))
	defer db.Close()
	mustExec(t, db, `INSERT INTO users(id,email,name,password_hash,role,status) VALUES
		('preview-a','alpha@example.test','Alpha','h','user','active'),
		('preview-b','beta@example.test','Beta','h','user','active')`)
	mustExec(t, db, `INSERT INTO html_preview_shares(id,user_id,html,created_at) VALUES
		('hp_alpha','preview-a','<h1>Alpha</h1>',100),
		('hp_beta','preview-b','<h1>Beta</h1>',200)`)

	listReq := httptest.NewRequest(http.MethodGet, "/api/admin/html-previews?q=beta&limit=10&offset=0", nil)
	listRec := httptest.NewRecorder()
	listHTMLPreviewSharesAdmin(Deps{DB: db}, listRec, listReq)
	if listRec.Code != http.StatusOK {
		t.Fatalf("list status=%d body=%s", listRec.Code, listRec.Body.String())
	}
	var page struct {
		Items []store.AdminHTMLPreviewShare `json:"items"`
		Total int                           `json:"total"`
		Limit int                           `json:"limit"`
	}
	if err := json.Unmarshal(listRec.Body.Bytes(), &page); err != nil {
		t.Fatalf("decode list: %v", err)
	}
	if page.Total != 1 || page.Limit != 10 || len(page.Items) != 1 || page.Items[0].ID != "hp_beta" {
		t.Fatalf("unexpected page: %+v", page)
	}
	if page.Items[0].UserEmail != "beta@example.test" || page.Items[0].UserName != "Beta" {
		t.Fatalf("missing owner metadata: %+v", page.Items[0])
	}

	deleteReq := httptest.NewRequest(http.MethodDelete, "/api/admin/html-previews/hp_beta", nil)
	deleteReq = deleteReq.WithContext(context.WithValue(deleteReq.Context(), pathCtxKey{}, map[string]string{"id": "hp_beta"}))
	deleteRec := httptest.NewRecorder()
	deleteHTMLPreviewShareAdmin(Deps{DB: db}, deleteRec, deleteReq)
	if deleteRec.Code != http.StatusOK {
		t.Fatalf("delete status=%d body=%s", deleteRec.Code, deleteRec.Body.String())
	}

	publicReq := httptest.NewRequest(http.MethodGet, "/api/public/html-previews/hp_beta", nil)
	publicReq = publicReq.WithContext(context.WithValue(publicReq.Context(), pathCtxKey{}, map[string]string{"token": "hp_beta"}))
	publicRec := httptest.NewRecorder()
	publicHTMLPreviewShareHandler(Deps{DB: db}, publicRec, publicReq)
	if publicRec.Code != http.StatusNotFound {
		t.Fatalf("deleted public preview status=%d body=%s", publicRec.Code, publicRec.Body.String())
	}
}

func TestHTMLPreviewAdminRoutesRequireAuthentication(t *testing.T) {
	db := openMigrated(t, filepath.Join(t.TempDir(), "html-preview-admin-auth.db"))
	defer db.Close()
	router := NewRouter(Deps{DB: db})

	for _, test := range []struct {
		method string
		path   string
	}{
		{method: http.MethodGet, path: "/api/admin/html-previews"},
		{method: http.MethodDelete, path: "/api/admin/html-previews/hp_test"},
	} {
		rec := httptest.NewRecorder()
		router.ServeHTTP(rec, httptest.NewRequest(test.method, test.path, nil))
		if rec.Code != http.StatusUnauthorized {
			t.Fatalf("%s %s status=%d body=%s", test.method, test.path, rec.Code, rec.Body.String())
		}
	}
}
