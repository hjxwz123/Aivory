package api

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"time"

	"aivory/server/internal/store"
	"github.com/google/uuid"
)

// Only short, leased operations run in memory. Uploaded media, task IDs and
// the next poll time survive both client disconnects and server restarts.
func RunRecordingWorker(ctx context.Context, d Deps) {
	ticker := time.NewTicker(time.Second)
	defer ticker.Stop()
	slots := make(chan struct{}, 4)
	var nextCleanup time.Time
	for {
		select {
		case <-ctx.Done():
			return
		case now := <-ticker.C:
			if now.After(nextCleanup) {
				_, _ = d.DB.ExecContext(ctx, `DELETE FROM chat_upload_attempts WHERE created_at<?`, now.Add(-24*time.Hour).Unix())
				nextCleanup = now.Add(time.Hour)
			}
			for len(slots) < cap(slots) {
				j, err := store.ClaimRecording(ctx, d.DB, now.Unix())
				if err != nil {
					break
				}
				slots <- struct{}{}
				go func(job store.RecordingJob) {
					defer func() { <-slots }()
					processRecording(ctx, d, job)
				}(j)
			}
		}
	}
}

func processRecording(ctx context.Context, d Deps, j store.RecordingJob) {
	fail := func(code string) {
		if ctx.Err() == nil {
			_ = store.FinishRecording(ctx, d.DB, j, "", code)
			discardPreparedRecording(j.Ticket)
		}
	}
	if time.Now().Unix() >= j.Deadline {
		fail("recording_timeout")
		return
	}
	if !recordingAllowed(ctx, d, j.UserID, j.FileID) {
		fail("recording_permission")
		return
	}
	origin := strings.TrimRight(settingString(d, "recording_public_url", ""), "/")
	key := recordingKey(d, j.Model)
	if _, ok := recordingModels[j.Model]; !ok || key == "" || !validRecordingOrigin(origin) {
		fail("recording_unavailable")
		return
	}
	source := origin + "/api/public/recordings/" + j.FileID + "/" + recordingSourceName(j.Format) + "?ticket=" + j.Ticket
	if j.TaskID == store.RecordingSubmitting {
		// The server stopped between submitting and persisting a task ID. Avoid
		// charging a second submission for an indeterminate outcome.
		fail("recording_failed")
		return
	}
	if j.Format == "convert" {
		if j.TaskID == "" {
			if err := store.ScheduleRecording(ctx, d.DB, j, 7*time.Minute); err != nil {
				return
			}
			if err := prepareRecordingSource(ctx, d, j); err != nil {
				fail("recording_failed")
				return
			}
		}
		j.Format = "mp3"
	}
	if j.TaskID == "" {
		// The user can cancel or lose permission during a long conversion.
		if !recordingAllowed(ctx, d, j.UserID, j.FileID) {
			fail("recording_permission")
			return
		}
		intent := j
		intent.TaskID = store.RecordingSubmitting
		if err := store.ScheduleRecording(ctx, d.DB, intent, 150*time.Second); err != nil {
			discardPreparedRecording(j.Ticket)
			return
		}
	}
	request := requestDoubaoRecording
	if j.Model == qwen30 || j.Model == qwen31 {
		request = requestQwenRecording
	}
	op, cancel := context.WithTimeout(ctx, 125*time.Second)
	defer cancel()
	result, err := request(op, j, key, source)
	if ctx.Err() != nil {
		return
	}
	if err != nil {
		// A submit with an ambiguous response may already have been charged.
		// Retry only queries with a known task ID.
		if j.TaskID != "" && !errors.Is(err, errRecordingFailed) && j.Failures < 6 {
			j.Failures++
			_ = store.ScheduleRecording(ctx, d.DB, j, time.Second<<j.Failures)
			return
		}
		fail("recording_failed")
		return
	}
	if result.pending {
		j.TaskID = result.taskID
		j.Failures = 0
		_ = store.ScheduleRecording(ctx, d.DB, j, 5*time.Second)
		return
	}
	if result.text == "" {
		fail("recording_empty")
		return
	}
	discardPreparedRecording(j.Ticket)
	err = store.FinishRecording(ctx, d.DB, j, result.text, "")
	if errors.Is(err, store.ErrStorageQuotaExceeded) {
		fail("recording_quota")
		return
	}
	if errors.Is(err, store.ErrInsufficientCredits) {
		fail("recording_insufficient_credits")
		return
	}
	if err != nil && !errors.Is(err, store.ErrNotFound) && d.Logger != nil {
		d.Logger.Printf("recording completion failed (file=%s): %v", j.FileID, err)
	}
	if err == nil && d.RAG != nil {
		d.RAG.IngestNow(j.DocumentID)
	}
}

func writeRecordingInsufficientCredits(w http.ResponseWriter) {
	writeJSON(w, http.StatusPaymentRequired, map[string]string{
		"error": "recording_insufficient_credits", "code": "insufficient_credits",
	})
}

