package api

import (
	"bytes"
	"context"
	"encoding/json"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"

	"aivory/server/internal/config"
	"aivory/server/internal/store"
)

type webArtifactUpload struct {
	path, body string
}

func webArtifactRequest(t *testing.T, userID string, manifest map[string]any, files []webArtifactUpload) *http.Request {
	t.Helper()
	var body bytes.Buffer
	writer := multipart.NewWriter(&body)
	raw, _ := json.Marshal(manifest)
	if err := writer.WriteField("manifest", string(raw)); err != nil {
		t.Fatal(err)
	}
	for _, file := range files {
		part, err := writer.CreateFormFile("file", file.path)
		if err != nil {
			t.Fatal(err)
		}
		_, _ = part.Write([]byte(file.body))
	}
	_ = writer.Close()
	req := httptest.NewRequest(http.MethodPost, "/api/web-artifacts", &body)
	req.Header.Set("Content-Type", writer.FormDataContentType())
	return req.WithContext(context.WithValue(req.Context(), userCtxKey{}, &store.User{ID: userID, Role: "admin", Status: "active"}))
}

func newWebArtifactFixture(t *testing.T) (Deps, *mux) {
	t.Helper()
	db := openMigrated(t, filepath.Join(t.TempDir(), "web-artifacts.db"))
	t.Cleanup(func() { _ = db.Close() })
	mustExec(t, db, `INSERT INTO users(id,email,password_hash,role,status) VALUES('artifact-owner','artifact@example.test','h','admin','active')`)
	d := Deps{DB: db, Config: config.Config{UploadDir: t.TempDir()}}
	mx := newMux()
	mx.handle("GET", "/api/public/web-artifacts/:token", wrap(d, publicWebArtifactRootHandler))
	mx.handle("GET", "/api/public/web-artifacts/:token/*path", wrap(d, publicWebArtifactFileHandler))
	return d, mx
}

func createTestWebArtifact(t *testing.T, d Deps, manifest map[string]any, files []webArtifactUpload) map[string]any {
	t.Helper()
	rec := httptest.NewRecorder()
	createWebArtifactHandler(d, rec, webArtifactRequest(t, "artifact-owner", manifest, files))
	if rec.Code != http.StatusCreated {
		t.Fatalf("create status=%d body=%s", rec.Code, rec.Body.String())
	}
	var created map[string]any
	if err := json.Unmarshal(rec.Body.Bytes(), &created); err != nil {
		t.Fatal(err)
	}
	return created
}

func getArtifact(mx *mux, path string, headers map[string]string) *httptest.ResponseRecorder {
	req := httptest.NewRequest(http.MethodGet, path, nil)
	for key, value := range headers {
		req.Header.Set(key, value)
	}
	rec := httptest.NewRecorder()
	mx.ServeHTTP(rec, req)
	return rec
}

