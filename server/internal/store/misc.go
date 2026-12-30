package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"time"

	"aivory/server/internal/envcfg"
	"aivory/server/internal/fileguard"
)

var (
	mConfidence                     = envcfg.F64("AIVORY_STORE_M_CONFIDENCE", 0.8)
	listMemoriesActive              = envcfg.Int("AIVORY_STORE_LIST_MEMORIES_ACTIVE", 20)
	adminUsageRecordsLimit          = envcfg.Int("AIVORY_STORE_ADMIN_USAGE_RECORDS_LIMIT", 500)
	adminUsageRecordsLimit2         = envcfg.Int("AIVORY_STORE_ADMIN_USAGE_RECORDS_LIMIT_2", 50)
	usageTrendWindow                = envcfg.Int("AIVORY_STORE_USAGE_TREND_WINDOW", 7)
	usageTrendHourlyBucketThreshold = envcfg.Int("AIVORY_STORE_USAGE_TREND_HOURLY_BUCKET_THRESHOLD", 2)
	usageTotalsWindow               = envcfg.Int("AIVORY_STORE_USAGE_TOTALS_WINDOW", 7)
	usageBreakdownTopN              = envcfg.Int("AIVORY_STORE_USAGE_BREAKDOWN_TOP_N", 8)
	usageBreakdownWindow            = envcfg.Int("AIVORY_STORE_USAGE_BREAKDOWN_WINDOW", 7)
	usageSeriesWindow               = envcfg.Int("AIVORY_STORE_USAGE_SERIES_WINDOW", 7)
)

// CreateFile inserts a file metadata row.
func CreateFile(ctx context.Context, db *sql.DB, f File) (*File, error) {
	return CreateChatFile(ctx, db, f, "", nil)
}

// CreateChatFile commits the source, optional upload receipt and recording job together.
func CreateChatFile(ctx context.Context, db *sql.DB, f File, uploadID string, recording *RecordingSpec) (*File, error) {
	if f.ID == "" {
		f.ID = genID("f")
	}
	if f.SizeBytes < 0 {
		return nil, errors.New("file size cannot be negative")
	}
	now := time.Now().Unix()
	workspaceID := ""
	if f.ConversationID != "" {
		if err := db.QueryRowContext(ctx,
			`SELECT COALESCE(workspace_id,'') FROM conversations WHERE id=?`, f.ConversationID,
		).Scan(&workspaceID); err != nil {
			if errors.Is(err, sql.ErrNoRows) {
				return nil, ErrNotFound
			}
			return nil, err
		}
	}

	var tx *sql.Tx
	var err error
	if workspaceID != "" {
		tx, err = beginWorkspaceMutationTx(ctx, db, workspaceID)
	} else {
		tx, err = db.BeginTx(ctx, nil)
	}
	if err != nil {
		return nil, err
	}
	defer tx.Rollback() //nolint:errcheck

	additionalBytes := f.SizeBytes
	if f.Kind == "image" {
		additionalBytes = 0
	}
	billingUserID := f.UserID
	if workspaceID != "" {
		var ownerID string
		if err := tx.QueryRowContext(ctx,
			`SELECT owner_id FROM workspaces WHERE id=?`, workspaceID,
		).Scan(&ownerID); err != nil {
			if errors.Is(err, sql.ErrNoRows) {
				return nil, ErrNotFound
			}
			return nil, err
		}
		if f.Draft {
			if err := enforceStorageQuotaTx(ctx, tx, f.UserID, additionalBytes); err != nil {
				return nil, err
			}
			// Draft bytes are uploader-billed today, but commit transfers billing
			// to the canonical owner. This advisory preflight avoids accepting a
			// draft that can never be committed; CreateMessageForUser rechecks the
			// aggregate atomically at the actual transfer point.
			if ownerID != f.UserID {
				if err := checkStorageQuotaForQueryer(ctx, tx, ownerID, additionalBytes); err != nil {
					return nil, err
				}
			}
			additionalBytes = 0 // uploader quota was already enforced above
		} else {
			billingUserID = ownerID
		}
	}
	if err := enforceStorageQuotaTx(ctx, tx, billingUserID, additionalBytes); err != nil {
		return nil, err
	}

	var result sql.Result
	if f.ConversationID == "" {
		result, err = tx.ExecContext(ctx,
			`INSERT INTO files(id, user_id, conversation_id, filename, rel_path, mime_type, size_bytes, storage_path, kind, draft, branch_message_id, created_at) VALUES(?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, '', ?)`,
			f.ID, f.UserID, f.Filename, f.RelPath, f.MimeType, f.SizeBytes, f.StoragePath, f.Kind, boolInt(f.Draft), now)
	} else {
		args := []any{
			f.ID, f.UserID, f.ConversationID, f.Filename, f.RelPath, f.MimeType,
			f.SizeBytes, f.StoragePath, f.Kind, boolInt(f.Draft), strings.TrimSpace(f.BranchMessageID), now,
			f.ConversationID,
		}
		args = append(args, conversationMemberMutationArgs(f.UserID)...)
		// Uploads are mutations: workspace guests are read-only, so the member
		// mutation predicate (access + non-guest) replaces the plain read one.
		q := `INSERT INTO files(id, user_id, conversation_id, filename, rel_path, mime_type, size_bytes, storage_path, kind, draft, branch_message_id, created_at)
			 SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
			   FROM conversations c
			  WHERE c.id=? AND ` + conversationMemberMutationPredicate("c")
		if workspaceID != "" {
			q += ` AND EXISTS (
				SELECT 1 FROM workspaces create_workspace
				 WHERE create_workspace.id=c.workspace_id
				   AND ` + workspaceAcceptsResourceCreationPredicate("create_workspace") + `
			)`
			args = append(args, f.UserID)
		}
		result, err = tx.ExecContext(ctx, q, args...)
	}
	if err != nil {
		return nil, err
	}
	if affected, rowsErr := result.RowsAffected(); rowsErr != nil {
		return nil, rowsErr
	} else if affected != 1 {
		return nil, ErrNotFound
	}
	var created File
	var conversationID sql.NullString
	var draft int
	if err := tx.QueryRowContext(ctx,
		`SELECT id, user_id, conversation_id, filename, rel_path, mime_type, size_bytes, storage_path, kind, draft, branch_message_id, created_at
		   FROM files WHERE id=?`, f.ID,
	).Scan(&created.ID, &created.UserID, &conversationID, &created.Filename, &created.RelPath, &created.MimeType,
		&created.SizeBytes, &created.StoragePath, &created.Kind, &draft, &created.BranchMessageID, &created.CreatedAt); err != nil {
		return nil, err
	}
	created.ConversationID = conversationID.String
	created.Draft = draft != 0
	if uploadID != "" {
		res, err := tx.ExecContext(ctx, `INSERT INTO chat_upload_attempts(user_id,upload_id,conversation_id,file_id,draft,created_at) VALUES(?,?,?,?,?,?) ON CONFLICT(user_id,upload_id) DO NOTHING`, f.UserID, uploadID, f.ConversationID, f.ID, draft, now)
		if err != nil {
			return nil, err
		}
		if n, _ := res.RowsAffected(); n != 1 {
			return nil, ErrUploadCancelled
		}
	}
	if recording != nil {
		if err := createRecording(ctx, tx, &created, *recording); err != nil {
			return nil, err
		}
	}
	if err := commitStorageRecord(ctx, db, tx, "files", f.ID, f.StoragePath); err != nil {
		return nil, err
	}
	return &created, nil
}

// ListFilesByConversationBranch returns only files inherited by the path from
// the conversation root to leafID. New files use branch_message_id; legacy
// attachment rows are reconstructed from persisted message attachments. A
// legacy file never referenced by any message remains conversation-global so
// an upgrade does not make old drawer uploads disappear.
func ListFilesByConversationBranch(ctx context.Context, db *sql.DB, convID, userID, leafID string) ([]File, error) {
	files, err := ListFilesByConversation(ctx, db, convID, userID)
	if err != nil || len(files) == 0 {
		return files, err
	}
	pathMessageIDs, pathAttachmentIDs, allAttachmentIDs, err := conversationBranchIDs(ctx, db, convID, leafID)
	if err != nil {
		return nil, err
	}
	out := make([]File, 0, len(files))
	for _, file := range files {
		anchor := strings.TrimSpace(file.BranchMessageID)
		if pathAttachmentIDs[file.ID] || (anchor != "" && pathMessageIDs[anchor]) || (anchor == "" && !allAttachmentIDs[file.ID]) {
			out = append(out, file)
		}
	}
	return out, nil
}

func conversationBranchIDs(ctx context.Context, db *sql.DB, convID, leafID string) (map[string]bool, map[string]bool, map[string]bool, error) {
	all, err := ListAllMessages(ctx, db, convID)
	if err != nil {
		return nil, nil, nil, err
	}
	if leafID == "" {
		if err := db.QueryRowContext(ctx, `SELECT COALESCE(active_leaf_id, '') FROM conversations WHERE id=?`, convID).Scan(&leafID); err != nil {
			return nil, nil, nil, err
		}
	}
	byID := make(map[string]Message, len(all))
	allAttachmentIDs := map[string]bool{}
	for _, message := range all {
		byID[message.ID] = message
		for _, fileID := range attachmentFileIDs(message.Attachments) {
			allAttachmentIDs[fileID] = true
		}
	}
	if _, ok := byID[leafID]; !ok && len(all) > 0 {
		leafID = all[len(all)-1].ID
	}
	pathMessageIDs := map[string]bool{}
	pathAttachmentIDs := map[string]bool{}
	for current := leafID; current != "" && !pathMessageIDs[current]; {
		message, ok := byID[current]
		if !ok {
			break
		}
		pathMessageIDs[current] = true
		for _, fileID := range attachmentFileIDs(message.Attachments) {
			pathAttachmentIDs[fileID] = true
		}
		current = message.ParentID
	}
	return pathMessageIDs, pathAttachmentIDs, allAttachmentIDs, nil
}