func getRecordingHandler(d Deps, w http.ResponseWriter, r *http.Request) {
	uid := authUser(r).ID
	f, err := store.GetFile(r.Context(), d.DB, pathParam(r, "id"), uid)
	if err != nil || f.Kind != "audio" {
		writeError(w, 404, errNotFound)
		return
	}
	info, err := store.GetRecording(r.Context(), d.DB, f.ID)
	if err != nil {
		writeError(w, 404, errNotFound)
		return
	}
	info.CanManage = store.CanManageRecording(r.Context(), d.DB, uid, f.ID)
	info.ErrorCode = documentErrorCode(info.ErrorCode)
	w.Header().Set("Cache-Control", "private, no-store")
	writeJSON(w, 200, info)
}

func cancelRecordingHandler(d Deps, w http.ResponseWriter, r *http.Request) {
	uid := authUser(r).ID
	f, err := store.GetFile(r.Context(), d.DB, pathParam(r, "id"), uid)
	if err != nil || !store.CanManageRecording(r.Context(), d.DB, uid, f.ID) {
		writeError(w, 404, errNotFound)
		return
	}
	ticket, err := store.CancelRecording(r.Context(), d.DB, f.ID)
	if err != nil {
		writeError(w, 409, errInvalidInput)
		return
	}
	discardPreparedRecording(ticket)
	writeJSON(w, 200, map[string]bool{"ok": true})
}

// Return true only if the text is already available for ordinary reindexing.
func retryRecording(d Deps, w http.ResponseWriter, r *http.Request, doc *store.Document) bool {
	uid := authUser(r).ID
	var id string
	err := d.DB.QueryRowContext(r.Context(), `SELECT file_id FROM recording_jobs WHERE document_id=?`, doc.ID).Scan(&id)
	if err != nil {
		writeError(w, 404, errNotFound)
		return false
	}
	f, err := store.GetFile(r.Context(), d.DB, id, uid)
	if err != nil || f.ConversationID != doc.ConversationID || !store.CanManageRecording(r.Context(), d.DB, uid, id) {
		writeError(w, 404, errNotFound)
		return false
	}
	info, err := store.GetRecording(r.Context(), d.DB, id)
	if err != nil {
		writeError(w, 404, errNotFound)
		return false
	}
	if info.Text != "" {
		return true
	}
	spec, minutes, limit, enabled := recordingConfig(d, uploadLimitBytes(d, "audio"))
	if !enabled {
		writeError(w, 409, errors.New("recording_unavailable"))
		return false
	}
	if !recordingAllowed(r.Context(), d, uid, id) {
		writeError(w, 403, errors.New("recording_permission"))
		return false
	}
	if f.SizeBytes > limit {
		writeError(w, 413, uploadTooLargeError("audio", limit))
		return false
	}
	if info.DurationMS > int64(minutes)*60000 {
		writeError(w, 400, fmt.Errorf("recording_too_long:%d", minutes))
		return false
	}
	if !rateLimitUser(d, uid, "upload", uploadRateLimitMax, uploadRateLimitWindow) {
		writeError(w, 429, errUploadRateLimited)
		return false
	}
	spec.DurationMS = info.DurationMS
	priceRecording(d, authUser(r), &spec)
	if err := store.RestartRecording(r.Context(), d.DB, id, spec); err != nil {
		if errors.Is(err, store.ErrInsufficientCredits) {
			writeRecordingInsufficientCredits(w)
			return false
		}
		writeError(w, 409, errInvalidInput)
		return false
	}
	writeJSON(w, 200, map[string]bool{"ok": true})
	return false
}

func validUploadID(id string) bool {
	parsed, err := uuid.Parse(id)
	return err == nil && parsed != uuid.Nil && parsed.String() == id
}

func cancelChatUploadHandler(d Deps, w http.ResponseWriter, r *http.Request) {
	id, conv, uid := pathParam(r, "uploadId"), pathParam(r, "id"), authUser(r).ID
	if !validUploadID(id) {
		writeError(w, 400, errInvalidInput)
		return
	}
	if !rateLimitUser(d, uid, "cancel_upload", uploadRateLimitMax*3, uploadRateLimitWindow) {
		writeError(w, 429, errUploadRateLimited)
		return
	}
	if _, err := store.GetConversation(r.Context(), d.DB, conv, uid); err != nil {
		writeError(w, 404, errNotFound)
		return
	}
	ctx, cancel := context.WithTimeout(context.WithoutCancel(r.Context()), time.Minute)
	defer cancel()
	path, docs, err := store.CancelChatUpload(ctx, d.DB, uid, conv, id)
	if err != nil {
		writeError(w, 500, err)
		return
	}
	for _, doc := range docs {
		cleanupRAGDocument(ctx, d, doc, "cancel upload")
	}
	if path != "" {
		cleanupStoragePaths(ctx, d, []string{path}, "cancel upload")
	}
	w.WriteHeader(http.StatusNoContent)
}