func TestWebArtifactServesSeparateFilesUnderSandbox(t *testing.T) {
	d, mx := newWebArtifactFixture(t)
	created := createTestWebArtifact(t, d, map[string]any{
		"title": "Landing page", "source": "work",
		"paths": []string{"index.html", "css/style.css", "js/app.js", "docs/index.html"},
	}, []webArtifactUpload{
		{"index.html", `<!doctype html><link rel="stylesheet" href="css/style.css"><script src="js/app.js"></script>`},
		{"css/style.css", `body{color:red}`},
		{"js/app.js", `document.title='ok'`},
		{"docs/index.html", `<p>docs</p>`},
	})
	id, _ := created["id"].(string)
	if !strings.HasPrefix(id, store.WebArtifactIDPrefix) || created["url"] != "/api/public/web-artifacts/"+id+"/" || created["entry"] != "index.html" {
		t.Fatalf("unexpected create response: %v", created)
	}
	if created["file_count"].(float64) != 4 || created["source"] != "work" || created["title"] != "Landing page" {
		t.Fatalf("unexpected summary: %v", created)
	}

	// Without the trailing slash relative URLs would resolve one level up.
	if rec := getArtifact(mx, "/api/public/web-artifacts/"+id, nil); rec.Code != http.StatusFound || rec.Header().Get("Location") != "/api/public/web-artifacts/"+id+"/" {
		t.Fatalf("root redirect status=%d location=%q", rec.Code, rec.Header().Get("Location"))
	}
	root := getArtifact(mx, "/api/public/web-artifacts/"+id+"/", nil)
	if root.Code != http.StatusOK || !strings.Contains(root.Body.String(), "css/style.css") {
		t.Fatalf("entry status=%d body=%q", root.Code, root.Body.String())
	}
	if got := root.Header().Get("Content-Type"); got != "text/html; charset=utf-8" {
		t.Fatalf("entry Content-Type=%q", got)
	}
	csp := root.Header().Get("Content-Security-Policy")
	if !strings.HasPrefix(csp, "sandbox allow-scripts") || strings.Contains(csp, "allow-same-origin") {
		t.Fatalf("unsafe CSP %q", csp)
	}
	if root.Header().Get("X-Content-Type-Options") != "nosniff" || root.Header().Get("Referrer-Policy") != "no-referrer" {
		t.Fatalf("missing hardening headers: %v", root.Header())
	}

	css := getArtifact(mx, "/api/public/web-artifacts/"+id+"/css/style.css", map[string]string{"Sec-Fetch-Site": "cross-site", "Sec-Fetch-Dest": "style"})
	if css.Code != http.StatusOK || css.Body.String() != "body{color:red}" || css.Header().Get("Content-Type") != "text/css; charset=utf-8" {
		t.Fatalf("css status=%d type=%q body=%q", css.Code, css.Header().Get("Content-Type"), css.Body.String())
	}
	etag := css.Header().Get("ETag")
	if etag == "" || css.Header().Get("Cache-Control") != "no-cache" {
		t.Fatalf("css cache headers: %v", css.Header())
	}
	if rec := getArtifact(mx, "/api/public/web-artifacts/"+id+"/css/style.css", map[string]string{"If-None-Match": etag}); rec.Code != http.StatusNotModified {
		t.Fatalf("revalidation status=%d", rec.Code)
	}
	js := getArtifact(mx, "/api/public/web-artifacts/"+id+"/js/app.js", nil)
	if js.Code != http.StatusOK || js.Header().Get("Content-Type") != "text/javascript; charset=utf-8" {
		t.Fatalf("js status=%d type=%q", js.Code, js.Header().Get("Content-Type"))
	}

	// An Aivory page must not be able to run published files as its own code.
	if rec := getArtifact(mx, "/api/public/web-artifacts/"+id+"/js/app.js", map[string]string{"Sec-Fetch-Site": "same-origin", "Sec-Fetch-Dest": "script"}); rec.Code != http.StatusForbidden {
		t.Fatalf("same-origin script load status=%d", rec.Code)
	}
	// Framing the page from the app (a preview) is still allowed.
	if rec := getArtifact(mx, "/api/public/web-artifacts/"+id+"/", map[string]string{"Sec-Fetch-Site": "same-origin", "Sec-Fetch-Dest": "iframe"}); rec.Code != http.StatusOK {
		t.Fatalf("same-origin iframe status=%d", rec.Code)
	}

	if rec := getArtifact(mx, "/api/public/web-artifacts/"+id+"/docs", nil); rec.Code != http.StatusFound || rec.Header().Get("Location") != "/api/public/web-artifacts/"+id+"/docs/" {
		t.Fatalf("folder redirect status=%d location=%q", rec.Code, rec.Header().Get("Location"))
	}
	if rec := getArtifact(mx, "/api/public/web-artifacts/"+id+"/docs/", nil); rec.Code != http.StatusOK || rec.Body.String() != "<p>docs</p>" {
		t.Fatalf("folder index status=%d body=%q", rec.Code, rec.Body.String())
	}
	for _, missing := range []string{"/missing.js", "/../index.html", "/.env"} {
		if rec := getArtifact(mx, "/api/public/web-artifacts/"+id+missing, nil); rec.Code != http.StatusNotFound {
			t.Fatalf("%s status=%d", missing, rec.Code)
		}
	}
	if rec := getArtifact(mx, "/api/public/web-artifacts/wa_unknown/", nil); rec.Code != http.StatusNotFound {
		t.Fatalf("unknown token status=%d", rec.Code)
	}

	// The files live in the owner's file space, grouped by Artifact.
	var relPath, kind string
	if err := d.DB.QueryRow(`SELECT rel_path, kind FROM files WHERE filename='style.css' AND user_id='artifact-owner'`).Scan(&relPath, &kind); err != nil {
		t.Fatal(err)
	}
	if !strings.HasPrefix(relPath, "Artifacts/Landing page (") || !strings.HasSuffix(relPath, ")/css/style.css") || kind != "web" {
		t.Fatalf("file space row rel_path=%q kind=%q", relPath, kind)
	}
	used, err := store.UserStorageUsage(context.Background(), d.DB, "artifact-owner")
	if err != nil || used <= 0 {
		t.Fatalf("artifact bytes must count toward storage: used=%d err=%v", used, err)
	}

	// Deleting a file from the file space removes it from the page.
	mustExec(t, d.DB, `DELETE FROM files WHERE filename='app.js' AND user_id='artifact-owner'`)
	if rec := getArtifact(mx, "/api/public/web-artifacts/"+id+"/js/app.js", nil); rec.Code != http.StatusNotFound {
		t.Fatalf("deleted file status=%d", rec.Code)
	}
}

