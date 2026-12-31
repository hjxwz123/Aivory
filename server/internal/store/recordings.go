package store

import (
	"context"
	"database/sql"
	"errors"
	"strings"
	"time"
)

// Provider credentials and result URLs are never persisted in a job.
type RecordingSpec struct {
	Model, Region, Format string
	Speakers              bool
	DurationMS            int64
	// Resolved from the uploader's billing policy once per new attempt.
	CostUSD, Credits float64
}
type RecordingJob struct {
	RecordingSpec
	FileID, DocumentID, UserID, Ticket, TaskID string
	Deadline                                   int64
	Failures                                   int
}

type RecordingInfo struct {
	ConversationID string `json:"conversation_id"`
	DocumentID     string `json:"document_id"`
	Status         string `json:"status"`
	ErrorCode      string `json:"error_code,omitempty"`
	DurationMS     int64  `json:"duration_ms"`
	Text           string `json:"text,omitempty"`
	CanManage      bool   `json:"can_manage"`
}

func IsRecordingDocument(id string) bool { return strings.HasPrefix(id, "rec_") }

const RecordingSubmitting = "submitting"

const (
	recordingLifetime      = 24 * time.Hour
	AudioBillingSourceType = "audio"
	AudioUsagePurpose      = "audio.transcription"
)

// Keep the job and its hold in the same transaction. The identifier in the
// ledger is independent of the short-lived ticket used to download the audio.
func reserveRecordingTx(ctx context.Context, tx *sql.Tx, fileID string, s RecordingSpec) error {
	if s.Credits == 0 {
		return nil
	}
	cost, err := billingCostToMicros(s.CostUSD)
	if err != nil {
		return err
	}
	var userID string
	if err := tx.QueryRowContext(ctx, "SELECT user_id FROM files WHERE id=?", fileID).Scan(&userID); err != nil {
		return err
	}
	sourceID := genID("asr")
	if _, err := reserveCreditsTx(ctx, tx, userID, s.Credits, AudioBillingSourceType, sourceID, recordingLifetime); err != nil {
		return err
	}
	_, err = tx.ExecContext(ctx, `UPDATE recording_jobs SET billing_source_id=?,billing_cost_micros=? WHERE file_id=?`, sourceID, cost, fileID)
	return err
}

func createRecording(ctx context.Context, tx *sql.Tx, f *File, s RecordingSpec) error {
	if f.ConversationID == "" || f.Kind != "audio" || s.DurationMS <= 0 {
		return errors.New("invalid recording")
	}
	f.DocumentID = genID("rec")
	_, err := tx.ExecContext(ctx, `INSERT INTO documents(id,conversation_id,filename,mime_type,size_bytes,status,storage_path,uploaded_by_user_id,ingest_updated_at,created_at)
 VALUES(?,?,?,'text/plain',0,'transcribing',?,?,?,?)`, f.DocumentID, f.ConversationID, f.Filename+".txt", f.StoragePath, f.UserID, f.CreatedAt, f.CreatedAt)
	if err != nil {
		return err
	}
	_, err = tx.ExecContext(ctx, `INSERT INTO recording_jobs(file_id,document_id,duration_ms,model,region,speakers,source_format,ticket,deadline)
 VALUES(?,?,?,?,?,?,?,?,?)`, f.ID, f.DocumentID, s.DurationMS, s.Model, s.Region, boolInt(s.Speakers), s.Format, genToken(), time.Now().Add(recordingLifetime).Unix())
	if err != nil {
		return err
	}
	return reserveRecordingTx(ctx, tx, f.ID, s)
}

// Reading a recording follows normal file visibility. Only a current
// collaborator who uploaded it may change the recognition job.
func CanManageRecording(ctx context.Context, db *sql.DB, userID, fileID string) bool {
	args := append([]any{fileID, userID}, conversationMemberMutationArgs(userID)...)
	var allowed int
	err := db.QueryRowContext(ctx, `SELECT 1 FROM files f JOIN conversations c ON c.id=f.conversation_id
   WHERE f.id=? AND f.user_id=? AND f.kind='audio' AND `+conversationMemberMutationPredicate("c"), args...).Scan(&allowed)
	return err == nil
}

