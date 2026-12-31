package api

import (
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"aivory/server/internal/store"
)

func pricedRecordingFixture(t *testing.T, credits int) imageCapabilityFixture {
	t.Helper()
	store.InvalidateConfig()
	t.Cleanup(store.InvalidateConfig)
	fx := recordingFixture(t)
	db := fx.deps.DB
	permissions, err := json.Marshal(store.DefaultUserGroupPermissions())
	if err != nil {
		t.Fatal(err)
	}
	mustExec(t, db, `INSERT INTO user_groups(id,name,permissions) VALUES('audio-group','Audio',?)`, string(permissions))
	mustExec(t, db, `UPDATE users SET role='user',group_id='audio-group',credits_permanent=?,credits_permanent_micros=? WHERE id='u1'`, credits, credits*1000000)
	fx.user.Role, fx.user.GroupID = "user", "audio-group"
	for key, value := range map[string]any{"audio_transcribe_price_per_second": 0.01, "credits_per_usd": 100} {
		if err := store.SetSetting(db, key, value); err != nil {
			t.Fatal(err)
		}
	}
	return fx
}

func checkRecordingCredits(t *testing.T, fx imageCapabilityFixture, available, reserved float64, usageRows int) {
	t.Helper()
	b, err := store.GetCreditBalance(t.Context(), fx.deps.DB, fx.user.ID)
	if err != nil || b.Available != available || b.Reserved != reserved {
		t.Fatalf("balance available=%v reserved=%v, want %v/%v: %v", b.Available, b.Reserved, available, reserved, err)
	}
	var count int
	if err := fx.deps.DB.QueryRow(`SELECT COUNT(*) FROM usage_logs WHERE purpose='audio.transcription'`).Scan(&count); err != nil || count != usageRows {
		t.Fatalf("usage rows=%d, want %d: %v", count, usageRows, err)
	}
}

func TestRecordingBilling(t *testing.T) {
	fx := pricedRecordingFixture(t, 10)
	db, ctx := fx.deps.DB, t.Context()
	data := recordingSample(t, "wav", "2.25", "1")
	f := uploadRecording(t, fx, "wav", data)
	checkRecordingCredits(t, fx, 7, 3, 0)
	claim := func() store.RecordingJob {
		t.Helper()
		j, err := store.ClaimRecording(ctx, db, time.Now().Add(time.Second).Unix())
		if err != nil {
			t.Fatal(err)
		}
		return j
	}
	original := claim()
	if _, err := store.CancelRecording(ctx, db, f.ID); err != nil {
		t.Fatal(err)
	}
	checkRecordingCredits(t, fx, 10, 0, 0)
	retry := func() *httptest.ResponseRecorder {
		return doRequestParams(retryConversationDocumentHandler, fx.deps, "/", "", fx.user, map[string]string{"id": "c1", "docId": f.DocumentID})
	}
	setPrice := func(price float64) {
		t.Helper()
		if err := store.SetSetting(db, "audio_transcribe_price_per_second", price); err != nil {
			t.Fatal(err)
		}
	}
	setPrice(1)
	if r := retry(); r.Code != 402 || !strings.Contains(r.Body.String(), "recording_insufficient_credits") {
		t.Fatalf("unaffordable retry: %d %s", r.Code, r.Body)
	}
	checkRecordingCredits(t, fx, 10, 0, 0)
	setPrice(0.015)
	if r := retry(); r.Code != 200 {
		t.Fatal(r.Code, r.Body)
	}
	checkRecordingCredits(t, fx, 5.5, 4.5, 0)
	j := claim()
	if err := store.FinishRecording(ctx, db, original, "late", ""); !errors.Is(err, store.ErrNotFound) {
		t.Fatalf("late result accepted: %v", err)
	}
	// A price change during processing cannot change the current hold.
	setPrice(1)
	if err := store.SetSetting(db, "credits_per_usd", 500); err != nil {
		t.Fatal(err)
	}
	mustExec(t, db, `CREATE TRIGGER reject_audio_usage BEFORE INSERT ON usage_logs BEGIN SELECT RAISE(ABORT,'usage unavailable'); END`)
	if err := store.FinishRecording(ctx, db, j, "rollback", ""); err == nil {
		t.Fatal("transcript committed without usage")
	}
	checkRecordingCredits(t, fx, 5.5, 4.5, 0)
	if info, err := store.GetRecording(ctx, db, f.ID); err != nil || info.Text != "" || info.Status != "transcribing" {
		t.Fatal(info, err)
	}
	mustExec(t, db, `DROP TRIGGER reject_audio_usage`)
	if err := store.FinishRecording(ctx, db, j, "done", ""); err != nil {
		t.Fatal(err)
	}
	if err := store.FinishRecording(ctx, db, j, "again", ""); !errors.Is(err, store.ErrNotFound) {
		t.Fatalf("duplicate result accepted: %v", err)
	}
	// Only indexing failed. Even with the higher current rate, retrying must
	// reuse the transcript without another reservation or ASR operation.
	mustExec(t, db, "UPDATE documents SET status='failed' WHERE id=?", f.DocumentID)
	if r := retry(); r.Code != http.StatusOK {
		t.Fatalf("retry indexing: %d %s", r.Code, r.Body)
	}
	if info, err := store.GetRecording(ctx, db, f.ID); err != nil || info.Text != "done" || info.Status != "ready" {
		t.Fatalf("reindex: %+v %v", info, err)
	}
	checkRecordingCredits(t, fx, 5.5, 0, 1)
	var records int
	if err := db.QueryRow(`SELECT COUNT(*) FROM usage_logs l JOIN credit_ledger c ON c.source_id=l.message_id
 JOIN billing_usage b ON b.message_id=l.message_id
 WHERE c.source_type='audio' AND c.amount_micros=4500000 AND l.user_id='u1' AND l.conversation_id='c1'
 AND l.purpose='audio.transcription' AND l.credits=4.5 AND l.duration_ms=2250 AND l.currency='USD'
 AND b.cost_micros=45000 AND l.model_id='' AND l.message_id<>?`, j.Ticket).Scan(&records); err != nil || records != 1 {
		t.Fatalf("inconsistent usage and ledger: %d %v", records, err)
	}
}