func TestWebArtifactEntryInSubfolderRedirects(t *testing.T) {
	d, mx := newWebArtifactFixture(t)
	created := createTestWebArtifact(t, d, map[string]any{"entry": "dist/page.html", "paths": []string{"dist/page.html", "dist/a.css"}},
		[]webArtifactUpload{{"dist/page.html", "<p>x</p>"}, {"dist/a.css", "p{}"}})
	id := created["id"].(string)
	if created["title"] != "page" {
		t.Fatalf("default title=%v", created["title"])
	}
	rec := getArtifact(mx, "/api/public/web-artifacts/"+id+"/", nil)
	if rec.Code != http.StatusFound || rec.Header().Get("Location") != "/api/public/web-artifacts/"+id+"/dist/page.html" {
		t.Fatalf("status=%d location=%q", rec.Code, rec.Header().Get("Location"))
	}
}

func TestWebArtifactRejectsInvalidUploads(t *testing.T) {
	d, _ := newWebArtifactFixture(t)
	for name, test := range map[string]struct {
		manifest map[string]any
		files    []webArtifactUpload
		status   int
	}{
		"no html":        {map[string]any{"paths": []string{"a.css"}}, []webArtifactUpload{{"a.css", "x"}}, http.StatusBadRequest},
		"parent path":    {map[string]any{"paths": []string{"../index.html"}}, []webArtifactUpload{{"index.html", "x"}}, http.StatusBadRequest},
		"hidden file":    {map[string]any{"paths": []string{"index.html", ".env"}}, []webArtifactUpload{{"index.html", "x"}, {".env", "x"}}, http.StatusBadRequest},
		"unknown type":   {map[string]any{"paths": []string{"index.html", "run.exe"}}, []webArtifactUpload{{"index.html", "x"}, {"run.exe", "x"}}, http.StatusBadRequest},
		"duplicate":      {map[string]any{"paths": []string{"index.html", "index.html"}}, []webArtifactUpload{{"index.html", "x"}, {"index.html", "x"}}, http.StatusBadRequest},
		"missing file":   {map[string]any{"paths": []string{"index.html", "a.css"}}, []webArtifactUpload{{"index.html", "x"}}, http.StatusBadRequest},
		"extra file":     {map[string]any{"paths": []string{"index.html"}}, []webArtifactUpload{{"index.html", "x"}, {"a.css", "x"}}, http.StatusBadRequest},
		"entry not html": {map[string]any{"entry": "a.css", "paths": []string{"index.html", "a.css"}}, []webArtifactUpload{{"index.html", "x"}, {"a.css", "x"}}, http.StatusBadRequest},
	} {
		t.Run(name, func(t *testing.T) {
			rec := httptest.NewRecorder()
			createWebArtifactHandler(d, rec, webArtifactRequest(t, "artifact-owner", test.manifest, test.files))
			if rec.Code != test.status {
				t.Fatalf("status=%d body=%s", rec.Code, rec.Body.String())
			}
		})
	}
	var files, artifacts int
	_ = d.DB.QueryRow(`SELECT COUNT(*) FROM files`).Scan(&files)
	_ = d.DB.QueryRow(`SELECT COUNT(*) FROM web_artifacts`).Scan(&artifacts)
	if files != 0 || artifacts != 0 {
		t.Fatalf("rejected uploads left rows: files=%d artifacts=%d", files, artifacts)
	}
}

