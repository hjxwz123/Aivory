package api

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"aivory/server/internal/llm"
	"aivory/server/internal/queue"
	"aivory/server/internal/rag"
	"aivory/server/internal/store"
	"github.com/google/uuid"
)

type recordingTransport func(*http.Request) (*http.Response, error)

func (f recordingTransport) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }
func recordingResponse(data string) (*http.Response, error) {
	return &http.Response{Header: http.Header{"X-Api-Status-Code": []string{"20000000"}}, StatusCode: 200, Body: io.NopCloser(strings.NewReader(data))}, nil
}

type synchronousRecordingQueue struct{ t *testing.T }

func (q synchronousRecordingQueue) Enqueue(_ string, job queue.Job) {
	if err := job(context.Background()); err != nil {
		q.t.Fatal(err)
	}
}
func (q synchronousRecordingQueue) Close() {}

func recordingFixture(t *testing.T) imageCapabilityFixture {
	t.Helper()
	fx := seedImageCapabilityFixture(t)
	d := &fx.deps
	d.RAG = rag.New(d.DB, synchronousRecordingQueue{t}, nil, d.Config.UploadDir)
	for k, v := range map[string]any{"recording_enabled": true, "recording_public_url": "https://chat.example.org", "recording_volc_api_key": "test-volc", "recording_qwen_api_key": "test-qwen", "recording_seed_minutes": 1} {
		if err := store.SetSetting(d.DB, k, v); err != nil {
			t.Fatal(err)
		}
	}
	return fx
}

func recordingSample(t *testing.T, ext, seconds, channels string) []byte {
	t.Helper()
	if _, err := exec.LookPath("ffmpeg"); err != nil {
		t.Skip("ffmpeg is required")
	}
	name := filepath.Join(t.TempDir(), "sample."+ext)
	if data, err := exec.Command("ffmpeg", "-v", "error", "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=16000:duration="+seconds, "-ac", channels, name).CombinedOutput(); err != nil {
		t.Fatalf("fixture: %v %s", err, data)
	}
	data, err := os.ReadFile(name)
	if err != nil {
		t.Fatal(err)
	}
	return data
}
func uploadRecording(t *testing.T, fx imageCapabilityFixture, ext string, data []byte) store.File {
	t.Helper()
	rec := httptest.NewRecorder()
	uploadFileHandler(fx.deps, rec, uploadRequestWithFile(t, "/api/files?conversation_id=c1&draft=1&recording_model="+qwen30+"&upload_id="+uuid.NewString(), fx.user, "会议."+ext, data))
	var f store.File
	if rec.Code != 201 || json.Unmarshal(rec.Body.Bytes(), &f) != nil || !store.IsRecordingDocument(f.DocumentID) || f.Kind != "audio" || strings.Contains(rec.Body.String(), seedASR) {
		t.Fatalf("recording upload %d: %s", rec.Code, rec.Body)
	}
	return f
}

