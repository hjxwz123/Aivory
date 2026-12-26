package api

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"testing"

	"aivory/server/internal/llm"
	"aivory/server/internal/store"
)

// A picture added while editing a past question must be visible from that
// question's branch, which is where "Save & resend" checks attachments, even
// though the conversation shows a later reply as its active leaf.
func TestUploadForAnEditedQuestionJoinsThatQuestionsBranch(t *testing.T) {
	fx := seedImageCapabilityFixture(t)
	db := fx.deps.DB
	ctx := context.Background()
	if _, err := store.CreateConversation(ctx, db, store.Conversation{ID: "c2", UserID: "u1", Title: "Other"}); err != nil {
		t.Fatalf("create other conversation: %v", err)
	}
	mustExec(t, db, `INSERT INTO messages(id,conversation_id,parent_id,role) VALUES
		('q1','c1',NULL,'user'),
		('a1','c1','q1','assistant'),
		('q_other','c2',NULL,'user')`)
	mustExec(t, db, `UPDATE conversations SET active_leaf_id='a1' WHERE id='c1'`)
	png := append([]byte("\x89PNG\r\n\x1a\n"), make([]byte, 32)...)

	upload := func(target string) *httptest.ResponseRecorder {
		t.Helper()
		rec := httptest.NewRecorder()
		uploadFileHandler(fx.deps, rec, uploadRequestWithFile(t, target, fx.user, "photo.png", png))
		return rec
	}
	uploadedID := func(rec *httptest.ResponseRecorder) string {
		t.Helper()
		if rec.Code != http.StatusCreated {
			t.Fatalf("upload status=%d body=%s, want 201", rec.Code, rec.Body.String())
		}
		var file store.File
		if err := json.Unmarshal(rec.Body.Bytes(), &file); err != nil {
			t.Fatalf("decode upload: %v", err)
		}
		return file.ID
	}
	anchor := func(id string) string {
		t.Helper()
		var branch string
		if err := db.QueryRow(`SELECT COALESCE(branch_message_id,'') FROM files WHERE id=?`, id).Scan(&branch); err != nil {
			t.Fatalf("read anchor: %v", err)
		}
		return branch
	}

	composer := uploadedID(upload("/api/files?conversation_id=c1&draft=1"))
	if got := anchor(composer); got != "a1" {
		t.Fatalf("composer draft anchor=%q, want the active leaf a1", got)
	}
	// The edit sends from q1's branch, where the composer's draft is out of sight.
	if _, err := normalizeConversationBranchAttachments(ctx, db, "c1", "u1", "q1", []llm.Attachment{{ID: composer}}); !errors.Is(err, errAttachmentUnavailable) {
		t.Fatalf("active-leaf draft from the edited branch err=%v, want errAttachmentUnavailable", err)
	}

	edit := uploadedID(upload("/api/files?conversation_id=c1&draft=1&branch_message_id=q1"))
	if got := anchor(edit); got != "q1" {
		t.Fatalf("edit draft anchor=%q, want the edited question q1", got)
	}
	normalized, err := normalizeConversationBranchAttachments(ctx, db, "c1", "u1", "q1", []llm.Attachment{{ID: edit}})
	if err != nil || len(normalized) != 1 || normalized[0].ID != edit || normalized[0].Kind != "image" {
		t.Fatalf("edit draft from the edited branch = %#v, %v", normalized, err)
	}

	for _, tc := range []struct {
		target string
		want   int
	}{
		{"/api/files?conversation_id=c1&draft=1&branch_message_id=missing", http.StatusNotFound},
		{"/api/files?conversation_id=c1&draft=1&branch_message_id=q_other", http.StatusNotFound},
		{"/api/files?branch_message_id=q1", http.StatusBadRequest},
	} {
		if rec := upload(tc.target); rec.Code != tc.want {
			t.Fatalf("%s status=%d body=%s, want %d", tc.target, rec.Code, rec.Body.String(), tc.want)
		}
	}
}
