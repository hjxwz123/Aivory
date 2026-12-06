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

func TestAnswerLayoutSettingAcceptsOnlyKnownLayouts(t *testing.T) {
	db := openMigrated(t, filepath.Join(t.TempDir(), "answer-layout.db"))
	defer db.Close()
	mustExec(t, db, `INSERT INTO users(id,email,password_hash) VALUES('layout','layout@example.test','h')`)
	for _, tc := range []struct {
		value, want string
		status      int
	}{
		{`"simple"`, "simple", http.StatusOK},
		{`"fancy"`, "simple", http.StatusBadRequest},
		{`true`, "simple", http.StatusBadRequest},
		{`"smart"`, "smart", http.StatusOK},
	} {
		user, err := store.FindUserByID(t.Context(), db, "layout")
		if err != nil {
			t.Fatal(err)
		}
		req := httptest.NewRequest(http.MethodPatch, "/api/me/settings", strings.NewReader(`{"answer_layout":`+tc.value+`}`))
		req = req.WithContext(context.WithValue(req.Context(), userCtxKey{}, user))
		rec := httptest.NewRecorder()
		updateMeSettingsHandler(Deps{DB: db}, rec, req)
		if rec.Code != tc.status {
			t.Fatalf("layout %s: status %d, want %d", tc.value, rec.Code, tc.status)
		}
		user, _ = store.FindUserByID(t.Context(), db, "layout")
		var saved map[string]any
		_ = json.Unmarshal(user.Settings, &saved)
		if tc.status == http.StatusOK && saved["answer_layout"] != tc.want {
			t.Fatalf("layout %s: saved %v", tc.value, saved)
		}
	}
}