func TestRecordingLifecycle(t *testing.T) {
	ctx := context.Background()
	fx := recordingFixture(t)
	d := fx.deps
	source := recordingSample(t, "m4a", "1", "2")
	f := uploadRecording(t, fx, "m4a", source)
	db := d.DB
	claim := func() store.RecordingJob {
		t.Helper()
		j, err := store.ClaimRecording(ctx, db, time.Now().Add(10*time.Second).Unix())
		if err != nil {
			t.Fatal(err)
		}
		return j
	}
	j := claim()
	if j.Format != "convert" || j.Model != seedASR || j.DurationMS < 900 || j.DurationMS > 1200 || !j.Speakers {
		t.Fatalf("unexpected recording: %+v", j.RecordingSpec)
	}
	if _, err := store.ClaimRecording(ctx, db, time.Now().Unix()); !errors.Is(err, sql.ErrNoRows) {
		t.Fatal("lease must prevent duplicate processing")
	}
	original := func(ticket string) *httptest.ResponseRecorder {
		rec := httptest.NewRecorder()
		r := httptest.NewRequest("GET", "/?ticket="+ticket, nil)
		r.Header.Set("Range", "bytes=0-7")
		recordingSourceHandler(d, rec, r.WithContext(context.WithValue(ctx, pathCtxKey{}, map[string]string{"id": f.ID, "name": "audio.mp3"})))
		return rec
	}
	if r := original(j.Ticket); r.Code != 206 || r.Body.Len() != 8 {
		t.Fatalf("source status %d, len=%d", r.Code, r.Body.Len())
	}
	atts, err := normalizeConversationBranchAttachments(ctx, db, "c1", "u1", "", []llm.Attachment{{ID: f.ID}})
	if err != nil || len(atts) != 1 || atts[0].DocumentID != f.DocumentID {
		t.Fatalf("normalized=%+v %v", atts, err)
	}
	if err := ensureAttachedDocumentsReadyForUserBranch(ctx, db, "c1", "u1", "", atts); err == nil {
		t.Error("unfinished recording allowed through preflight")
	}
	params := map[string]string{"id": f.ID}
	if r := doRequestParams(cancelRecordingHandler, d, "/", "", fx.user, params); r.Code != 200 {
		t.Fatalf("cancel: %d %s", r.Code, r.Body)
	}
	if r := original(j.Ticket); r.Code != 404 {
		t.Fatalf("cancelled source still readable: %d", r.Code)
	}
	if r := doRequestParams(getRecordingHandler, d, "/", "", fx.user, params); r.Code != 200 || !strings.Contains(r.Body.String(), "recording_cancelled") || strings.Contains(r.Body.String(), seedASR) {
		t.Fatal(r.Code, r.Body)
	}
	if r := doRequestParams(retryConversationDocumentHandler, d, "/", "", fx.user, map[string]string{"id": "c1", "docId": f.DocumentID}); r.Code != 200 {
		t.Fatal(r.Code, r.Body)
	}
	if err := store.FinishRecording(ctx, db, j, "obsolete", ""); !errors.Is(err, store.ErrNotFound) {
		t.Fatal("late response after retry was accepted", err)
	}
	j = claim()
	old := recordingHTTP
	t.Cleanup(func() { recordingHTTP = old })
	submitted := ""
	recordingHTTP = &http.Client{Transport: recordingTransport(func(req *http.Request) (*http.Response, error) {
		b, _ := io.ReadAll(req.Body)
		if req.Header.Get("X-Api-Key") != "test-volc" || req.Header.Get("X-Api-Resource-Id") != seedASR {
			t.Fatal("provider credentials or resource mismatch")
		}
		if strings.HasSuffix(req.URL.Path, "/submit") {
			if submitted != "" || !strings.Contains(string(b), `"enable_speaker_info":true`) || !strings.Contains(string(b), "/audio.mp3?ticket="+j.Ticket) {
				t.Fatal("bad or duplicate submission")
			}
			submitted = req.Header.Get("X-Api-Request-Id")
			return recordingResponse("{}")
		}
		if submitted == "" || req.Header.Get("X-Api-Request-Id") != submitted {
			t.Fatal("wrong task ID")
		}
		return recordingResponse(`{"result":{"utterances":[{"start_time":1999,"text":"回答","additions":{"speaker":"a"}},{"start_time":0,"text":"提问","additions":{"speaker":"b"}}]}}`)
	})}
	processRecording(ctx, d, j)
	// A fresh claim only uses persisted state. A different worker can resume it.
	next := claim()
	if next.TaskID == "" || next.TaskID != submitted {
		t.Fatal("task id was not persisted")
	}
	processRecording(ctx, d, next)
	want := "[00:00:00] 说话人 1：提问\n[00:00:01] 说话人 2：回答"
	info, err := store.GetRecording(ctx, db, f.ID)
	if err != nil || info.Text != want || info.Status != "ready" {
		t.Fatalf("info %+v %v", info, err)
	}
	if err := ensureAttachedDocumentsReadyForUserBranch(ctx, db, "c1", "u1", "", atts); err != nil {
		t.Fatal(err)
	}
	var count int
	if err := db.QueryRow(`SELECT COUNT(*) FROM chunks WHERE document_id=? AND content LIKE '%提问%'`, f.DocumentID).Scan(&count); err != nil || count == 0 {
		t.Fatal("transcript not indexed", err)
	}
	if r := doRequestParams(documentContentHandler, d, "/", "", fx.user, map[string]string{"id": f.DocumentID}); r.Code != 200 || r.Body.String() != want {
		t.Error("unexpected transcript download", r.Code)
	}
	if r := doRequestParams(downloadFileHandler, d, "/", "", fx.user, params); r.Code != 200 || r.Body.String() != string(source) {
		t.Error("original recording changed")
	}
	rows, err := store.ListAdminFiles(ctx, db, store.AdminFileFilter{BillingUserID: "u1", AccessUserID: "u1"}, 10, 0)
	if err != nil || len(rows) != 1 || rows[0].RecordingStatus != "ready" {
		t.Fatalf("inventory %+v %v", rows, err)
	}
	if usage, err := store.UserStorageUsage(ctx, db, "u1"); err != nil || usage != int64(len(source)+len(want)) {
		t.Fatalf("usage=%d want=%d err=%v", usage, len(source)+len(want), err)
	}
	item := `{"items":[{"source":"file","id":"` + f.ID + `"}]}`
	if r := doRequestParams(deleteMyFilesHandler, d, "/", item, fx.user, nil); r.Code != 200 {
		t.Fatal(r.Code, r.Body)
	}
	if _, err := store.GetRecording(ctx, db, f.ID); !errors.Is(err, sql.ErrNoRows) {
		t.Fatal("job not removed", err)
	}
	if _, err := store.GetDocument(ctx, db, f.DocumentID); err == nil {
		t.Fatal("document not removed")
	}
	if usage, err := store.UserStorageUsage(ctx, db, "u1"); err != nil || usage != 0 {
		t.Fatal(usage, err)
	}
}

