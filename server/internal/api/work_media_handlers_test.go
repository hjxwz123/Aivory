package api

import (
	"bytes"
	"context"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"

	"aivory/server/internal/store"
)

func TestWorkGenerateImageValidatesAndReportsUnavailable(t *testing.T) {
	db := openMigrated(t, filepath.Join(t.TempDir(), "work-images.db"))
	defer db.Close()
	mustExec(t, db, `INSERT INTO users(id,email,password_hash,role,status) VALUES('work-image','work-image@example.test','h','admin','active')`)
	request := func(body string) *httptest.ResponseRecorder {
		req := httptest.NewRequest(http.MethodPost, "/api/work/images", bytes.NewReader([]byte(body)))
		req = req.WithContext(context.WithValue(req.Context(), userCtxKey{}, &store.User{ID: "work-image", Role: "admin", Status: "active"}))
		rec := httptest.NewRecorder()
		workGenerateImageHandler(Deps{DB: db}, rec, req)
		return rec
	}
	if rec := request(`{"prompt":"  "}`); rec.Code != http.StatusBadRequest {
		t.Fatalf("empty prompt status=%d", rec.Code)
	}
	if rec := request(`{"prompt":"a fox"}`); rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), `"ok":false`) {
		t.Fatalf("unavailable status=%d body=%s", rec.Code, rec.Body.String())
	}
	features := workFeatures(context.Background(), Deps{DB: db}, "work-image")
	if features["image_generation"] || !features["artifacts"] {
		t.Fatalf("features=%v", features)
	}
}