// ConversationDocumentIDsForBranch resolves ready conversation-document twins
// for the files visible from leafID. Documents with no historical files twin
// are legacy conversation resources and remain globally visible.
func ConversationDocumentIDsForBranch(ctx context.Context, db *sql.DB, convID, userID, leafID string) ([]string, error) {
	if _, err := GetConversation(ctx, db, convID, userID); err != nil {
		return nil, err
	}
	files, err := ListFilesByConversationBranch(ctx, db, convID, userID, leafID)
	if err != nil {
		return nil, err
	}
	visiblePaths := make(map[string]bool, len(files))
	for _, file := range files {
		if path := strings.TrimSpace(file.StoragePath); path != "" {
			visiblePaths[path] = true
		}
	}
	rows, err := db.QueryContext(ctx,
		`SELECT d.id, d.storage_path,
		        EXISTS(SELECT 1 FROM files f WHERE f.conversation_id=d.conversation_id AND f.storage_path=d.storage_path)
		   FROM documents d
		  WHERE d.conversation_id=? AND d.status='ready'
		  ORDER BY d.created_at ASC`, convID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []string{}
	for rows.Next() {
		var id, storagePath string
		var hasFileTwin bool
		if err := rows.Scan(&id, &storagePath, &hasFileTwin); err != nil {
			return nil, err
		}
		if visiblePaths[storagePath] || !hasFileTwin {
			out = append(out, id)
		}
	}
	return out, rows.Err()
}

// FileRelPathsByID returns the folder-relative path recorded for each files row
// (`rel_path`), keyed by file id. Rows uploaded as single files have no path and
// are omitted.
//
// This exists so the user-facing file inventory can group a picked folder into
// one row without changing the shared admin inventory query: that query unions
// the files and documents tables, and only files rows can carry a rel_path.
func FileRelPathsByID(ctx context.Context, db *sql.DB, ids []string) (map[string]string, error) {
	out := map[string]string{}
	if len(ids) == 0 {
		return out, nil
	}
	// Bounded IN list: the inventory page caps a request at 200 rows, and the
	// placeholder count is derived from the caller's ids rather than user input.
	args := make([]any, 0, len(ids))
	for _, id := range ids {
		if id == "" {
			continue
		}
		args = append(args, id)
	}
	if len(args) == 0 {
		return out, nil
	}
	q := `SELECT id, rel_path FROM files WHERE rel_path <> '' AND id IN (` +
		strings.TrimSuffix(strings.Repeat("?,", len(args)), ",") + `)`
	rows, err := db.QueryContext(ctx, q, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var id, relPath string
		if err := rows.Scan(&id, &relPath); err != nil {
			return nil, err
		}
		if relPath != "" {
			out[id] = relPath
		}
	}
	return out, rows.Err()
}

// ListFilesByConversation returns a conversation's uploaded files (oldest
// first) — used to stage data files into the sandbox /workspace/uploads (§4.5).
func ListFilesByConversation(ctx context.Context, db *sql.DB, convID, userID string) ([]File, error) {
	args := []any{convID}
	args = append(args, workspaceResourceAccessArgs(userID)...)
	args = append(args, userID)
	rows, err := db.QueryContext(ctx,
		`SELECT id, user_id, conversation_id, filename, rel_path, mime_type, size_bytes, storage_path, kind, draft, branch_message_id, created_at
		 FROM files f
		 WHERE f.conversation_id=?
		   AND EXISTS (
		     SELECT 1 FROM conversations c
		      WHERE c.id=f.conversation_id
		        AND `+conversationResourceAccessPredicate("c")+`
		   )
		   AND (f.user_id=? OR f.draft=0)
		 ORDER BY f.created_at ASC`, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []File{}
	for rows.Next() {
		var f File
		var conv sql.NullString
		var draft int
		if err := rows.Scan(&f.ID, &f.UserID, &conv, &f.Filename, &f.RelPath, &f.MimeType, &f.SizeBytes, &f.StoragePath, &f.Kind, &draft, &f.BranchMessageID, &f.CreatedAt); err != nil {
			return nil, err
		}
		f.ConversationID = conv.String
		f.Draft = draft != 0
		out = append(out, f)
	}
	return out, rows.Err()
}

// ConversationFilesByIDs returns complete server-owned metadata for the given
// attachment ids, restricted to one conversation the caller can access. The
// map intentionally omits unknown, cross-conversation and inaccessible ids so
// the API can reject them without disclosing which boundary failed. A matching
// conversation document is joined by storage_path to restore the authoritative
// document id rather than trusting the client's attachment payload.
func ConversationFilesByIDs(ctx context.Context, db *sql.DB, convID, userID string, fileIDs []string) (map[string]File, error) {
	fileIDs = cleanIDs(fileIDs)
	out := make(map[string]File, len(fileIDs))
	if convID == "" || userID == "" || len(fileIDs) == 0 {
		return out, nil
	}
	args := make([]any, 0, len(fileIDs)+5)
	args = append(args, convID)
	for _, id := range fileIDs {
		args = append(args, id)
	}
	args = append(args, workspaceResourceAccessArgs(userID)...)
	args = append(args, userID)
	rows, err := db.QueryContext(ctx, `
		SELECT f.id, f.user_id, f.conversation_id, f.filename, f.rel_path, f.mime_type,
		       f.size_bytes, f.storage_path, f.kind, f.draft, f.created_at,
		       COALESCE((
		         SELECT d.id FROM documents d
		          WHERE d.conversation_id=f.conversation_id AND d.storage_path=f.storage_path
		          ORDER BY d.created_at DESC LIMIT 1
		       ), '')
		  FROM files f
		 WHERE f.conversation_id=?
		   AND f.id IN (`+idPlaceholders(len(fileIDs))+`)
			AND EXISTS (
				  SELECT 1 FROM conversations c
				   WHERE c.id=f.conversation_id
				     AND `+conversationResourceAccessPredicate("c")+`
			   )
		   -- A workspace member may collaborate on committed files, but a
		   -- composer draft remains private to its uploader until that user
		   -- sends the message carrying it.
		   AND (f.user_id=? OR f.draft=0)`, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var f File
		var conv sql.NullString
		var draft int
		if err := rows.Scan(
			&f.ID, &f.UserID, &conv, &f.Filename, &f.RelPath, &f.MimeType,
			&f.SizeBytes, &f.StoragePath, &f.Kind, &draft, &f.CreatedAt,
			&f.DocumentID,
		); err != nil {
			return nil, err
		}
		f.ConversationID = conv.String
		f.Draft = draft != 0
		out[f.ID] = f
	}
	return out, rows.Err()
}

// HistoricalConversationAttachmentIDs returns requested file IDs which have
// already appeared in this conversation's persisted message attachments. It is
// deliberately only a stale-reference detector: callers must still resolve all
// live attachments through ConversationFilesByIDs. This lets a browser with an
// old transcript survive deletion of one of its historical files without
// treating unknown or cross-conversation IDs as valid input.
func HistoricalConversationAttachmentIDs(ctx context.Context, db *sql.DB, convID string, fileIDs []string) (map[string]bool, error) {
	fileIDs = cleanIDs(fileIDs)
	out := make(map[string]bool, len(fileIDs))
	if convID == "" || len(fileIDs) == 0 {
		return out, nil
	}
	wanted := make(map[string]bool, len(fileIDs))
	for _, id := range fileIDs {
		wanted[id] = true
	}
	rows, err := db.QueryContext(ctx,
		`SELECT attachments FROM messages WHERE conversation_id=? AND attachments <> '[]'`, convID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var raw string
		if err := rows.Scan(&raw); err != nil {
			return nil, err
		}
		var atts []struct {
			ID string `json:"id"`
		}
		if json.Unmarshal([]byte(raw), &atts) != nil {
			// A malformed legacy row cannot grant a stale-reference exception.
			continue
		}
		for _, att := range atts {
			if id := strings.TrimSpace(att.ID); wanted[id] {
				out[id] = true
			}
		}
	}
	return out, rows.Err()
}

// HistoricalConversationBranchAttachmentIDs is the branch-scoped form used
// when accepting stale references after deletion. A deleted file from a sibling
// branch is not a valid exception for the current message path.
func HistoricalConversationBranchAttachmentIDs(ctx context.Context, db *sql.DB, convID, leafID string, fileIDs []string) (map[string]bool, error) {
	wanted := cleanIDs(fileIDs)
	out := make(map[string]bool, len(wanted))
	if len(wanted) == 0 {
		return out, nil
	}
	_, pathAttachmentIDs, _, err := conversationBranchIDs(ctx, db, convID, leafID)
	if err != nil {
		return nil, err
	}
	for _, fileID := range wanted {
		if pathAttachmentIDs[fileID] {
			out[fileID] = true
		}
	}
	return out, nil
}

// markConversationAttachmentDeleted records that a message's former file
// attachment no longer exists. The marker is intentionally retained in the
// transcript: the UI can show a clear unavailable state, and stale clients can
// distinguish this from a forged attachment ID. It must run inside the same
// transaction that removes the files row.
func markConversationAttachmentDeleted(ctx context.Context, tx *sql.Tx, convID, fileID string) error {
	rows, err := tx.QueryContext(ctx,
		`SELECT id, attachments FROM messages WHERE conversation_id=? AND attachments <> '[]'`, convID)
	if err != nil {
		return err
	}
	type messageAttachments struct {
		id          string
		attachments []map[string]json.RawMessage
	}
	updates := []messageAttachments{}
	for rows.Next() {
		var messageID, raw string
		if err := rows.Scan(&messageID, &raw); err != nil {
			rows.Close()
			return err
		}
		var atts []map[string]json.RawMessage
		if json.Unmarshal([]byte(raw), &atts) != nil {
			// Preserve malformed historical metadata rather than making a file
			// deletion unrecoverably fail. It cannot be used as a stale exception.
			continue
		}
		changed := false
		for _, att := range atts {
			var id string
			if json.Unmarshal(att["id"], &id) != nil || strings.TrimSpace(id) != fileID {
				continue
			}
			if string(att["deleted"]) == "true" {
				continue
			}
			att["deleted"] = json.RawMessage("true")
			changed = true
		}
		if changed {
			updates = append(updates, messageAttachments{id: messageID, attachments: atts})
		}
	}
	if err := rows.Err(); err != nil {
		rows.Close()
		return err
	}
	if err := rows.Close(); err != nil {
		return err
	}
	for _, update := range updates {
		raw, err := json.Marshal(update.attachments)
		if err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx, `UPDATE messages SET attachments=? WHERE id=?`, string(raw), update.id); err != nil {
			return err
		}
	}
	return nil
}

// ListDraftFilesForConversation returns composer uploads that have not yet been
// committed to a user message. The conversation ownership check belongs to the
// caller; this is also used by the message preflight after that check has run.
func ListDraftFilesForConversation(ctx context.Context, db *sql.DB, convID string) ([]File, error) {
	return listDraftFilesForConversation(ctx, db, convID, "")
}

// ListDraftFilesForConversationForUser returns only the caller's composer
// drafts. Drafts are uploader-private even inside a shared workspace; callers
// that need an administrative/all-drafts view should use the legacy
// ListDraftFilesForConversation function explicitly.
func ListDraftFilesForConversationForUser(ctx context.Context, db *sql.DB, convID, userID string) ([]File, error) {
	return listDraftFilesForConversation(ctx, db, convID, userID)
}

func listDraftFilesForConversation(ctx context.Context, db *sql.DB, convID, userID string) ([]File, error) {
	q := `SELECT id, user_id, conversation_id, filename, mime_type, size_bytes, storage_path, kind, draft, created_at
		 FROM files WHERE conversation_id=? AND draft=1`
	args := []any{convID}
	if strings.TrimSpace(userID) != "" {
		q += ` AND user_id=? AND EXISTS (
			SELECT 1 FROM conversations c
			 WHERE c.id=files.conversation_id AND ` + conversationResourceAccessPredicate("c") + `
		)`
		args = append(args, userID)
		args = append(args, workspaceResourceAccessArgs(userID)...)
	}
	q += ` ORDER BY created_at ASC`
	rows, err := db.QueryContext(ctx,
		q, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []File{}
	for rows.Next() {
		var f File
		var conv sql.NullString
		var draft int
		if err := rows.Scan(&f.ID, &f.UserID, &conv, &f.Filename, &f.MimeType, &f.SizeBytes, &f.StoragePath, &f.Kind, &draft, &f.CreatedAt); err != nil {
			return nil, err
		}
		f.ConversationID = conv.String
		f.Draft = draft != 0
		out = append(out, f)
	}
	return out, rows.Err()
}

// DeleteConversationFile removes a file row from a conversation (ownership
// checked). The caller is responsible for cleaning storage after the DB commit.
func DeleteConversationFile(ctx context.Context, db *sql.DB, fileID, convID, userID string) error {
	return DeleteConversationFileAndDocuments(ctx, db, fileID, convID, userID, nil)
}

// DeleteConversationFileAndDocuments atomically removes the file row and the
// conversation-scoped document rows backed by the same stored object. A project
// auto-add may create a knowledge-base document that shares the storage path;
// that shared-library copy is intentionally retained. Vector/storage cleanup
// happens after commit in the API layer.
func DeleteConversationFileAndDocuments(ctx context.Context, db *sql.DB, fileID, convID, userID string, docIDs []string) error {
	var workspaceID string
	if err := db.QueryRowContext(ctx,
		`SELECT COALESCE(c.workspace_id,'')
		   FROM files f JOIN conversations c ON c.id=f.conversation_id
		  WHERE f.id=? AND f.conversation_id=?`, fileID, convID,
	).Scan(&workspaceID); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return ErrNotFound
		}
		return err
	}
	var tx *sql.Tx
	if workspaceID != "" {
		var err error
		tx, err = beginWorkspaceMutationTx(ctx, db, workspaceID)
		if err != nil {
			return err
		}
	} else {
		var err error
		tx, err = db.BeginTx(ctx, nil)
		if err != nil {
			return err
		}
	}
	defer tx.Rollback() //nolint:errcheck

	var storagePath string
	pathArgs := []any{fileID, convID, userID, userID}
	pathArgs = append(pathArgs, conversationMemberMutationArgs(userID)...)
	if err := tx.QueryRowContext(ctx,
		`SELECT f.storage_path FROM files f
		  WHERE f.id=? AND f.conversation_id=?
		    AND (
		      f.user_id=? OR (
		        f.draft=0 AND EXISTS (
		          SELECT 1 FROM conversations file_owner_conversation
		          JOIN workspaces file_owner_workspace
		            ON file_owner_workspace.id=file_owner_conversation.workspace_id
		         WHERE file_owner_conversation.id=f.conversation_id
		           AND file_owner_workspace.owner_id=?
		        )
		      )
		    )
		    AND EXISTS (
		      SELECT 1 FROM conversations c
		       WHERE c.id=f.conversation_id AND `+conversationMemberMutationPredicate("c")+`
		    )`, pathArgs...,
	).Scan(&storagePath); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return ErrNotFound
		}
		return err
	}
	// Resolve the bound document inside the transaction, even if the caller
	// has no list of document IDs. Deleting the file cascades to the job.
	if _, err := tx.ExecContext(ctx, `DELETE FROM documents WHERE conversation_id=? AND id IN
  (SELECT document_id FROM recording_jobs WHERE file_id=?)`, convID, fileID); err != nil {
		return err
	}
	args := []any{fileID, convID, userID, userID}
	args = append(args, conversationMemberMutationArgs(userID)...)
	res, err := tx.ExecContext(ctx,
		`DELETE FROM files
		  WHERE id=? AND conversation_id=?
		    AND (
		      user_id=? OR (
		        draft=0 AND EXISTS (
		          SELECT 1 FROM conversations file_owner_conversation
		          JOIN workspaces file_owner_workspace
		            ON file_owner_workspace.id=file_owner_conversation.workspace_id
		         WHERE file_owner_conversation.id=files.conversation_id
		           AND file_owner_workspace.owner_id=?
		        )
		      )
		    )
		    AND EXISTS (
		      SELECT 1 FROM conversations c
		       WHERE c.id=files.conversation_id AND `+conversationMemberMutationPredicate("c")+`
		    )`, args...)
	if err != nil {
		return err
	}
	if n, rowsErr := res.RowsAffected(); rowsErr != nil {
		return rowsErr
	} else if n == 0 {
		return ErrNotFound
	}
	if err := markConversationAttachmentDeleted(ctx, tx, convID, fileID); err != nil {
		return err
	}
	docIDs = cleanIDs(docIDs)
	if len(docIDs) > 0 {
		docArgs := anySlice(docIDs)
		docArgs = append(docArgs, storagePath)
		docArgs = append(docArgs, convID)
		docArgs = append(docArgs, documentContainerAccessArgs(userID)...)
		if _, err := tx.ExecContext(ctx,
			`DELETE FROM documents
			  WHERE id IN (`+idPlaceholders(len(docIDs))+`) AND storage_path=?
			    AND conversation_id=?
			    AND `+documentContainerAccessPredicate("documents"), docArgs...); err != nil {
			return err
		}
	}
	return tx.Commit()
}