func TestRecordingBillingUpgrade(t *testing.T) {
	fx := pricedRecordingFixture(t, 5)
	db, ctx := fx.deps.DB, t.Context()
	data := recordingSample(t, "wav", "1.25", "1")
	if err := store.SetSetting(db, "audio_transcribe_price_per_second", 0); err != nil {
		t.Fatal(err)
	}
	f := uploadRecording(t, fx, "wav", data)
	// Simulate a queued recording from a version with no ASR billing fields.
	mustExec(t, db, "DROP TRIGGER release_deleted_recording_credits")
	mustExec(t, db, "ALTER TABLE recording_jobs DROP COLUMN billing_source_id")
	mustExec(t, db, "ALTER TABLE recording_jobs DROP COLUMN billing_cost_micros")
	if err := store.SetSetting(db, "audio_transcribe_price_per_second", 0.01); err != nil {
		t.Fatal(err)
	}
	for range 2 {
		if err := store.Migrate(db); err != nil {
			t.Fatal(err)
		}
	}
	j, err := store.ClaimRecording(ctx, db, time.Now().Unix())
	if err != nil || j.FileID != f.ID {
		t.Fatal(j, err)
	}
	if err := store.FinishRecording(ctx, db, j, "legacy", ""); err != nil {
		t.Fatal(err)
	}
	checkRecordingCredits(t, fx, 5, 0, 1)
	uploadRecording(t, fx, "wav", data)
	checkRecordingCredits(t, fx, 3, 2, 1)
	mustExec(t, db, "DELETE FROM conversations WHERE id='c1'")
	checkRecordingCredits(t, fx, 5, 0, 1)
}

func TestRecordingBillingInsufficientAndRelease(t *testing.T) {
	fx := pricedRecordingFixture(t, 3)
	db, ctx := fx.deps.DB, t.Context()
	data := recordingSample(t, "wav", "2.25", "1")
	f := uploadRecording(t, fx, "wav", data)
	checkRecordingCredits(t, fx, 0, 3, 0)
	rec := httptest.NewRecorder()
	uploadFileHandler(fx.deps, rec, uploadRequestWithFile(t, "/api/files?conversation_id=c1&draft=1", fx.user, "second.wav", data))
	if rec.Code != http.StatusPaymentRequired || !strings.Contains(rec.Body.String(), "recording_insufficient_credits") {
		t.Fatal(rec.Code, rec.Body)
	}
	var count int
	if err := db.QueryRow("SELECT COUNT(*) FROM files").Scan(&count); err != nil || count != 1 {
		t.Fatalf("unexpected files after rejected upload: %d %v", count, err)
	}
	job, err := store.ClaimRecording(ctx, db, time.Now().Unix())
	if err != nil || job.FileID != f.ID {
		t.Fatal(job, err)
	}
	job.Deadline = 1
	processRecording(ctx, fx.deps, job)
	checkRecordingCredits(t, fx, 3, 0, 0)
	f = uploadRecording(t, fx, "wav", data)
	checkRecordingCredits(t, fx, 0, 3, 0)
	mustExec(t, db, "DELETE FROM files WHERE id=?", f.ID)
	checkRecordingCredits(t, fx, 3, 0, 0)
}

func TestRecordingBillingFreeAndAdminPolicy(t *testing.T) {
	fx := pricedRecordingFixture(t, 3)
	db, ctx := fx.deps.DB, t.Context()
	data := recordingSample(t, "wav", "0.5", "1")
	for i, tc := range []struct {
		admin, chargeAdmin bool
		price, ratio, want float64
	}{
		{false, false, 0, 100, 0},
		{false, false, 0.01, 0, 0},
		{true, false, 0.01, 100, 0},
		{true, true, 0.01, 100, 1},
	} {
		if tc.admin {
			fx.user.Role = "admin"
			mustExec(t, db, "UPDATE users SET role='admin' WHERE id='u1'")
		}
		for key, value := range map[string]any{"audio_transcribe_price_per_second": tc.price, "credits_per_usd": tc.ratio, store.AdminCreditChargingKey: tc.chargeAdmin} {
			if err := store.SetSetting(db, key, value); err != nil {
				t.Fatal(err)
			}
		}
		uploadRecording(t, fx, "wav", data)
		checkRecordingCredits(t, fx, 3-tc.want, tc.want, i)
		job, err := store.ClaimRecording(ctx, db, time.Now().Unix())
		if err != nil {
			t.Fatal(err)
		}
		if err := store.FinishRecording(ctx, db, job, "test", ""); err != nil {
			t.Fatal(err)
		}
		checkRecordingCredits(t, fx, 3-tc.want, 0, i+1)
	}
}