func TestRecordingLimits(t *testing.T) {
	fx := recordingFixture(t)
	for _, tc := range []struct {
		ext    string
		data   []byte
		reason string
	}{
		{"wav", recordingSample(t, "wav", "61", "1"), "recording_too_long:1"},
		{"mp3", []byte("text posing as audio"), "recording_invalid"},
	} {
		rec := httptest.NewRecorder()
		uploadFileHandler(fx.deps, rec, uploadRequestWithFile(t, "/api/files?conversation_id=c1&draft=1", fx.user, "bad."+tc.ext, tc.data))
		if rec.Code != 400 || !strings.Contains(rec.Body.String(), tc.reason) {
			t.Errorf("%d %s", rec.Code, rec.Body)
		}
	}
	for _, ext := range []string{"mp3", "wav"} {
		f := uploadRecording(t, fx, ext, recordingSample(t, ext, "1", "1"))
		var format string
		if err := fx.deps.DB.QueryRow(`SELECT source_format FROM recording_jobs WHERE file_id=?`, f.ID).Scan(&format); err != nil || format != ext {
			t.Errorf("source format=%s err=%v", format, err)
		}
	}
	if err := validateRecordingSettings(fx.deps, map[string]json.RawMessage{"recording_seed_minutes": json.RawMessage("301")}); err == nil {
		t.Fatal("server must reject limits above provider maximum")
	}
}

func TestRecordingQwen(t *testing.T) {
	old, oldResults := recordingHTTP, recordingResults
	defer func() { recordingHTTP, recordingResults = old, oldResults }()
	for _, model := range []string{qwen30, qwen31} {
		j := store.RecordingJob{RecordingSpec: store.RecordingSpec{Model: model, Region: "ap-southeast-1", Speakers: true}}
		recordingHTTP = &http.Client{Transport: recordingTransport(func(req *http.Request) (*http.Response, error) {
			if req.URL.Host != "ap-southeast-1.maas.qianwenaiapi.com" || req.Header.Get("Authorization") != "Bearer example" {
				t.Fatal("region or key")
			}
			if req.Method == "POST" {
				data, _ := io.ReadAll(req.Body)
				if strings.Contains(string(data), "diarization_enabled") != (model == qwen31) || req.Header.Get("X-DashScope-Async") != "enable" {
					t.Fatal("wrong options")
				}
				return recordingResponse(`{"output":{"task_id":"task1","task_status":"PENDING"}}`)
			}
			if req.URL.Path != "/api/v1/tasks/task1" {
				t.Fatal(req.URL.Path)
			}
			return recordingResponse(`{"output":{"task_status":"SUCCEEDED","results":[{"subtask_status":"SUCCEEDED","transcription_url":"https://example.org/text"}]}}`)
		})}
		recordingResults = &http.Client{Transport: recordingTransport(func(req *http.Request) (*http.Response, error) {
			if req.Header.Get("Authorization") != "" || req.URL.Host != "example.org" {
				t.Fatal("unexpected result request")
			}
			return recordingResponse(`{"transcripts":[{"sentences":[{"speaker_id":0,"begin_time":5000,"text":"确认"}]}]}`)
		})}
		out, err := requestQwenRecording(context.Background(), j, "example", "https://test.invalid/audio.mp3")
		if err != nil || !out.pending || out.taskID != "task1" {
			t.Fatal(out, err)
		}
		j.TaskID = out.taskID
		out, err = requestQwenRecording(context.Background(), j, "example", "")
		if err != nil || out.text != "[00:00:05] 说话人 1：确认" {
			t.Fatal(out, err)
		}
	}
}