// RecordingText is used only after checking document visibility or by ingestion.
func RecordingText(ctx context.Context, db *sql.DB, docID string) (string, error) {
	var text string
	err := db.QueryRowContext(ctx, `SELECT transcript FROM recording_jobs WHERE document_id=? AND transcript<>''`, docID).Scan(&text)
	return text, err
}

// Callers first authorize the source file. Keep provider and task IDs private.
func GetRecording(ctx context.Context, db *sql.DB, fileID string) (RecordingInfo, error) {
	var info RecordingInfo
	err := db.QueryRowContext(ctx, `SELECT d.conversation_id,j.document_id,d.status,d.error,j.duration_ms,j.transcript FROM recording_jobs j JOIN documents d ON d.id=j.document_id WHERE j.file_id=?`, fileID).Scan(&info.ConversationID, &info.DocumentID, &info.Status, &info.ErrorCode, &info.DurationMS, &info.Text)
	return info, err
}

// Claim one short HTTP operation, not the entire recognition job. Expired leases
// automatically re-enter the queue on restart. No lock is held over network I/O.
func ClaimRecording(ctx context.Context, db *sql.DB, now int64) (RecordingJob, error) {
	var job RecordingJob
	var speakers int
	err := db.QueryRowContext(ctx, `SELECT j.file_id,j.document_id,f.user_id,j.model,j.region,j.speakers,j.duration_ms,j.source_format,j.ticket,j.task_id,j.deadline,j.failures
 FROM recording_jobs j JOIN files f ON f.id=j.file_id
 WHERE j.ticket<>'' AND j.next_poll<=? ORDER BY j.next_poll,j.file_id LIMIT 1`, now).Scan(
		&job.FileID, &job.DocumentID, &job.UserID, &job.Model, &job.Region, &speakers, &job.DurationMS, &job.Format, &job.Ticket, &job.TaskID, &job.Deadline, &job.Failures)
	if err != nil {
		return job, err
	}
	job.Speakers = speakers == 1
	res, err := db.ExecContext(ctx, `UPDATE recording_jobs SET next_poll=? WHERE file_id=? AND ticket=? AND next_poll<=?`, now+150, job.FileID, job.Ticket, now)
	if err != nil {
		return job, err
	}
	if n, _ := res.RowsAffected(); n != 1 {
		return job, sql.ErrNoRows
	}
	return job, nil
}

func ScheduleRecording(ctx context.Context, db *sql.DB, job RecordingJob, delay time.Duration) error {
	res, err := db.ExecContext(ctx, `UPDATE recording_jobs SET task_id=?,next_poll=?,failures=? WHERE file_id=? AND ticket=? AND ticket<>''`, job.TaskID, time.Now().Add(delay).Unix(), job.Failures, job.FileID, job.Ticket)
	if err == nil {
		if n, _ := res.RowsAffected(); n != 1 {
			return ErrNotFound
		}
	}
	return err
}