// DocumentsByStoragePath returns every document row that points at path. A file
// upload can create several document views over the same bytes (conversation RAG
// plus an auto-added project KB); callers must preserve the KB view when only the
// conversation attachment is being removed.
func DocumentsByStoragePath(ctx context.Context, db *sql.DB, path string) ([]Document, error) {
	return documentsByStoragePath(ctx, db, path, "")
}

// DocumentsByStoragePathForUser hides document twins whose KB/conversation is
// outside the caller's current scope. Admin cleanup uses DocumentsByStoragePath.
func DocumentsByStoragePathForUser(ctx context.Context, db *sql.DB, path, userID string) ([]Document, error) {
	return documentsByStoragePath(ctx, db, path, userID)
}

func documentsByStoragePath(ctx context.Context, db *sql.DB, path, userID string) ([]Document, error) {
	q := `SELECT d.id, COALESCE(d.kb_id,''), COALESCE(d.conversation_id,''), d.filename, d.mime_type, d.size_bytes, d.status, d.error, d.chunk_count, d.storage_path, d.created_at
		 FROM documents d WHERE d.storage_path=?`
	args := []any{path}
	if userID != "" {
		q += ` AND ` + documentUserAccessPredicate("d")
		args = append(args, documentUserAccessArgs(userID)...)
	}
	rows, err := db.QueryContext(ctx,
		q, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Document{}
	for rows.Next() {
		var d Document
		if err := rows.Scan(&d.ID, &d.KBID, &d.ConversationID, &d.Filename, &d.MimeType, &d.SizeBytes, &d.Status, &d.Error, &d.ChunkCount, &d.StoragePath, &d.CreatedAt); err != nil {
			return nil, err
		}
		out = append(out, d)
	}
	return out, rows.Err()
}

// DeleteStandaloneFileForUser removes a personal, non-conversation upload. It
// is intentionally separate from the admin inventory delete primitive.
func DeleteStandaloneFileForUser(ctx context.Context, db *sql.DB, id, userID string) error {
	res, err := db.ExecContext(ctx,
		`DELETE FROM files WHERE id=? AND user_id=? AND conversation_id IS NULL`, id, userID)
	if err != nil {
		return err
	}
	if n, _ := res.RowsAffected(); n != 1 {
		return ErrNotFound
	}
	return nil
}

// StoragePathsForConversations returns every persisted object path referenced by
// conversations before they are deleted: uploaded files, RAG source documents,
// and generated artifacts. The returned paths are de-duplicated.
func StoragePathsForConversations(ctx context.Context, db *sql.DB, convIDs []string) ([]string, error) {
	return storagePathsForConversationIDs(ctx, db, convIDs)
}

// StoragePathReferenced reports whether any live DB row still references path.
// Physical deletion uses this after row deletion so a shared path is not removed
// while another file/document/artifact still needs it.
func StoragePathReferenced(ctx context.Context, db *sql.DB, path string) (bool, error) {
	if strings.TrimSpace(path) == "" {
		return false, nil
	}
	var n int
	if err := db.QueryRowContext(ctx, `SELECT COUNT(*) FROM files WHERE storage_path=?`, path).Scan(&n); err != nil {
		return false, err
	}
	if n > 0 {
		return true, nil
	}
	if err := db.QueryRowContext(ctx, `SELECT COUNT(*) FROM documents WHERE storage_path=?`, path).Scan(&n); err != nil {
		return false, err
	}
	if n > 0 {
		return true, nil
	}
	if err := db.QueryRowContext(ctx, `SELECT COUNT(*) FROM artifacts WHERE storage_path=?`, path).Scan(&n); err != nil {
		return false, err
	}
	return n > 0, nil
}

type conversationRowsQueryer interface {
	QueryContext(context.Context, string, ...any) (*sql.Rows, error)
}

func storagePathsForConversationIDs(ctx context.Context, db conversationRowsQueryer, convIDs []string) ([]string, error) {
	ids := cleanIDs(convIDs)
	if len(ids) == 0 {
		return nil, nil
	}
	ph := idPlaceholders(len(ids))
	out := map[string]struct{}{}
	collect := func(q string, args ...any) error {
		rows, err := db.QueryContext(ctx, q, args...)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var p string
			if err := rows.Scan(&p); err != nil {
				return err
			}
			if strings.TrimSpace(p) != "" {
				out[p] = struct{}{}
			}
		}
		return rows.Err()
	}
	args := anySlice(ids)
	if err := collect(`SELECT storage_path FROM files WHERE conversation_id IN (`+ph+`) AND storage_path<>''`, args...); err != nil {
		return nil, err
	}
	if err := collect(`SELECT storage_path FROM documents WHERE conversation_id IN (`+ph+`) AND storage_path<>''`, args...); err != nil {
		return nil, err
	}
	if err := collect(`SELECT a.storage_path FROM artifacts a JOIN messages m ON m.id=a.message_id WHERE m.conversation_id IN (`+ph+`) AND a.storage_path<>''`, args...); err != nil {
		return nil, err
	}
	return keys(out), nil
}

func idPlaceholders(n int) string {
	if n <= 0 {
		return ""
	}
	return strings.TrimRight(strings.Repeat("?,", n), ",")
}

func anySlice(ids []string) []any {
	out := make([]any, 0, len(ids))
	for _, id := range ids {
		out = append(out, id)
	}
	return out
}

func cleanIDs(ids []string) []string {
	seen := map[string]struct{}{}
	out := make([]string, 0, len(ids))
	for _, id := range ids {
		id = strings.TrimSpace(id)
		if id == "" {
			continue
		}
		if _, ok := seen[id]; ok {
			continue
		}
		seen[id] = struct{}{}
		out = append(out, id)
	}
	return out
}

func keys(m map[string]struct{}) []string {
	out := make([]string, 0, len(m))
	for k := range m {
		out = append(out, k)
	}
	return out
}

// removeLocalStoragePath removes a local object only when the caller supplies
// the deployment's configured storage roots. Store-layer rows are
// database-controlled metadata and the store package otherwise has no safe
// way to distinguish an application file from an arbitrary host path. An
// omitted root list therefore deliberately performs no physical deletion;
// API callers pass their roots and the fileguard performs lexical and
// symlink-aware containment checks.
func removeLocalStoragePath(db *sql.DB, path string, roots ...string) error {
	if !looksLocalStoragePath(path) {
		return nil
	}
	if len(roots) == 0 {
		return nil
	}
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	unlock, err := fileguard.LockStorage(ctx, true, roots...)
	if err != nil {
		return err
	}
	defer unlock()
	referenced, err := StoragePathReferenced(ctx, db, path)
	if err != nil || referenced {
		return err
	}
	safePath, err := fileguard.ResolveExisting(path, roots...)
	if err != nil {
		if os.IsNotExist(err) {
			return nil
		}
		return err
	}
	return os.Remove(safePath)
}

func looksLocalStoragePath(p string) bool {
	p = strings.TrimSpace(p)
	if p == "" || strings.Contains(p, "://") {
		return false
	}
	if strings.HasPrefix(p, "s3:") || strings.HasPrefix(p, "oss:") || strings.HasPrefix(p, "aliyun_oss:") || strings.HasPrefix(p, "storage:") {
		return false
	}
	return filepath.IsAbs(p) || strings.HasPrefix(p, ".") || strings.Contains(p, string(filepath.Separator))
}

// GetFile returns one row with ownership check.
// GetFile returns a file scoped to userID. An empty userID means "any owner" —
// reserved for admin triage (an admin viewing another user's conversation).
func GetFile(ctx context.Context, db *sql.DB, id, userID string) (*File, error) {
	var f File
	var conv sql.NullString
	q := `SELECT f.id, f.user_id, f.conversation_id, f.filename, f.rel_path, f.mime_type, f.size_bytes, f.storage_path, f.kind, f.draft, f.created_at, f.vision_evidence, f.vision_evidence_key FROM files f WHERE f.id=?`
	args := []any{id}
	if userID != "" {
		// Standalone uploads remain personal. Conversation uploads inherit the
		// conversation's current scope; workspace creator/uploader identity cannot
		// bypass a later kick. Drafts remain uploader-private inside that scope.
		q += ` AND ((f.conversation_id IS NULL AND f.user_id=?) OR (
		  f.conversation_id IS NOT NULL AND EXISTS (
		    SELECT 1 FROM conversations c
		     WHERE c.id=f.conversation_id AND ` + conversationResourceAccessPredicate("c") + `
		  ) AND (f.user_id=? OR f.draft=0)
		))`
		args = append(args, userID)
		args = append(args, workspaceResourceAccessArgs(userID)...)
		args = append(args, userID)
	}
	var draft int
	err := db.QueryRowContext(ctx, q, args...).
		Scan(&f.ID, &f.UserID, &conv, &f.Filename, &f.RelPath, &f.MimeType, &f.SizeBytes, &f.StoragePath, &f.Kind, &draft, &f.CreatedAt,
			&f.VisionEvidence, &f.VisionEvidenceKey)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, ErrNotFound
	}
	if err != nil {
		return nil, err
	}
	f.ConversationID = conv.String
	f.Draft = draft != 0
	return &f, nil
}

// SetFileVisionEvidence stores the structured text evidence a vision model
// produced for an image attachment, together with the model+prompt stamp that
// produced it. Evidence is advisory context: a failure to persist it must not
// fail the turn that generated it, and an image that already has evidence is
// never overwritten with an empty value.
func SetFileVisionEvidence(ctx context.Context, db *sql.DB, fileID, key, evidence string) error {
	fileID = strings.TrimSpace(fileID)
	if fileID == "" || strings.TrimSpace(evidence) == "" {
		return nil
	}
	_, err := db.ExecContext(ctx,
		`UPDATE files SET vision_evidence=?, vision_evidence_key=? WHERE id=?`,
		evidence, strings.TrimSpace(key), fileID)
	return err
}