func TestWebArtifactListIncludesLegacyPreviewsAndRevokes(t *testing.T) {
	d, mx := newWebArtifactFixture(t)
	if _, err := store.CreateHTMLPreviewShare(context.Background(), d.DB, "artifact-owner", "<p>old</p>"); err != nil {
		t.Fatal(err)
	}
	created := createTestWebArtifact(t, d, map[string]any{"title": "New", "paths": []string{"index.html"}}, []webArtifactUpload{{"index.html", "<p>new</p>"}})
	id := created["id"].(string)

	req := httptest.NewRequest(http.MethodGet, "/api/web-artifacts", nil)
	req = req.WithContext(context.WithValue(req.Context(), userCtxKey{}, &store.User{ID: "artifact-owner", Role: "admin", Status: "active"}))
	rec := httptest.NewRecorder()
	listMyWebArtifactsHandler(d, rec, req)
	var list struct {
		Items []struct {
			ID, Kind, Title, URL string
			FileCount            int `json:"file_count"`
		} `json:"items"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &list); err != nil || len(list.Items) != 2 {
		t.Fatalf("list status=%d body=%s", rec.Code, rec.Body.String())
	}
	kinds := map[string]string{}
	for _, item := range list.Items {
		kinds[item.Kind] = item.URL
	}
	if kinds["artifact"] != "/api/public/web-artifacts/"+id+"/" || !strings.HasPrefix(kinds["legacy"], "/api/public/html-previews/hp_") {
		t.Fatalf("unexpected list: %+v", list.Items)
	}
	if strings.Contains(rec.Body.String(), "artifact@example.test") {
		t.Fatal("member list must not repeat owner identity")
	}

	adminRec := httptest.NewRecorder()
	listWebArtifactsAdmin(d, adminRec, httptest.NewRequest(http.MethodGet, "/api/admin/web-artifacts?q=new", nil))
	if !strings.Contains(adminRec.Body.String(), `"total":1`) || !strings.Contains(adminRec.Body.String(), "artifact@example.test") {
		t.Fatalf("admin search body=%s", adminRec.Body.String())
	}

	del := httptest.NewRequest(http.MethodDelete, "/api/web-artifacts/"+id, nil)
	del = del.WithContext(context.WithValue(context.WithValue(del.Context(), userCtxKey{}, &store.User{ID: "artifact-owner"}), pathCtxKey{}, map[string]string{"id": id}))
	delRec := httptest.NewRecorder()
	deleteMyWebArtifactHandler(d, delRec, del)
	if delRec.Code != http.StatusOK {
		t.Fatalf("delete status=%d", delRec.Code)
	}
	if rec := getArtifact(mx, "/api/public/web-artifacts/"+id+"/", nil); rec.Code != http.StatusNotFound {
		t.Fatalf("revoked artifact status=%d", rec.Code)
	}
	var kept int
	_ = d.DB.QueryRow(`SELECT COUNT(*) FROM files WHERE user_id='artifact-owner'`).Scan(&kept)
	if kept != 1 {
		t.Fatalf("revoking keeps the files in the file space: %d", kept)
	}
}

func myArtifactRequest(method, target, userID string, params map[string]string, body string) *http.Request {
	req := httptest.NewRequest(method, target, strings.NewReader(body))
	ctx := context.WithValue(req.Context(), userCtxKey{}, &store.User{ID: userID, Role: "admin", Status: "active"})
	if params != nil {
		ctx = context.WithValue(ctx, pathCtxKey{}, params)
	}
	return req.WithContext(ctx)
}

func TestWebArtifactDeleteWithFilesAndPruneAfterFileDelete(t *testing.T) {
	d, mx := newWebArtifactFixture(t)
	files := []webArtifactUpload{{"index.html", "<p>a</p>"}, {"app.js", "console.log(1)"}}
	first := createTestWebArtifact(t, d, map[string]any{"title": "Timer", "paths": []string{"index.html", "app.js"}}, files)["id"].(string)
	second := createTestWebArtifact(t, d, map[string]any{"title": "Notes", "paths": []string{"index.html", "app.js"}}, files)["id"].(string)

	// The file inventory labels Artifact files as their own origin.
	inventory, err := store.ListAdminFiles(context.Background(), d.DB, store.AdminFileFilter{Origin: "artifact"}, 50, 0)
	if err != nil || len(inventory) != 4 {
		t.Fatalf("artifact origin rows=%d err=%v", len(inventory), err)
	}

	// Deleting one non-entry file updates the live count.
	var jsID string
	_ = d.DB.QueryRow(`SELECT f.id FROM web_artifact_files m JOIN files f ON f.id=m.file_id WHERE m.artifact_id=? AND m.path='app.js'`, second).Scan(&jsID)
	rec := httptest.NewRecorder()
	deleteMyFilesHandler(d, rec, myArtifactRequest(http.MethodPost, "/api/me/files/delete", "artifact-owner", nil, `{"items":[{"id":"`+jsID+`","source":"file"}]}`))
	if rec.Code != http.StatusOK {
		t.Fatalf("delete file status=%d body=%s", rec.Code, rec.Body.String())
	}
	items, err := store.ListPublishedArtifacts(context.Background(), d.DB, "artifact-owner", "", 10, 0)
	if err != nil || len(items) != 2 {
		t.Fatalf("list=%+v err=%v", items, err)
	}
	for _, item := range items {
		if item.ID == second && item.FileCount != 1 {
			t.Fatalf("live file count=%d", item.FileCount)
		}
	}

	// Deleting the entry page drops the dead link.
	var entryID string
	_ = d.DB.QueryRow(`SELECT f.id FROM web_artifact_files m JOIN files f ON f.id=m.file_id WHERE m.artifact_id=? AND m.path='index.html'`, second).Scan(&entryID)
	rec = httptest.NewRecorder()
	deleteMyFilesHandler(d, rec, myArtifactRequest(http.MethodPost, "/api/me/files/delete", "artifact-owner", nil, `{"items":[{"id":"`+entryID+`","source":"file"}]}`))
	var remaining int
	_ = d.DB.QueryRow(`SELECT COUNT(*) FROM web_artifacts WHERE id=?`, second).Scan(&remaining)
	if rec.Code != http.StatusOK || remaining != 0 {
		t.Fatalf("dead artifact kept: status=%d remaining=%d", rec.Code, remaining)
	}

	// Revoking with delete_files removes the link and its files.
	rec = httptest.NewRecorder()
	deleteMyWebArtifactHandler(d, rec, myArtifactRequest(http.MethodDelete, "/api/web-artifacts/"+first+"?delete_files=1", "artifact-owner", map[string]string{"id": first}, ""))
	if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), `"deleted_files":2`) {
		t.Fatalf("delete with files status=%d body=%s", rec.Code, rec.Body.String())
	}
	var left int
	_ = d.DB.QueryRow(`SELECT COUNT(*) FROM files WHERE user_id='artifact-owner'`).Scan(&left)
	if left != 0 {
		t.Fatalf("files left=%d", left)
	}
	if rec := getArtifact(mx, "/api/public/web-artifacts/"+first+"/", nil); rec.Code != http.StatusNotFound {
		t.Fatalf("deleted artifact status=%d", rec.Code)
	}
}

func TestMuxRestWildcard(t *testing.T) {
	params, ok := matchPath(splitPath("/a/:id/*rest"), splitPath("/a/x/b/c.css"))
	if !ok || params["id"] != "x" || params["rest"] != "b/c.css" {
		t.Fatalf("params=%v ok=%v", params, ok)
	}
	if _, ok := matchPath(splitPath("/a/:id/*rest"), splitPath("/a/x")); ok {
		t.Fatal("a rest wildcard needs at least one segment")
	}
	if _, ok := matchPath(splitPath("/a/:id"), splitPath("/a/x/y")); ok {
		t.Fatal("plain patterns still match exactly")
	}
}

// Publishing Artifacts has its own group permission, apart from conversation
// sharing. Turning it off stops new Artifacts, hides published ones and tells
// desktop work mode not to offer the tool.
func TestWebArtifactPublishingFollowsItsOwnGroupPermission(t *testing.T) {
	d, mx := newWebArtifactFixture(t)
	mustExec(t, d.DB, `INSERT INTO user_groups(id,name,permissions) VALUES('artifact-group','Artifact group','{}')`)
	mustExec(t, d.DB, `INSERT INTO users(id,email,password_hash,role,status,group_id) VALUES('artifact-member','member@example.test','h','user','active','artifact-group')`)
	setPermissions := func(update func(*store.UserGroupPermissions)) {
		next := store.DefaultUserGroupPermissions()
		update(&next)
		raw, _ := json.Marshal(next)
		mustExec(t, d.DB, `UPDATE user_groups SET permissions=? WHERE id='artifact-group'`, string(raw))
	}
	publish := func() *httptest.ResponseRecorder {
		rec := httptest.NewRecorder()
		createWebArtifactHandler(d, rec, webArtifactRequest(t, "artifact-member", map[string]any{"paths": []string{"index.html"}}, []webArtifactUpload{{"index.html", "<h1>Hi</h1>"}}))
		return rec
	}

	setPermissions(func(p *store.UserGroupPermissions) { p.AllowSharing = false })
	rec := publish()
	if rec.Code != http.StatusCreated {
		t.Fatalf("publish with sharing off: status=%d body=%s", rec.Code, rec.Body.String())
	}
	var created map[string]any
	if err := json.Unmarshal(rec.Body.Bytes(), &created); err != nil {
		t.Fatal(err)
	}
	id, _ := created["id"].(string)
	if !workFeatures(context.Background(), d, "artifact-member")["artifacts"] {
		t.Fatal("work mode lost Artifacts when only conversation sharing was off")
	}

	setPermissions(func(p *store.UserGroupPermissions) { p.AllowArtifacts = false })
	if rec := publish(); rec.Code != http.StatusForbidden {
		t.Fatalf("publish with Artifacts off: status=%d body=%s", rec.Code, rec.Body.String())
	}
	if rec := getArtifact(mx, "/api/public/web-artifacts/"+id+"/", nil); rec.Code != http.StatusNotFound {
		t.Fatalf("published Artifact still served after revocation: status=%d", rec.Code)
	}
	if workFeatures(context.Background(), d, "artifact-member")["artifacts"] {
		t.Fatal("work mode still offers Artifacts after revocation")
	}
}