func TestChatUploadCancellation(t *testing.T) {
	fx := recordingFixture(t)
	d := fx.deps
	for _, early := range []bool{true, false} {
		id := uuid.NewString()
		cancel := func() {
			t.Helper()
			r := doRequestParams(cancelChatUploadHandler, d, "/", "", fx.user, map[string]string{"id": "c1", "uploadId": id})
			if r.Code != 204 {
				t.Fatal(r.Code, r.Body)
			}
		}
		if early {
			cancel()
		}
		rec := httptest.NewRecorder()
		uploadFileHandler(d, rec, uploadRequestWithFile(t, "/api/files?conversation_id=c1&draft=1&rag=1&upload_id="+id, fx.user, "test.txt", []byte("example")))
		if early && rec.Code != 409 || !early && rec.Code != 201 {
			t.Fatalf("upload: %d %s", rec.Code, rec.Body)
		}
		cancel()
		var n int
		if err := d.DB.QueryRow(`SELECT (SELECT COUNT(*) FROM files)+(SELECT COUNT(*) FROM documents)`).Scan(&n); err != nil || n != 0 {
			t.Fatal(n, err)
		}
		_ = filepath.WalkDir(fx.uploadDir, func(path string, entry os.DirEntry, err error) error {
			if err == nil && !entry.IsDir() && strings.HasSuffix(path, ".txt") {
				t.Errorf("upload left on disk: %s", path)
			}
			return nil
		})
	}
}

func TestRecordingPolicyAndVisibility(t *testing.T) {
	fx := recordingFixture(t)
	d := fx.deps
	ctx := context.Background()
	if err := store.SetSetting(d.DB, "recording_model", qwen30); err != nil {
		t.Fatal(err)
	}
	spec, minutes, cap, ok := recordingConfig(d, uploadLimitBytes(d, "audio"))
	if !ok || minutes != 720 || cap != d.Config.MaxUploadBytes || spec.Speakers {
		t.Fatal("model limits or unsupported speaker option")
	}
	policy := doRequestParams(meUploadPolicyHandler, d, "/", "", fx.user, nil)
	if policy.Code != 200 || strings.Contains(policy.Body.String(), "qwen") || !strings.Contains(policy.Body.String(), `"mp3"`) {
		t.Fatal(policy.Body)
	}
	if err := store.SetSetting(d.DB, "upload_allowed_extensions", "mp3 txt"); err != nil {
		t.Fatal(err)
	}
	if uploadPolicyForScope(d, true).AllowedExt["wav"] || loadUploadPolicy(d).AllowedExt["mp3"] {
		t.Fatal("allowlist scope")
	}
	if err := store.SetSetting(d.DB, "recording_enabled", false); err != nil {
		t.Fatal(err)
	}
	res := httptest.NewRecorder()
	uploadFileHandler(d, res, uploadRequestWithFile(t, "/api/files?conversation_id=c1", fx.user, "clip.mp3", []byte("a")))
	if res.Code != 400 || !strings.Contains(res.Body.String(), "recording_unavailable") {
		t.Fatal(res.Body)
	}
	f, err := store.CreateChatFile(ctx, d.DB, store.File{Kind: "audio", Filename: "private.mp3", UserID: "u1", ConversationID: "c1", Draft: true, StoragePath: filepath.Join(fx.uploadDir, "private.mp3")}, uuid.NewString(), &store.RecordingSpec{Model: qwen31, DurationMS: 90000})
	if err != nil {
		t.Fatal(err)
	}
	other := &store.User{ID: "other", Role: "user", Status: "active"}
	for _, h := range []handler{getRecordingHandler, cancelRecordingHandler} {
		if r := doRequestParams(h, d, "/", "", other, map[string]string{"id": f.ID}); r.Code != 404 {
			t.Fatalf("private draft status: %d", r.Code)
		}
	}
	if err := store.DeleteConversationFile(ctx, d.DB, f.ID, "c1", "u1"); err != nil {
		t.Fatal(err)
	}
	if _, err := store.GetDocument(ctx, d.DB, f.DocumentID); err == nil {
		t.Fatal("standalone orphan transcript")
	}
}

func TestChatUploadCancellationCannotRemoveSentDraft(t *testing.T) {
	fx := recordingFixture(t)
	ctx := context.Background()
	id := uuid.NewString()
	d := fx.deps
	f, err := store.CreateChatFile(ctx, d.DB, store.File{Kind: "image", Filename: "sent.png", UserID: "u1", ConversationID: "c1", Draft: true, StoragePath: filepath.Join(fx.uploadDir, "sent.png")}, id, nil)
	if err != nil {
		t.Fatal(err)
	}
	mustExec(t, d.DB, `UPDATE files SET draft=0 WHERE id=?`, f.ID)
	path, _, err := store.CancelChatUpload(ctx, d.DB, "u1", "c1", id)
	if err != nil || path != "" {
		t.Fatal(path, err)
	}
	if _, err := store.GetFile(ctx, d.DB, f.ID, "u1"); err != nil {
		t.Fatal(err)
	}
}
