package api

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"testing"
	"time"

	"aivory/server/internal/cache"
	"aivory/server/internal/store"
)

func TestListConversationsReportsGeneratingReplies(t *testing.T) {
	db := openMigrated(t, filepath.Join(t.TempDir(), "list-generating.db"))
	t.Cleanup(func() { _ = db.Close() })
	now := time.Now().Unix()
	mustExec(t, db, `INSERT INTO users(id,email,password_hash,role) VALUES('owner','owner@example.test','h','user')`)
	mustExec(t, db, `INSERT INTO conversations(id,user_id,title,updated_at) VALUES('busy','owner','Busy',?),('idle','owner','Idle',?)`, now, now-1)
	mustExec(t, db, `INSERT INTO messages(id,conversation_id,role,status,created_at) VALUES('a1','busy','assistant','streaming',?)`, now)
	mustExec(t, db, `INSERT INTO messages(id,conversation_id,role,status,created_at) VALUES('a2','idle','assistant','complete',?)`, now)

	req := httptest.NewRequest(http.MethodGet, "/api/conversations", nil)
	req = req.WithContext(context.WithValue(req.Context(), userCtxKey{}, &store.User{ID: "owner", Role: "user", Status: "active"}))
	rec := httptest.NewRecorder()
	listConversationsHandler(Deps{DB: db, Cache: cache.NewMemory()}, rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("status=%d body=%s", rec.Code, rec.Body.String())
	}
	var response struct {
		Conversations []map[string]any `json:"conversations"`
	}
	if err := json.NewDecoder(rec.Body).Decode(&response); err != nil {
		t.Fatal(err)
	}
	got := map[string]any{}
	for _, row := range response.Conversations {
		got[row["id"].(string)] = row["generating"]
	}
	if got["busy"] != true || got["idle"] != false {
		t.Fatalf("generating = %v, want busy=true idle=false", got)
	}
}