// The ticket is also the attempt generation. A late response cannot update a
// cancelled, retried or deleted recording. Commit text, quota, the debit and
// usage together. Retrying document ingestion never enters this transaction.
func FinishRecording(ctx context.Context, db *sql.DB, job RecordingJob, text, reason string) error {
	tx, err := db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	var sourceID string
	var costMicros, durationMS int64
	err = tx.QueryRowContext(ctx, `UPDATE recording_jobs SET transcript=?,ticket='',task_id='',next_poll=0
 WHERE file_id=? AND document_id=? AND ticket=? AND ticket<>''
 RETURNING billing_source_id,billing_cost_micros,duration_ms`, text, job.FileID, job.DocumentID, job.Ticket).Scan(&sourceID, &costMicros, &durationMS)
	if errors.Is(err, sql.ErrNoRows) {
		return ErrNotFound
	}
	if err != nil {
		return err
	}
	status := "failed"
	if text != "" {
		var principal string
		usage := UsageLog{MessageID: job.DocumentID, Purpose: AudioUsagePurpose, Status: "ok", DurationMS: durationMS}
		if err := tx.QueryRowContext(ctx, `SELECT f.user_id,c.id,COALESCE(c.workspace_id,''),CASE WHEN f.draft=1 THEN f.user_id ELSE COALESCE(w.owner_id,f.user_id) END
     FROM files f JOIN conversations c ON c.id=f.conversation_id LEFT JOIN workspaces w ON w.id=c.workspace_id WHERE f.id=?`, job.FileID).Scan(&usage.UserID, &usage.ConversationID, &usage.WorkspaceID, &principal); err != nil {
			return err
		}
		if err := enforceStorageQuotaTx(ctx, tx, principal, int64(len(text))); err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx, `UPDATE files SET size_bytes=size_bytes+? WHERE id=?`, len(text), job.FileID); err != nil {
			return err
		}
		if sourceID != "" {
			hold, err := creditReservationBySource(ctx, tx, AudioBillingSourceType, sourceID, true)
			if err != nil {
				return err
			}
			if hold.UserID != usage.UserID || hold.Status != CreditReservationReserved {
				return ErrCreditReservationConflict
			}
			debit, err := settleCreditReservationTx(ctx, tx, hold, hold.amountMicros)
			if err != nil {
				return err
			}
			usage.MessageID, usage.Credits = sourceID, debit.Total
			usage.Cost, usage.Currency = float64(costMicros)/1e6, "USD"
		}
		if err := LogUsage(ctx, tx, usage); err != nil {
			return err
		}
		status = "pending"
	} else if sourceID != "" {
		if err := ReleaseCreditReservation(ctx, tx, AudioBillingSourceType, sourceID); err != nil {
			return err
		}
	}
	res, err := tx.ExecContext(ctx, `UPDATE documents SET status=?,error=?,size_bytes=?,ingest_updated_at=? WHERE id=? AND status='transcribing'`, status, reason, len(text), time.Now().Unix(), job.DocumentID)
	if err != nil {
		return err
	}
	if n, _ := res.RowsAffected(); n != 1 {
		return ErrNotFound
	}
	return tx.Commit()
}

func CancelRecording(ctx context.Context, db *sql.DB, fileID string) (string, error) {
	var job RecordingJob
	job.FileID = fileID
	if err := db.QueryRowContext(ctx, `SELECT document_id,ticket FROM recording_jobs WHERE file_id=? AND ticket<>''`, fileID).Scan(&job.DocumentID, &job.Ticket); err != nil {
		return "", err
	}
	return job.Ticket, FinishRecording(ctx, db, job, "", "recording_cancelled")
}

// If only indexing failed, let the normal document retry reuse existing text.
func RestartRecording(ctx context.Context, db *sql.DB, fileID string, s RecordingSpec) error {
	tx, err := db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	res, err := tx.ExecContext(ctx, `UPDATE recording_jobs SET ticket=?,task_id='',model=?,region=?,speakers=?,next_poll=0,deadline=?,failures=0,billing_source_id='',billing_cost_micros=0
   WHERE file_id=? AND ticket='' AND transcript=''`, genToken(), s.Model, s.Region, boolInt(s.Speakers), time.Now().Add(recordingLifetime).Unix(), fileID)
	if err != nil {
		return err
	}
	if n, _ := res.RowsAffected(); n != 1 {
		return ErrNotFound
	}
	if err := reserveRecordingTx(ctx, tx, fileID, s); err != nil {
		return err
	}
	res, err = tx.ExecContext(ctx, `UPDATE documents SET status='transcribing',error='',ingest_updated_at=? WHERE id=(SELECT document_id FROM recording_jobs WHERE file_id=?) AND status='failed'`, time.Now().Unix(), fileID)
	if err != nil {
		return err
	}
	if n, _ := res.RowsAffected(); n != 1 {
		return ErrNotFound
	}
	return tx.Commit()
}