// ListMemories returns the user's memories filtered by status (or all).
func ListMemories(ctx context.Context, db *sql.DB, userID, statusFilter string) ([]Memory, error) {
	q := `SELECT id, user_id, memory_text, memory_type, slot, value, status, confidence, source_message_ids, supersedes, superseded_by, affected_domains, reason, COALESCE(valid_from, 0), COALESCE(valid_until, 0), created_at, updated_at FROM memories WHERE user_id=?`
	args := []any{userID}
	if statusFilter != "" {
		q += " AND status=?"
		args = append(args, statusFilter)
	}
	q += " ORDER BY updated_at DESC"
	rows, err := db.QueryContext(ctx, q, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Memory{}
	for rows.Next() {
		m, err := scanMemory(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, m)
	}
	return out, rows.Err()
}

func scanMemory(s scanner) (Memory, error) {
	var m Memory
	var sourceIDs, supers, supBy, doms string
	if err := s.Scan(&m.ID, &m.UserID, &m.MemoryText, &m.MemoryType, &m.Slot, &m.Value, &m.Status, &m.Confidence, &sourceIDs, &supers, &supBy, &doms, &m.Reason, &m.ValidFrom, &m.ValidUntil, &m.CreatedAt, &m.UpdatedAt); err != nil {
		return m, err
	}
	_ = json.Unmarshal([]byte(orDefault(sourceIDs, "[]")), &m.SourceMessageIDs)
	_ = json.Unmarshal([]byte(orDefault(supers, "[]")), &m.Supersedes)
	_ = json.Unmarshal([]byte(orDefault(supBy, "[]")), &m.SupersededBy)
	_ = json.Unmarshal([]byte(orDefault(doms, "[]")), &m.AffectedDomains)
	return m, nil
}

// CreateMemory inserts a new memory row.
func CreateMemory(ctx context.Context, db *sql.DB, m Memory) (*Memory, error) {
	if m.ID == "" {
		m.ID = genID("mem")
	}
	if m.Status == "" {
		m.Status = "ACTIVE"
	}
	if m.Confidence == 0 {
		m.Confidence = mConfidence
	}
	srcIDs, _ := json.Marshal(m.SourceMessageIDs)
	supers, _ := json.Marshal(m.Supersedes)
	supBy, _ := json.Marshal(m.SupersededBy)
	doms, _ := json.Marshal(m.AffectedDomains)
	now := time.Now().Unix()
	var validFrom, validUntil any
	if m.ValidFrom > 0 {
		validFrom = m.ValidFrom
	}
	if m.ValidUntil > 0 {
		validUntil = m.ValidUntil
	}
	_, err := db.ExecContext(ctx,
		`INSERT INTO memories(id, user_id, memory_text, memory_type, slot, value, status, confidence, source_message_ids, supersedes, superseded_by, affected_domains, reason, valid_from, valid_until, created_at, updated_at) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		m.ID, m.UserID, m.MemoryText, m.MemoryType, m.Slot, m.Value, m.Status, m.Confidence, string(srcIDs), string(supers), string(supBy), string(doms), m.Reason, validFrom, validUntil, now, now)
	if err != nil {
		return nil, err
	}
	return GetMemory(ctx, db, m.ID, m.UserID)
}

// GetMemory returns one row with ownership check.
func GetMemory(ctx context.Context, db *sql.DB, id, userID string) (*Memory, error) {
	row := db.QueryRowContext(ctx,
		`SELECT id, user_id, memory_text, memory_type, slot, value, status, confidence, source_message_ids, supersedes, superseded_by, affected_domains, reason, COALESCE(valid_from, 0), COALESCE(valid_until, 0), created_at, updated_at FROM memories WHERE id=? AND user_id=?`, id, userID)
	m, err := scanMemory(row)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, ErrNotFound
	}
	if err != nil {
		return nil, err
	}
	return &m, nil
}

// UpdateMemoryText updates memory_text/status/reason — kept for callers that
// predate UpdateMemory, which also edits slot and value.
func UpdateMemoryText(ctx context.Context, db *sql.DB, id, userID, text, status, reason string) (*Memory, error) {
	if text == "" {
		return nil, errors.New("text required")
	}
	if status == "" {
		status = MemoryStatusActive
	}
	return UpdateMemory(ctx, db, id, userID, MemoryPatch{MemoryText: &text, Status: &status, Reason: &reason})
}

// DeleteMemory removes the row.
func DeleteMemory(ctx context.Context, db *sql.DB, id, userID string) error {
	res, err := db.ExecContext(ctx, "DELETE FROM memories WHERE id=? AND user_id=?", id, userID)
	if err != nil {
		return err
	}
	n, _ := res.RowsAffected()
	if n == 0 {
		return ErrNotFound
	}
	return nil
}

// ListMemoriesActive returns the memories the orchestrator should inject into
// the system prompt: ACTIVE and QUERY_DEPENDENT per design.md §4.16, plus
// UNKNOWN_CURRENT so an unresolved conflict reaches the model as "unconfirmed"
// instead of hiding both sides. The most recently confirmed memories are
// selected; the result is ordered by creation so the prompt stays stable.
func ListMemoriesActive(ctx context.Context, db *sql.DB, userID string) ([]Memory, error) {
	out, err := ListLiveMemories(ctx, db, userID, listMemoriesActive)
	if err != nil {
		return nil, err
	}
	sortMemoriesByCreation(out)
	return out, nil
}

// LogUsage writes a successful call to the durable billing ledger before the
// deletable diagnostic row. The database mirrors successful diagnostics into
// append-only usage_stats. Callers must handle the returned error for billable
// provider calls; otherwise a delivered result could escape accounting.
func LogUsage(ctx context.Context, db *sql.DB, u UsageLog) error {
	status := u.Status
	if status == "" {
		status = "ok"
	}
	if status != "error" {
		if err := RecordBillingUsage(ctx, db, u); err != nil {
			return err
		}
	}
	return LogUsageAnalytics(ctx, db, u)
}

// LogUsageAnalytics writes the deletable diagnostic row (whose successful-call
// fields are mirrored into usage_stats by a database trigger). It is used when a
// caller must durably record provider cost before a later credit settlement.
func LogUsageAnalytics(ctx context.Context, db *sql.DB, u UsageLog) error {
	if session, ok := ctx.Value(workSessionContextKey{}).(workSessionMetadata); ok {
		u.WorkSessionID, u.WorkSessionTitle = session.ID, session.Title
	}

	if strings.HasPrefix(u.MessageID, "private_") {
		u.ConversationID = ""
		u.RequestMethod, u.RequestURL, u.RequestHeaders, u.RequestBody = "", "", "", ""
		switch u.Error {
		case "", "provider_request_failed", "request_canceled", "billing_settlement_failed", "moderation_blocked":
		default:
			u.Error = "provider_request_failed"
		}
	}
	// usage_logs predates system-owned task calls and requires a concrete user
	// foreign key. The durable billing ledger accepts a NULL owner, so preserve
	// those provider costs there without manufacturing a fake user solely for
	// deletable diagnostics.
	if u.UserID == "" {
		return nil
	}
	status := u.Status
	if status == "" {
		status = "ok"
	}
	_, err := db.ExecContext(ctx,
		`INSERT INTO usage_logs(user_id, conversation_id, message_id, model_id, purpose, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, images_count, cost, currency, credits, workspace_id, channel_id, fallback, status, error, request_method, request_url, request_headers, request_body, ttft_fallback_model, first_byte_ms, duration_ms, created_at, work_session_id, work_session_title) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		u.UserID, nullable(u.ConversationID), nullable(u.MessageID), u.ModelID, u.Purpose,
		u.InputTokens, u.OutputTokens, u.CacheReadTokens, u.CacheWriteTokens, u.ImagesCount,
		u.Cost, u.Currency, u.Credits, u.WorkspaceID, u.ChannelID, boolInt(u.Fallback), status, u.Error,
		u.RequestMethod, u.RequestURL, u.RequestHeaders, u.RequestBody, u.TTFTFallbackModel,
		u.FirstByteMS, u.DurationMS, time.Now().Unix(), u.WorkSessionID, u.WorkSessionTitle)
	return err
}

// CreditsUsedInWindow sums durable historical usage credits. It is retained only
// for migrating deployments that predate credit_ledger; live balances use the
// ledger directly.
func CreditsUsedInWindow(ctx context.Context, db *sql.DB, userID string, sinceUnix int64) (float64, error) {
	var c sql.NullFloat64
	err := db.QueryRowContext(ctx,
		`SELECT COALESCE(SUM(credits),0) FROM usage_stats WHERE user_id=? AND created_at>=?`,
		userID, sinceUnix).Scan(&c)
	return c.Float64, err
}

func nullable(s string) any {
	if s == "" {
		return nil
	}
	return s
}

// SumUsageByUser returns total cost and message count over the past N days.
// Error rows (§usage errors) are excluded — a failed request is not a delivered
// message and must not inflate the user-facing /me/usage count. Rows sharing a
// message_id (per-request chat rows §B5, verify/image side rows) count as ONE
// message; rows without a message_id keep per-row identity.
func SumUsageByUser(ctx context.Context, db *sql.DB, userID string, days int) (float64, int, error) {
	since := time.Now().Add(-time.Duration(days) * 24 * time.Hour).Unix()
	var cost float64
	var count int
	err := db.QueryRowContext(ctx,
		`SELECT COALESCE(SUM(cost),0),
		        COUNT(DISTINCT COALESCE(NULLIF(message_id,''), 'row:' || CAST(source_log_id AS TEXT)))
		 FROM usage_stats WHERE user_id=? AND created_at>=?`, userID, since,
	).Scan(&cost, &count)
	return cost, count, err
}

// AdminUsageRecord is a single usage_logs row (one API call), enriched with the
// user's current nickname/email + conversation title. ConversationDeleted is true when the row
// references a conversation that no longer exists — so the UI shows "deleted"
// instead of a dangling id.
type AdminUsageRecord struct {
	WorkSessionID       string `json:"work_session_id,omitempty"`
	WorkSessionTitle    string `json:"work_session_title,omitempty"`
	ID                  int64  `json:"id"`
	UserID              string `json:"user_id"`
	UserName            string `json:"user_name"`
	UserEmail           string `json:"user_email"`
	ConversationID      string `json:"conversation_id"`
	ConversationTitle   string `json:"conversation_title"`
	ConversationDeleted bool   `json:"conversation_deleted"`
	ModelID             string `json:"model_id"`
	Purpose             string `json:"purpose"`
	InputTokens         int    `json:"input_tokens"`
	OutputTokens        int    `json:"output_tokens"`
	// CacheReadTokens and CacheWriteTokens use the canonical usage fields written
	// by every provider adapter. Keeping them here (rather than exposing raw
	// provider response fields) makes the admin log consistent for Anthropic,
	// Google, OpenAI-compatible, and fallback channels.
	CacheReadTokens  int     `json:"cache_read_tokens"`
	CacheWriteTokens int     `json:"cache_write_tokens"`
	Cost             float64 `json:"cost"`
	Currency         string  `json:"currency"`
	CreatedAt        int64   `json:"created_at"`
	// Credits is the credit amount this row actually moved (0 = nothing charged).
	// For a purpose="ppt" row it is the settled price of that call.
	Credits float64 `json:"credits"`
	// AiPPT is the AI PPT call detail (deck, template, event) for a purpose="ppt"
	// row; nil for every other purpose.
	AiPPT *AdminUsageAiPPT `json:"aippt,omitempty"`
	// messageID is the raw usage_logs.message_id — the idempotency memo that names
	// an AI PPT row's deck. Unexported on purpose: an internal key, not payload.
	messageID string
	// §workspaces: which workspace the spend belongs to ('' = personal).
	WorkspaceID   string `json:"workspace_id,omitempty"`
	WorkspaceName string `json:"workspace_name,omitempty"`
	// §fallback channel: which channel served the request, whether it was the
	// model's fallback, and ok|error (error rows are logged so failures show here).
	ChannelID   string `json:"channel_id"`
	ChannelName string `json:"channel_name"`
	Fallback    bool   `json:"fallback"`
	Status      string `json:"status"`
	FirstByteMS int64  `json:"first_byte_ms,omitempty"`
	DurationMS  int64  `json:"duration_ms,omitempty"`
	// TTFTFallbackModel is the fallback model's display name when a TTFT timeout
	// switched models mid-turn (§4.6-C); '' when no model fallback occurred.
	TTFTFallbackModel string `json:"ttft_fallback_model,omitempty"`
	// Error is the upstream failure detail for status='error' rows. Surfaced only
	// on this admin endpoint (requireAdmin), never to end users.
	Error string `json:"error,omitempty"`
	// Request* are sanitized upstream request diagnostics for status='error' rows.
	// Headers have secrets masked; bodies are capped/redacted before storage.
	RequestMethod  string `json:"request_method,omitempty"`
	RequestURL     string `json:"request_url,omitempty"`
	RequestHeaders string `json:"request_headers,omitempty"`
	RequestBody    string `json:"request_body,omitempty"`
}

// UsageFilter scopes the admin usage list / delete. Zero fields = no constraint.
type UsageFilter struct {
	Since   int64  // created_at >= Since (0 = no lower bound)
	Until   int64  // created_at <= Until (0 = no upper bound)
	UserQ   string // matches user_id exactly OR nickname/email substring (case-insensitive)
	ModelID string // exact model_id
	Status  string // "error" = only failed requests; "" = all (§usage errors)
	// Purpose filters by usage purpose: exact ("chat" / "image" / "embedding" /
	// "task.title" / …), or the umbrella value "task" which matches every
	// task-model sub-purpose ("task" itself + "task.*"). "" = all.
	Purpose string
}

// where builds the shared WHERE clause + args. The user predicate needs the
// users join (`usr`), which every caller below includes.
func (f UsageFilter) where() (string, []any) {
	var conds []string
	var args []any
	if f.Since > 0 {
		conds = append(conds, "u.created_at >= ?")
		args = append(args, f.Since)
	}
	if f.Until > 0 {
		conds = append(conds, "u.created_at <= ?")
		args = append(args, f.Until)
	}
	if q := strings.TrimSpace(f.UserQ); q != "" {
		like := "%" + strings.ToLower(q) + "%"
		conds = append(conds, "(u.user_id = ? OR LOWER(COALESCE(usr.name,'')) LIKE ? OR LOWER(COALESCE(usr.email,'')) LIKE ?)")
		args = append(args, q, like, like)
	}
	if f.ModelID != "" {
		conds = append(conds, "u.model_id = ?")
		args = append(args, f.ModelID)
	}
	if f.Status == "error" {
		conds = append(conds, "COALESCE(u.status,'ok') = 'error'")
	}
	if p := strings.TrimSpace(f.Purpose); p != "" {
		if p == "task" {
			conds = append(conds, "(u.purpose = 'task' OR u.purpose LIKE 'task.%')")
		} else {
			conds = append(conds, "u.purpose = ?")
			args = append(args, p)
		}
	}
	if len(conds) == 0 {
		return "", nil
	}
	return " WHERE " + strings.Join(conds, " AND "), args
}

// AdminUsageRecords lists individual usage_logs rows (one per API call), newest
// first, scoped by filter and paginated.
func AdminUsageRecords(ctx context.Context, db *sql.DB, f UsageFilter, limit, offset int) ([]AdminUsageRecord, error) {
	if limit <= 0 || limit > adminUsageRecordsLimit {
		limit = adminUsageRecordsLimit2
	}
	if offset < 0 {
		offset = 0
	}
	where, args := f.where()
	// CASE → 1/0 keeps the deleted-conversation flag portable across SQLite and
	// Postgres (a bare boolean expression scans differently between them).
	q := `SELECT u.id, u.user_id, COALESCE(usr.name,''), COALESCE(usr.email,''), COALESCE(u.conversation_id,''), CASE WHEN substr(u.message_id,1,8)='private_' THEN '匿名对话' ELSE COALESCE(c.title,'') END,
	             CASE WHEN u.conversation_id IS NOT NULL AND u.conversation_id <> '' AND c.id IS NULL THEN 1 ELSE 0 END,
	             u.model_id, u.purpose, COALESCE(u.input_tokens,0), COALESCE(u.output_tokens,0), COALESCE(u.cache_read_tokens,0), COALESCE(u.cache_write_tokens,0), u.cost, u.currency, u.created_at,
	             COALESCE(u.credits,0), COALESCE(u.message_id,''),
	             COALESCE(u.workspace_id,''), COALESCE(w.name,''),
		             COALESCE(u.channel_id,''), COALESCE(ch.name,''), COALESCE(u.fallback,0), COALESCE(u.status,'ok'), COALESCE(u.error,''),
		             COALESCE(u.request_method,''), COALESCE(u.request_url,''), COALESCE(u.request_headers,''), COALESCE(u.request_body,''), COALESCE(u.ttft_fallback_model,''),
		             COALESCE(u.first_byte_ms,0), COALESCE(u.duration_ms,0), u.work_session_id, u.work_session_title
	      FROM usage_logs u
	      LEFT JOIN users usr ON usr.id = u.user_id
	      LEFT JOIN conversations c ON c.id = u.conversation_id
	      LEFT JOIN workspaces w ON w.id = u.workspace_id
	      LEFT JOIN channels ch ON ch.id = u.channel_id` + where +
		` ORDER BY u.created_at DESC, u.id DESC LIMIT ? OFFSET ?`
	args = append(args, limit, offset)
	rows, err := db.QueryContext(ctx, q, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []AdminUsageRecord{}
	for rows.Next() {
		var r AdminUsageRecord
		var gone, fb int
		if err := rows.Scan(&r.ID, &r.UserID, &r.UserName, &r.UserEmail, &r.ConversationID, &r.ConversationTitle, &gone,
			&r.ModelID, &r.Purpose, &r.InputTokens, &r.OutputTokens, &r.CacheReadTokens, &r.CacheWriteTokens, &r.Cost, &r.Currency, &r.CreatedAt,
			&r.Credits, &r.messageID,
			&r.WorkspaceID, &r.WorkspaceName, &r.ChannelID, &r.ChannelName, &fb, &r.Status, &r.Error,
			&r.RequestMethod, &r.RequestURL, &r.RequestHeaders, &r.RequestBody, &r.TTFTFallbackModel,
			&r.FirstByteMS, &r.DurationMS, &r.WorkSessionID, &r.WorkSessionTitle); err != nil {
			return nil, err
		}
		r.ConversationDeleted = gone == 1
		r.Fallback = fb == 1
		out = append(out, r)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	// AI PPT rows carry the deck they generated/edited; resolve it in one query
	// for the whole page (see aippt_usage.go).
	attachAiPPTUsageDetails(ctx, db, out)
	return out, nil
}

// AdminUsageCount returns the retained diagnostic rows and their displayed cost
// for list pagination. These values intentionally shrink when logs are pruned;
// durable calls/costs for dashboards come from usage_stats.
func AdminUsageCount(ctx context.Context, db *sql.DB, f UsageFilter) (int, float64, error) {
	where, args := f.where()
	q := `SELECT COUNT(*), COALESCE(SUM(u.cost),0) FROM usage_logs u
	      LEFT JOIN users usr ON usr.id = u.user_id` + where
	var n int
	var cost float64
	err := db.QueryRowContext(ctx, q, args...).Scan(&n, &cost)
	return n, cost, err
}

// DeleteUsageRecord removes a single usage_logs row by id.
func DeleteUsageRecord(ctx context.Context, db *sql.DB, id int64) error {
	res, err := db.ExecContext(ctx, "DELETE FROM usage_logs WHERE id=?", id)
	if err != nil {
		return err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return ErrNotFound
	}
	return nil
}

// usageDeleteBatch bounds one DELETE … IN (…) statement: well under SQLite's
// oldest bound-parameter limit (999) while clearing a large log in few
// statements instead of one autocommitted DELETE per row.
const usageDeleteBatch = 500

// DeleteUsageByFilter removes every usage_logs row matching the filter, returning
// the count deleted. We resolve matching ids first (the user predicate needs the
// users join) then delete by id in batches, which stays portable across
// SQLite/Postgres without a DELETE … USING.
func DeleteUsageByFilter(ctx context.Context, db *sql.DB, f UsageFilter) (int64, error) {
	where, args := f.where()
	rows, err := db.QueryContext(ctx,
		`SELECT u.id FROM usage_logs u LEFT JOIN users usr ON usr.id = u.user_id`+where, args...)
	if err != nil {
		return 0, err
	}
	var ids []int64
	for rows.Next() {
		var id int64
		if err := rows.Scan(&id); err != nil {
			rows.Close()
			return 0, err
		}
		ids = append(ids, id)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return 0, err
	}
	var deleted int64
	for start := 0; start < len(ids); start += usageDeleteBatch {
		chunk := ids[start:min(start+usageDeleteBatch, len(ids))]
		args := make([]any, len(chunk))
		for i, id := range chunk {
			args[i] = id
		}
		placeholders := strings.TrimSuffix(strings.Repeat("?,", len(chunk)), ",")
		res, derr := db.ExecContext(ctx, "DELETE FROM usage_logs WHERE id IN ("+placeholders+")", args...)
		if derr != nil {
			return deleted, derr
		}
		n, _ := res.RowsAffected()
		deleted += n
	}
	return deleted, nil
}

// UsageBucket is one time-bucket row of the usage trend (§8.3 admin charts).
type UsageBucket struct {
	BucketStart      int64   `json:"bucket_start"` // unix seconds
	InputTokens      int     `json:"input_tokens"`
	OutputTokens     int     `json:"output_tokens"`
	CacheReadTokens  int     `json:"cache_read_tokens"`
	CacheWriteTokens int     `json:"cache_write_tokens"`
	ImagesCount      int     `json:"images_count"`
	Calls            int     `json:"calls"`
	Turns            int     `json:"turns"`
	Users            int     `json:"users"`
	Cost             float64 `json:"cost"`
	Credits          float64 `json:"credits"`
}

// AdminUsageTrend returns hourly buckets when `days<=2`, daily buckets through
// 90 days, and weekly buckets for longer windows. SQLite has no date_trunc, so
// we floor to the bucket width with integer math.
func AdminUsageTrend(ctx context.Context, db *sql.DB, days int) ([]UsageBucket, error) {
	if days <= 0 {
		days = usageTrendWindow
	}
	end := time.Now().Unix() + 1
	since := end - int64(days)*86400
	return AdminUsageTrendBetween(ctx, db, since, end, UsageBucketWidth(days))
}

// AdminUsageTrendBetween returns durable usage buckets for the half-open
// interval [since, before). A turn is a distinct delivered chat/image message;
// provider/tool-loop rows remain separately visible through Calls.
func AdminUsageTrendBetween(ctx context.Context, db *sql.DB, since, before, bucket int64, filters ...UsageAnalyticsFilter) ([]UsageBucket, error) {
	if bucket <= 0 {
		bucket = 86400
	}
	filter := firstUsageAnalyticsFilter(filters)
	filterSQL, filterArgs := filter.where("u")
	args := []any{since, before}
	args = append(args, filterArgs...)
	args = append(args, since, before, since, bucket, bucket, since)
	rows, err := db.QueryContext(ctx,
		`WITH filtered_rows AS (
			SELECT u.* FROM usage_stats u
			WHERE u.created_at >= ? AND u.created_at < ?`+filterSQL+`
		), delivered_messages AS (
			SELECT DISTINCT message_id FROM usage_stats
			WHERE created_at >= ? AND created_at < ?
			  AND message_id IS NOT NULL AND message_id<>''
			  AND purpose IN ('chat','image')
		), filtered_turns AS (
			SELECT filtered_rows.message_id, MIN(filtered_rows.created_at) AS first_created_at
			FROM filtered_rows
			JOIN delivered_messages ON delivered_messages.message_id=filtered_rows.message_id
			WHERE filtered_rows.message_id IS NOT NULL AND filtered_rows.message_id<>''
			GROUP BY filtered_rows.message_id
		)
		SELECT ((u.created_at - ?) / ?) * ? + ? AS b,
		        COALESCE(CAST(SUM(input_tokens) AS BIGINT),0),
		        COALESCE(CAST(SUM(output_tokens) AS BIGINT),0),
		        COALESCE(CAST(SUM(cache_read_tokens) AS BIGINT),0),
		        COALESCE(CAST(SUM(cache_write_tokens) AS BIGINT),0),
		        COALESCE(CAST(SUM(images_count) AS BIGINT),0),
		        COUNT(*),
		        COUNT(DISTINCT CASE
		          WHEN filtered_turns.message_id IS NOT NULL THEN u.message_id
		        END),
		        COUNT(DISTINCT u.user_id),
		        COALESCE(SUM(u.cost),0), COALESCE(SUM(u.credits),0)
		 FROM filtered_rows u
		 LEFT JOIN filtered_turns
		   ON filtered_turns.message_id=u.message_id AND filtered_turns.first_created_at=u.created_at
		 GROUP BY b ORDER BY b ASC`, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []UsageBucket{}
	for rows.Next() {
		var b UsageBucket
		if err := rows.Scan(
			&b.BucketStart, &b.InputTokens, &b.OutputTokens, &b.CacheReadTokens,
			&b.CacheWriteTokens, &b.ImagesCount, &b.Calls, &b.Turns, &b.Users,
			&b.Cost, &b.Credits,
		); err != nil {
			return nil, err
		}
		out = append(out, b)
	}
	return out, rows.Err()
}

// UsageBucketWidth keeps detailed windows readable: hourly through two days,
// daily through 90 days, and weekly for longer annual views.
func UsageBucketWidth(days int) int64 {
	if days <= usageTrendHourlyBucketThreshold {
		return 3600
	}
	if days > 90 {
		return 7 * 86400
	}
	return 86400
}

// UsageTotals is the headline aggregate for the analytics dashboard (§ admin
// analytics).
type UsageTotals struct {
	Calls              int     `json:"calls"`
	Turns              int     `json:"turns"`
	CreditChargedTurns int     `json:"credit_charged_turns"`
	InputTokens        int     `json:"input_tokens"`
	OutputTokens       int     `json:"output_tokens"`
	CacheReadTokens    int     `json:"cache_read_tokens"`
	CacheWriteTokens   int     `json:"cache_write_tokens"`
	ImagesCount        int     `json:"images_count"`
	Cost               float64 `json:"cost"`
	Credits            float64 `json:"credits"`
	TurnCost           float64 `json:"turn_cost"`
	CreditChargedCost  float64 `json:"credit_charged_cost"`
	Users              int     `json:"users"`
	CreditChargedUsers int     `json:"credit_charged_users"`
	Conversations      int     `json:"conversations"`
	Workspaces         int     `json:"workspaces"`
}

// UsageAnalyticsFilter is shared by every analytics aggregate so a dashboard
// filter changes totals, comparisons, trends and breakdowns consistently.
// WorkspaceID/ChannelID are pointers because an explicitly selected empty value
// means personal/unattributed, while nil means no filter.
type UsageAnalyticsFilter struct {
	UserQuery   string
	ModelID     string
	WorkspaceID *string
	Purpose     string
	ChannelID   *string
}

func firstUsageAnalyticsFilter(filters []UsageAnalyticsFilter) UsageAnalyticsFilter {
	if len(filters) == 0 {
		return UsageAnalyticsFilter{}
	}
	return filters[0]
}

func (f UsageAnalyticsFilter) where(alias string) (string, []any) {
	prefix := ""
	if alias != "" {
		prefix = alias + "."
	}
	clauses := []string{}
	args := []any{}
	if query := strings.TrimSpace(f.UserQuery); query != "" {
		like := "%" + likeEscape(strings.ToLower(query)) + "%"
		clauses = append(clauses, `(
		  LOWER(COALESCE(`+prefix+`user_id,'')) LIKE ? ESCAPE '\'
		  OR EXISTS (
		    SELECT 1 FROM users analytics_user
		    WHERE analytics_user.id=`+prefix+`user_id
		      AND (
		        LOWER(COALESCE(analytics_user.email,'')) LIKE ? ESCAPE '\'
		        OR LOWER(COALESCE(analytics_user.name,'')) LIKE ? ESCAPE '\'
		      )
		  )
		)`)
		args = append(args, like, like, like)
	}
	if f.ModelID != "" {
		clauses = append(clauses, prefix+"model_id=?")
		args = append(args, f.ModelID)
	}
	if f.WorkspaceID != nil {
		clauses = append(clauses, prefix+"workspace_id=?")
		args = append(args, *f.WorkspaceID)
	}
	if f.Purpose != "" {
		clauses = append(clauses, prefix+"purpose=?")
		args = append(args, f.Purpose)
	}
	if f.ChannelID != nil {
		clauses = append(clauses, prefix+"channel_id=?")
		args = append(args, *f.ChannelID)
	}
	if len(clauses) == 0 {
		return "", args
	}
	return " AND " + strings.Join(clauses, " AND "), args
}

// AdminUsageTotals returns the period totals plus the distinct active-user count.
func AdminUsageTotals(ctx context.Context, db *sql.DB, days int) (UsageTotals, error) {
	if days <= 0 {
		days = usageTotalsWindow
	}
	end := time.Now().Unix() + 1
	return AdminUsageTotalsBetween(ctx, db, end-int64(days)*86400, end)
}

// AdminUsageTotalsBetween aggregates the half-open interval [since, before).
// Cost is provider spend; Credits is the user-facing debit amount. Turn-level
// billing is grouped by message_id so multi-request tool loops count once.
func AdminUsageTotalsBetween(ctx context.Context, db *sql.DB, since, before int64, filters ...UsageAnalyticsFilter) (UsageTotals, error) {
	filter := firstUsageAnalyticsFilter(filters)
	filterSQL, filterArgs := filter.where("u")
	args := []any{since, before}
	args = append(args, filterArgs...)
	var t UsageTotals
	if err := db.QueryRowContext(ctx,
		`SELECT COUNT(*),
		        COALESCE(CAST(SUM(input_tokens) AS BIGINT),0),
		        COALESCE(CAST(SUM(output_tokens) AS BIGINT),0),
		        COALESCE(CAST(SUM(cache_read_tokens) AS BIGINT),0),
		        COALESCE(CAST(SUM(cache_write_tokens) AS BIGINT),0),
		        COALESCE(CAST(SUM(images_count) AS BIGINT),0),
		        COALESCE(SUM(cost),0), COALESCE(SUM(credits),0),
		        COUNT(DISTINCT user_id),
		        COUNT(DISTINCT CASE WHEN credits>0 THEN user_id END),
		        COUNT(DISTINCT CASE
		          WHEN conversation_id IS NOT NULL AND conversation_id<>'' THEN conversation_id
		        END),
		        COUNT(DISTINCT CASE WHEN workspace_id<>'' THEN workspace_id END)
		 FROM usage_stats u WHERE u.created_at >= ? AND u.created_at < ?`+filterSQL, args...).
		Scan(
			&t.Calls, &t.InputTokens, &t.OutputTokens, &t.CacheReadTokens,
			&t.CacheWriteTokens, &t.ImagesCount, &t.Cost, &t.Credits, &t.Users,
			&t.CreditChargedUsers, &t.Conversations, &t.Workspaces,
		); err != nil {
		return t, err
	}

	// Filters select which facts contribute cost and credits. Delivery is resolved
	// against the complete period, so filtering to a task/model row still retains
	// the user turn when that same message has a chat or image delivery row.
	turnArgs := []any{since, before}
	turnArgs = append(turnArgs, filterArgs...)
	turnArgs = append(turnArgs, since, before)
	if err := db.QueryRowContext(ctx,
		`WITH filtered_rows AS (
		   SELECT u.* FROM usage_stats u
		   WHERE u.created_at >= ? AND u.created_at < ?`+filterSQL+`
		 ), turn_context AS (
		   SELECT message_id, SUM(credits) AS context_credits,
		          MAX(CASE WHEN purpose IN ('chat','image') THEN 1 ELSE 0 END) AS delivered
		   FROM usage_stats
		   WHERE created_at >= ? AND created_at < ?
		     AND message_id IS NOT NULL AND message_id<>''
		   GROUP BY message_id
		 )
		 SELECT COUNT(*),
		        COALESCE(SUM(charged),0),
		        COALESCE(SUM(turn_cost),0),
		        COALESCE(SUM(CASE WHEN charged=1 THEN turn_cost ELSE 0 END),0),
		        COUNT(DISTINCT CASE WHEN charged=1 THEN turn_user_id END)
		 FROM (
		   SELECT u.message_id, MAX(u.user_id) AS turn_user_id,
		          SUM(u.cost) AS turn_cost,
		          MAX(CASE WHEN turn_context.context_credits>0 THEN 1 ELSE 0 END) AS charged
		   FROM filtered_rows u
		   JOIN turn_context ON turn_context.message_id=u.message_id AND turn_context.delivered=1
		   WHERE u.message_id IS NOT NULL AND u.message_id<>''
		   GROUP BY u.message_id
		 ) turns`, turnArgs...).
		Scan(
			&t.Turns, &t.CreditChargedTurns, &t.TurnCost,
			&t.CreditChargedCost, &t.CreditChargedUsers,
		); err != nil {
		return t, err
	}
	return t, nil
}

// UsageBreakdownRow is one row of a whitelisted analytics dimension. Label is
// resolved from the live catalog when available; Key remains the durable ID.
type UsageBreakdownRow struct {
	Key                string  `json:"key"`
	Label              string  `json:"label"`
	InputTokens        int     `json:"input_tokens"`
	OutputTokens       int     `json:"output_tokens"`
	CacheReadTokens    int     `json:"cache_read_tokens"`
	CacheWriteTokens   int     `json:"cache_write_tokens"`
	ImagesCount        int     `json:"images_count"`
	Calls              int     `json:"calls"`
	Turns              int     `json:"turns"`
	CreditChargedTurns int     `json:"credit_charged_turns"`
	Users              int     `json:"users"`
	Conversations      int     `json:"conversations"`
	Cost               float64 `json:"cost"`
	Credits            float64 `json:"credits"`
}

type usageBreakdownDimension struct {
	keyExpr   string
	labelExpr string
	join      string
	groupBy   string
}

func usageBreakdownDimensionFor(groupCol string) (usageBreakdownDimension, error) {
	switch groupCol {
	case "model_id":
		return usageBreakdownDimension{
			keyExpr: "u.model_id", labelExpr: "COALESCE(item.label,'')",
			join: "LEFT JOIN models item ON item.id=u.model_id", groupBy: "u.model_id, item.label",
		}, nil
	case "user_id":
		return usageBreakdownDimension{
			keyExpr: "COALESCE(u.user_id,'')", labelExpr: "COALESCE(item.email,'')",
			join: "LEFT JOIN users item ON item.id=u.user_id", groupBy: "u.user_id, item.email",
		}, nil
	case "workspace_id":
		return usageBreakdownDimension{
			keyExpr: "u.workspace_id", labelExpr: "COALESCE(item.name,'')",
			join: "LEFT JOIN workspaces item ON item.id=u.workspace_id", groupBy: "u.workspace_id, item.name",
		}, nil
	case "channel_id":
		return usageBreakdownDimension{
			keyExpr: "u.channel_id", labelExpr: "COALESCE(item.name,'')",
			join: "LEFT JOIN channels item ON item.id=u.channel_id", groupBy: "u.channel_id, item.name",
		}, nil
	case "purpose":
		return usageBreakdownDimension{
			keyExpr: "u.purpose", labelExpr: "''", groupBy: "u.purpose",
		}, nil
	default:
		return usageBreakdownDimension{}, fmt.Errorf("AdminUsageBreakdown: invalid group column %q", groupCol)
	}
}

// AdminUsageBreakdown returns one aggregate row per whitelisted dimension key.
// A negative limit returns the complete dimension; zero keeps the legacy top-N.
func AdminUsageBreakdown(ctx context.Context, db *sql.DB, days int, groupCol string, limit int) ([]UsageBreakdownRow, error) {
	if days <= 0 {
		days = usageBreakdownWindow
	}
	end := time.Now().Unix() + 1
	return AdminUsageBreakdownBetween(ctx, db, end-int64(days)*86400, end, groupCol, limit)
}

func AdminUsageBreakdownBetween(ctx context.Context, db *sql.DB, since, before int64, groupCol string, limit int, filters ...UsageAnalyticsFilter) ([]UsageBreakdownRow, error) {
	dimension, err := usageBreakdownDimensionFor(groupCol)
	if err != nil {
		return nil, err
	}
	filter := firstUsageAnalyticsFilter(filters)
	filterSQL, filterArgs := filter.where("u")
	args := []any{since, before}
	args = append(args, filterArgs...)
	args = append(args, since, before)
	limitSQL := ""
	if limit == 0 {
		limit = usageBreakdownTopN
	}
	if limit > 0 {
		limitSQL = " LIMIT ?"
		args = append(args, limit)
	}
	q := fmt.Sprintf(
		`WITH filtered_rows AS (
		   SELECT u.* FROM usage_stats u
		   WHERE u.created_at >= ? AND u.created_at < ?`+filterSQL+`
		 ), turn_context AS (
		   SELECT message_id, SUM(credits) AS context_credits,
		          MAX(CASE WHEN purpose IN ('chat','image') THEN 1 ELSE 0 END) AS delivered
		   FROM usage_stats
		   WHERE created_at >= ? AND created_at < ?
		     AND message_id IS NOT NULL AND message_id<>''
		   GROUP BY message_id
		 )
		 SELECT %s, %s,
		        COALESCE(CAST(SUM(u.input_tokens) AS BIGINT),0),
		        COALESCE(CAST(SUM(u.output_tokens) AS BIGINT),0),
		        COALESCE(CAST(SUM(u.cache_read_tokens) AS BIGINT),0),
		        COALESCE(CAST(SUM(u.cache_write_tokens) AS BIGINT),0),
		        COALESCE(CAST(SUM(u.images_count) AS BIGINT),0),
		        COUNT(*),
		        COUNT(DISTINCT CASE
		          WHEN turn_context.delivered=1 THEN u.message_id
		        END),
		        COUNT(DISTINCT CASE
		          WHEN turn_context.delivered=1 AND turn_context.context_credits>0 THEN u.message_id
		        END),
		        COUNT(DISTINCT u.user_id),
		        COUNT(DISTINCT CASE
		          WHEN u.conversation_id IS NOT NULL AND u.conversation_id<>'' THEN u.conversation_id
		        END),
		        COALESCE(SUM(u.cost),0), COALESCE(SUM(u.credits),0)
		 FROM filtered_rows u
		 LEFT JOIN turn_context ON turn_context.message_id=u.message_id
		 %s
		 GROUP BY %s
		 ORDER BY SUM(u.cost) DESC, COUNT(*) DESC, %s ASC%s`,
		dimension.keyExpr, dimension.labelExpr, dimension.join, dimension.groupBy,
		dimension.keyExpr, limitSQL)
	rows, err := db.QueryContext(ctx, q, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []UsageBreakdownRow{}
	for rows.Next() {
		var r UsageBreakdownRow
		if err := rows.Scan(
			&r.Key, &r.Label, &r.InputTokens, &r.OutputTokens, &r.CacheReadTokens,
			&r.CacheWriteTokens, &r.ImagesCount, &r.Calls, &r.Turns,
			&r.CreditChargedTurns, &r.Users, &r.Conversations, &r.Cost, &r.Credits,
		); err != nil {
			return nil, err
		}
		out = append(out, r)
	}
	return out, rows.Err()
}

// UsageSeriesPoint is one (bucket, key) cell of a per-dimension time series.
type UsageSeriesPoint struct {
	BucketStart  int64   `json:"bucket_start"`
	Key          string  `json:"key"`
	InputTokens  int     `json:"input_tokens"`
	OutputTokens int     `json:"output_tokens"`
	Calls        int     `json:"calls"`
	Cost         float64 `json:"cost"`
}

// AdminUsageSeries returns the time series for the given keys of a dimension
// (groupCol must be "model_id" or "user_id"), sharing AdminUsageTrend's bucket
// width so the points line up with the overall trend axis. keys is typically
// the output of AdminUsageBreakdown so the payload stays bounded.
func AdminUsageSeries(ctx context.Context, db *sql.DB, days int, groupCol string, keys []string) ([]UsageSeriesPoint, error) {
	if groupCol != "model_id" && groupCol != "user_id" {
		return nil, fmt.Errorf("AdminUsageSeries: invalid group column %q", groupCol)
	}
	if len(keys) == 0 {
		return []UsageSeriesPoint{}, nil
	}
	if days <= 0 {
		days = usageSeriesWindow
	}
	bucket := UsageBucketWidth(days)
	since := time.Now().Add(-time.Duration(days) * 24 * time.Hour).Unix()
	placeholders := strings.TrimSuffix(strings.Repeat("?,", len(keys)), ",")
	args := []any{bucket, bucket, since}
	for _, k := range keys {
		args = append(args, k)
	}
	q := fmt.Sprintf(
		`SELECT (created_at / ?) * ? AS b, %s, CAST(SUM(input_tokens) AS BIGINT), CAST(SUM(output_tokens) AS BIGINT), COUNT(*), SUM(cost)
		 FROM usage_stats WHERE created_at >= ? AND %s IN (%s)
		 GROUP BY b, %s ORDER BY b ASC`,
		groupCol, groupCol, placeholders, groupCol)
	rows, err := db.QueryContext(ctx, q, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []UsageSeriesPoint{}
	for rows.Next() {
		var p UsageSeriesPoint
		if err := rows.Scan(&p.BucketStart, &p.Key, &p.InputTokens, &p.OutputTokens, &p.Calls, &p.Cost); err != nil {
			return nil, err
		}
		out = append(out, p)
	}
	return out, rows.Err()
}

// SessionMeta carries the device/network context recorded alongside a refresh
// token so the user can review and revoke their active sessions. CreatedAt is
// preserved across refresh rotation (0 means "now") so the "signed in" time
// survives; LastSeen is always stamped to now on each issue.
type SessionMeta struct {
	SessionID string
	IP        string
	UserAgent string
	Location  string
	CreatedAt int64
}

// LoginSessionAuthMode identifies which authentication state was proved before
// a new device session is inserted.
type LoginSessionAuthMode int

const (
	LoginSessionWithout2FA LoginSessionAuthMode = iota
	LoginSessionWithVerified2FA
	// LoginSessionWithPasskey marks a session whose proof was a WebAuthn
	// assertion. A passkey is a full authentication factor, so — like the
	// verified-2FA mode — it bypasses the TOTP gate, but instead of the TOTP
	// secret it is coupled to the user still having at least one registered
	// credential at session-insert time.
	LoginSessionWithPasskey
)

// SaveRefreshToken records a non-revoked refresh token for the user along with
// the device/network context in meta.
func SaveRefreshToken(ctx context.Context, db *sql.DB, jti, userID string, expiresAt time.Time, meta SessionMeta) error {
	return saveRefreshToken(ctx, db, jti, userID, expiresAt, meta)
}

// SaveRefreshTokenForLogin appends a device session only while the account and
// 2FA state still match what the login flow verified. Locking the user row in
// the same transaction prevents a password reset, ban, or 2FA change from
// racing a stale session into existence. Other device sessions stay active.
func SaveRefreshTokenForLogin(
	ctx context.Context,
	db *sql.DB,
	jti, userID string,
	expectedTokenVer int,
	authMode LoginSessionAuthMode,
	expectedTotpSecret string,
	expiresAt time.Time,
	meta SessionMeta,
) error {
	tx, err := db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if err := lockLoginSessionUser(
		ctx, tx, userID, expectedTokenVer, authMode, expectedTotpSecret,
	); err != nil {
		return err
	}
	if err := saveRefreshToken(ctx, tx, jti, userID, expiresAt, meta); err != nil {
		return err
	}
	return tx.Commit()
}

// SaveRefreshTokenForOAuthCallback makes the provider-generation check and the
// refresh-session insert one database transaction. This is the OAuth callback's
// session-issuance linearization point.
func SaveRefreshTokenForOAuthCallback(
	ctx context.Context,
	db *sql.DB,
	guard OAuthProviderCallbackGuard,
	jti, userID string,
	expectedTokenVer int,
	authMode LoginSessionAuthMode,
	expectedTotpSecret string,
	expiresAt time.Time,
	meta SessionMeta,
) error {
	if expectedTokenVer < 0 {
		return ErrOAuthLoginStateChanged
	}
	tx, err := db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	// The user lock is deliberately first so account-security writes and the
	// provider guard cannot interleave with session issuance.
	if err := lockLoginSessionUser(
		ctx, tx, userID, expectedTokenVer, authMode, expectedTotpSecret,
	); err != nil {
		if errors.Is(err, ErrLoginStateChanged) {
			return ErrOAuthLoginStateChanged
		}
		return err
	}
	if err := validateOAuthProviderCallbackGuardTx(ctx, tx, guard); err != nil {
		return err
	}
	if err := saveRefreshToken(ctx, tx, jti, userID, expiresAt, meta); err != nil {
		return err
	}
	return tx.Commit()
}

func lockLoginSessionUser(
	ctx context.Context,
	tx *sql.Tx,
	userID string,
	expectedTokenVer int,
	authMode LoginSessionAuthMode,
	expectedTotpSecret string,
) error {
	if expectedTokenVer < 0 {
		return ErrLoginStateChanged
	}
	var (
		locked sql.Result
		err    error
	)
	switch authMode {
	case LoginSessionWithout2FA:
		if expectedTotpSecret != "" {
			return ErrLoginStateChanged
		}
		locked, err = tx.ExecContext(ctx,
			`UPDATE users SET token_ver=token_ver
			 WHERE id=? AND status='active' AND token_ver=? AND totp_enabled=0`,
			userID, expectedTokenVer)
	case LoginSessionWithVerified2FA:
		if expectedTotpSecret == "" {
			return ErrLoginStateChanged
		}
		locked, err = tx.ExecContext(ctx,
			`UPDATE users SET token_ver=token_ver
			 WHERE id=? AND status='active' AND token_ver=?
			   AND totp_enabled=1 AND totp_secret=?`,
			userID, expectedTokenVer, expectedTotpSecret)
	case LoginSessionWithPasskey:
		if expectedTotpSecret != "" {
			return ErrLoginStateChanged
		}
		// The assertion was verified against a stored credential; still require
		// the user to own ≥1 passkey at insert time so a mid-flow "delete all"
		// (or admin reset) revokes the login like a password/TOTP change would.
		locked, err = tx.ExecContext(ctx,
			`UPDATE users SET token_ver=token_ver
			 WHERE id=? AND status='active' AND token_ver=?
			   AND EXISTS (SELECT 1 FROM passkeys pk WHERE pk.user_id=users.id)`,
			userID, expectedTokenVer)
	default:
		return ErrLoginStateChanged
	}
	if err != nil {
		return err
	}
	if n, err := locked.RowsAffected(); err != nil {
		return err
	} else if n != 1 {
		return ErrLoginStateChanged
	}
	return nil
}

func saveRefreshToken(
	ctx context.Context,
	ex RowExecer,
	jti, userID string,
	expiresAt time.Time,
	meta SessionMeta,
) error {
	now := time.Now().Unix()
	sessionID := strings.TrimSpace(meta.SessionID)
	if sessionID == "" {
		sessionID = jti
	}
	created := meta.CreatedAt
	if created == 0 {
		created = now
	}
	_, err := ex.ExecContext(ctx,
		`INSERT INTO refresh_tokens(jti, session_id, user_id, expires_at, revoked, created_at, user_agent, ip, location, last_seen)
		 VALUES(?, ?, ?, ?, 0, ?, ?, ?, ?, ?)`,
		jti, sessionID, userID, expiresAt.Unix(), created, meta.UserAgent, meta.IP, meta.Location, now)
	return err
}

// RevokeRefreshToken revokes the whole session family containing jti. It keeps
// the legacy signature for callers that only have a token JTI while preserving
// the same rotation-safe semantics as RevokeUserSession.
func RevokeRefreshToken(ctx context.Context, db *sql.DB, jti string) error {
	var userID string
	err := db.QueryRowContext(ctx,
		`SELECT user_id FROM refresh_tokens WHERE jti=?`, jti).Scan(&userID)
	if errors.Is(err, sql.ErrNoRows) {
		return nil
	}
	if err != nil {
		return err
	}
	_, err = RevokeUserSession(ctx, db, userID, jti)
	return err
}

// SessionInfo is the user-facing view of one active session (one non-revoked
// refresh token = one signed-in device).
type SessionInfo struct {
	ID        string `json:"id"` // stable session-family handle used to revoke
	IP        string `json:"ip"`
	UserAgent string `json:"user_agent"`
	Location  string `json:"location"`
	CreatedAt int64  `json:"created_at"`
	LastSeen  int64  `json:"last_seen"`
}

// ListUserSessions returns the user's active (non-revoked, unexpired) sessions,
// most-recently-active first.
func ListUserSessions(ctx context.Context, db *sql.DB, userID string) ([]SessionInfo, error) {
	// Tokens issued before this feature have last_seen=0; fall back to created_at
	// so they don't render as a 1970 timestamp until their next refresh.
	rows, err := db.QueryContext(ctx,
		`SELECT CASE WHEN trim(session_id)<>'' THEN session_id ELSE jti END,
		        ip, user_agent, location, created_at,
		        CASE WHEN last_seen > 0 THEN last_seen ELSE created_at END AS seen
		 FROM refresh_tokens
		 WHERE user_id=? AND revoked=0 AND expires_at > ?
		 ORDER BY seen DESC`, userID, time.Now().Unix())
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []SessionInfo{}
	for rows.Next() {
		var s SessionInfo
		if err := rows.Scan(&s.ID, &s.IP, &s.UserAgent, &s.Location, &s.CreatedAt, &s.LastSeen); err != nil {
			return nil, err
		}
		out = append(out, s)
	}
	return out, rows.Err()
}

// RevokeUserSession revokes one refresh token, scoped to its owner. Returns true
// when a matching active row was revoked.
func RevokeUserSession(ctx context.Context, db *sql.DB, userID, jti string) (bool, error) {
	tx, err := db.BeginTx(ctx, nil)
	if err != nil {
		return false, err
	}
	defer tx.Rollback()
	if err := lockRefreshSessionUser(ctx, tx, userID); err != nil {
		return false, err
	}
	sessionID, err := resolveRefreshSessionID(ctx, tx, userID, jti)
	if errors.Is(err, sql.ErrNoRows) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	res, err := tx.ExecContext(ctx,
		`UPDATE refresh_tokens SET revoked=1
		 WHERE user_id=? AND revoked=0
		   AND CASE WHEN trim(session_id)<>'' THEN session_id ELSE jti END=?`,
		userID, sessionID)
	if err != nil {
		return false, err
	}
	n, err := res.RowsAffected()
	if err != nil {
		return false, err
	}
	if err := tx.Commit(); err != nil {
		return false, err
	}
	return n > 0, nil
}

// RevokeOtherUserSessions revokes every active session for the user except the
// one identified by keepJTI (the caller's current session).
func RevokeOtherUserSessions(ctx context.Context, db *sql.DB, userID, keepJTI string) error {
	tx, err := db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if err := lockRefreshSessionUser(ctx, tx, userID); err != nil {
		return err
	}
	keepSessionID := ""
	if strings.TrimSpace(keepJTI) != "" {
		if keepSessionID, err = resolveRefreshSessionID(ctx, tx, userID, keepJTI); errors.Is(err, sql.ErrNoRows) {
			keepSessionID = ""
		} else if err != nil {
			return err
		}
	}
	if keepSessionID == "" {
		_, err = tx.ExecContext(ctx,
			`UPDATE refresh_tokens SET revoked=1 WHERE user_id=? AND revoked=0`, userID)
	} else {
		_, err = tx.ExecContext(ctx,
			`UPDATE refresh_tokens SET revoked=1
			 WHERE user_id=? AND revoked=0
			   AND CASE WHEN trim(session_id)<>'' THEN session_id ELSE jti END<>?`,
			userID, keepSessionID)
	}
	if err != nil {
		return err
	}
	return tx.Commit()
}

// RevokeAllUserSessions revokes every refresh-session family for a user while
// taking the same user-row lock as rotation. It is the safe primitive for
// account-wide sign-out paths that do not need to update another user column.
func RevokeAllUserSessions(ctx context.Context, db *sql.DB, userID string) error {
	tx, err := db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if err := lockRefreshSessionUser(ctx, tx, userID); err != nil {
		return err
	}
	if _, err := tx.ExecContext(ctx,
		`UPDATE refresh_tokens SET revoked=1 WHERE user_id=? AND revoked=0`, userID); err != nil {
		return err
	}
	return tx.Commit()
}

// ResolveUserSessionID maps a rotating refresh-token JTI to the stable handle
// returned by ListUserSessions.
func ResolveUserSessionID(ctx context.Context, db *sql.DB, userID, jti string) (string, error) {
	return resolveRefreshSessionID(ctx, db, userID, jti)
}

type refreshSessionQueryer interface {
	QueryRowContext(context.Context, string, ...any) *sql.Row
}

func resolveRefreshSessionID(ctx context.Context, q refreshSessionQueryer, userID, handle string) (string, error) {
	var sessionID string
	err := q.QueryRowContext(ctx,
		`SELECT CASE WHEN trim(session_id)<>'' THEN session_id ELSE jti END
		 FROM refresh_tokens
		 WHERE user_id=? AND (jti=? OR session_id=?)
		 ORDER BY revoked ASC, last_seen DESC
		 LIMIT 1`, userID, handle, handle).Scan(&sessionID)
	return sessionID, err
}

func lockRefreshSessionUser(ctx context.Context, tx *sql.Tx, userID string) error {
	res, err := tx.ExecContext(ctx,
		`UPDATE users SET token_ver=token_ver WHERE id=?`, userID)
	if err != nil {
		return err
	}
	n, err := res.RowsAffected()
	if err != nil {
		return err
	}
	if n != 1 {
		return ErrNotFound
	}
	return nil
}

// IsRefreshSessionValid returns true when any active, unexpired token belongs to
// the family identified by jti/session ID.
func IsRefreshSessionValid(ctx context.Context, db *sql.DB, userID, handle string) (bool, error) {
	var one int
	err := db.QueryRowContext(ctx,
		`SELECT CASE WHEN EXISTS (
			SELECT 1 FROM refresh_tokens
			WHERE user_id=? AND revoked=0 AND expires_at>?
			  AND CASE WHEN trim(session_id)<>'' THEN session_id ELSE jti END=?
		) THEN 1 ELSE 0 END`, userID, time.Now().Unix(), handle).Scan(&one)
	if err != nil {
		return false, err
	}
	return one == 1, nil
}

// Artifact is a file produced by a tool and attached to one message.
const (
	ArtifactSourcePythonExecute         = "python_execute"
	ArtifactSourceImageGenerate         = "image_generate"
	ArtifactSourceHostedImageGeneration = "image_generation"
)

type Artifact struct {
	ID          string `json:"id"`
	MessageID   string `json:"message_id"`
	Filename    string `json:"filename"`
	StoragePath string `json:"-"`
	MimeType    string `json:"mime_type"`
	SizeBytes   int64  `json:"size_bytes"`
	Source      string `json:"-"`
	CreatedAt   int64  `json:"created_at"`
}

// GetArtifact loads one artifact scoped to userID. An empty userID means "any
// owner" — for admin triage of another user's conversation (A12).
func GetArtifact(ctx context.Context, db *sql.DB, id, userID string) (*Artifact, error) {
	var a Artifact
	q := `SELECT a.id, a.message_id, a.filename, a.storage_path, a.mime_type, a.size_bytes, a.source, a.created_at
		 FROM artifacts a JOIN messages m ON m.id = a.message_id
		 JOIN conversations c ON c.id = m.conversation_id
		 WHERE a.id=?`
	args := []any{id}
	if userID != "" {
		q += ` AND ` + conversationResourceAccessPredicate("c")
		args = append(args, workspaceResourceAccessArgs(userID)...)
	}
	err := db.QueryRowContext(ctx, q, args...).Scan(
		&a.ID, &a.MessageID, &a.Filename, &a.StoragePath, &a.MimeType, &a.SizeBytes, &a.Source, &a.CreatedAt)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, ErrNotFound
	}
	if err != nil {
		return nil, err
	}
	return &a, nil
}

// FirstImageArtifactForMessage returns the deterministic primary generated
// image attached to one message, scoped to its conversation. It is used while
// walking a message parent chain so image editing follows the active branch
// rather than a conversation-global "last image" pointer.
func FirstImageArtifactForMessage(ctx context.Context, db *sql.DB, messageID, conversationID string) (*Artifact, error) {
	var a Artifact
	err := db.QueryRowContext(ctx,
		`SELECT a.id, a.message_id, a.filename, a.storage_path, a.mime_type, a.size_bytes, a.source, a.created_at
		 FROM artifacts a
		 JOIN messages m ON m.id=a.message_id
		 WHERE a.message_id=? AND m.conversation_id=? AND a.mime_type LIKE 'image/%'
		   AND COALESCE(a.source,'') IN ('', 'image_generate', 'image_generation')
		 ORDER BY CASE COALESCE(a.source,'')
		            WHEN 'image_generate' THEN 0
		            WHEN 'image_generation' THEN 1
		            ELSE 2
		          END,
		          a.created_at DESC, a.filename ASC, a.id ASC
		 LIMIT 1`, messageID, conversationID).Scan(
		&a.ID, &a.MessageID, &a.Filename, &a.StoragePath, &a.MimeType, &a.SizeBytes, &a.Source, &a.CreatedAt)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, ErrNotFound
	}
	if err != nil {
		return nil, err
	}
	return &a, nil
}

// ListImageArtifactsByConversation returns image artifacts (generated images)
// produced anywhere in a conversation, oldest first. Used to stage generated
// images into the sandbox so a follow-up python_execute can embed them
// (e.g. into a PPTX). Scoped to the personal owner or authoritative workspace
// access; a former workspace creator cannot stage retained artifacts.
func ListImageArtifactsByConversation(ctx context.Context, db *sql.DB, convID, userID string) ([]Artifact, error) {
	args := []any{convID}
	args = append(args, workspaceResourceAccessArgs(userID)...)
	rows, err := db.QueryContext(ctx,
		`SELECT a.id, a.message_id, a.filename, a.storage_path, a.mime_type, a.size_bytes, a.source, a.created_at
		 FROM artifacts a
		 JOIN messages m ON m.id = a.message_id
		 JOIN conversations c ON c.id = m.conversation_id
		 WHERE m.conversation_id=? AND `+conversationResourceAccessPredicate("c")+` AND a.mime_type LIKE 'image/%'
		 ORDER BY a.created_at ASC`, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Artifact{}
	for rows.Next() {
		var a Artifact
		if err := rows.Scan(&a.ID, &a.MessageID, &a.Filename, &a.StoragePath, &a.MimeType, &a.SizeBytes, &a.Source, &a.CreatedAt); err != nil {
			return nil, err
		}
		out = append(out, a)
	}
	return out, rows.Err()
}

// ListImageArtifactsByConversationBranch returns generated images produced by
// messages on the root-to-leaf path only. Artifacts from sibling branches must
// not be mounted into a later Python sandbox.
func ListImageArtifactsByConversationBranch(ctx context.Context, db *sql.DB, convID, userID, leafID string) ([]Artifact, error) {
	artifacts, err := ListImageArtifactsByConversation(ctx, db, convID, userID)
	if err != nil || len(artifacts) == 0 {
		return artifacts, err
	}
	messageIDs, _, _, err := conversationBranchIDs(ctx, db, convID, leafID)
	if err != nil {
		return nil, err
	}
	out := make([]Artifact, 0, len(artifacts))
	for _, artifact := range artifacts {
		if messageIDs[artifact.MessageID] {
			out = append(out, artifact)
		}
	}
	return out, nil
}

// CreateArtifact inserts a new artifact row for maintenance/import callers.
// User-triggered tool output must use CreateArtifactForUser.
func CreateArtifact(ctx context.Context, db *sql.DB, a Artifact) (*Artifact, error) {
	return createArtifact(ctx, db, a, "", "")
}

// CreateArtifactForUser serializes tool-output persistence against workspace
// revocation and verifies that the target message belongs to the expected
// conversation while the generating user still has access.
func CreateArtifactForUser(ctx context.Context, db *sql.DB, a Artifact, expectedConvID, userID string) (*Artifact, error) {
	if strings.TrimSpace(expectedConvID) == "" || strings.TrimSpace(userID) == "" || strings.TrimSpace(a.MessageID) == "" {
		return nil, ErrNotFound
	}
	return createArtifact(ctx, db, a, expectedConvID, userID)
}

func createArtifact(ctx context.Context, db *sql.DB, a Artifact, expectedConvID, userID string) (*Artifact, error) {
	if a.ID == "" {
		a.ID = genID("art")
	}
	if a.MimeType == "" {
		a.MimeType = "application/octet-stream"
	}
	createdAt := time.Now().Unix()
	if userID == "" {
		tx, err := db.BeginTx(ctx, nil)
		if err != nil {
			return nil, err
		}
		defer tx.Rollback() //nolint:errcheck
		_, err = tx.ExecContext(ctx,
			`INSERT INTO artifacts(id, message_id, filename, storage_path, mime_type, size_bytes, source, created_at) VALUES(?, ?, ?, ?, ?, ?, ?, ?)`,
			a.ID, a.MessageID, a.Filename, a.StoragePath, a.MimeType, a.SizeBytes, a.Source, createdAt)
		if err != nil {
			return nil, err
		}
		if err := commitStorageRecord(ctx, db, tx, "artifacts", a.ID, a.StoragePath); err != nil {
			return nil, err
		}
		a.CreatedAt = createdAt
		return &a, nil
	}

	tx, err := db.BeginTx(ctx, nil)
	if err != nil {
		return nil, err
	}
	defer func() { _ = tx.Rollback() }()
	var workspaceID, authorID, status string
	if err := tx.QueryRowContext(ctx,
		`SELECT COALESCE(c.workspace_id,''), COALESCE(m.author_id,''), m.status
		   FROM messages m JOIN conversations c ON c.id=m.conversation_id
		  WHERE m.id=? AND m.conversation_id=? AND m.role='assistant'`, a.MessageID, expectedConvID,
	).Scan(&workspaceID, &authorID, &status); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return nil, ErrNotFound
		}
		return nil, err
	}
	if authorID != userID {
		return nil, ErrNotFound
	}
	if status != "streaming" {
		return nil, ErrConversationAccessRevoked
	}
	if workspaceID != "" {
		if err := lockWorkspaceMembershipTx(ctx, tx, workspaceID); err != nil {
			return nil, err
		}
	}
	lockResult, err := tx.ExecContext(ctx, `UPDATE conversations SET id=id WHERE id=?`, expectedConvID)
	if err != nil {
		return nil, err
	}
	if n, rowsErr := lockResult.RowsAffected(); rowsErr != nil {
		return nil, rowsErr
	} else if n != 1 {
		return nil, ErrNotFound
	}
	accessArgs := []any{a.MessageID, expectedConvID, userID}
	accessArgs = append(accessArgs, conversationMemberMutationArgs(userID)...)
	var allowed int
	if err := tx.QueryRowContext(ctx,
		`SELECT 1
		   FROM messages m JOIN conversations c ON c.id=m.conversation_id
		  WHERE m.id=? AND m.conversation_id=? AND m.role='assistant'
		    AND COALESCE(m.author_id,'')=? AND m.status='streaming'
		    AND `+conversationMemberMutationPredicate("c"), accessArgs...,
	).Scan(&allowed); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return nil, ErrConversationAccessRevoked
		}
		return nil, err
	}
	if _, err := tx.ExecContext(ctx,
		`INSERT INTO artifacts(id, message_id, filename, storage_path, mime_type, size_bytes, source, created_at) VALUES(?, ?, ?, ?, ?, ?, ?, ?)`,
		a.ID, a.MessageID, a.Filename, a.StoragePath, a.MimeType, a.SizeBytes, a.Source, createdAt); err != nil {
		return nil, err
	}
	if err := commitStorageRecord(ctx, db, tx, "artifacts", a.ID, a.StoragePath); err != nil {
		return nil, err
	}
	a.CreatedAt = createdAt
	return &a, nil
}
