package store

import (
	"context"
	"database/sql"
	"errors"
	"time"
)

var ErrUploadCancelled = errors.New("upload cancelled")

// The receipt is written in the same transaction as files. An earlier cancel
// occupies the same unique slot, so even a proxy-buffered POST cannot resurrect it.
func CancelChatUpload(ctx context.Context, db *sql.DB, userID, convID, uploadID string) (path string, docs []string, err error) {
	tx, err := db.BeginTx(ctx, nil)
	if err != nil {
		return "", nil, err
	}
	defer tx.Rollback()
	now := time.Now().Unix()
	_, err = tx.ExecContext(ctx, `INSERT INTO chat_upload_attempts(user_id,upload_id,conversation_id,created_at) VALUES(?,?,?,?)
 ON CONFLICT(user_id,upload_id) DO UPDATE SET upload_id=excluded.upload_id`, userID, uploadID, convID, now)
	if err != nil {
		return "", nil, err
	}
	var id string
	var draft int
	err = tx.QueryRowContext(ctx, `SELECT file_id,draft FROM chat_upload_attempts WHERE user_id=? AND upload_id=? AND conversation_id=? AND created_at>=?`, userID, uploadID, convID, now-600).Scan(&id, &draft)
	if errors.Is(err, sql.ErrNoRows) || err == nil && id == "" {
		return "", nil, tx.Commit()
	}
	if err != nil {
		return "", nil, err
	}
	// The draft bit changes on send. A drawer upload starts committed, so
	// additionally keep it if any message has since referenced that file ID.
	if draft == 0 {
		var used int
		if err := tx.QueryRowContext(ctx, `SELECT CASE WHEN EXISTS (
      SELECT 1 FROM messages WHERE conversation_id=? AND attachments LIKE ?
   ) THEN 1 ELSE 0 END`, convID, "%"+id+"%").Scan(&used); err != nil {
			return "", nil, err
		}
		if used != 0 {
			return "", nil, tx.Commit()
		}
	}
	// Never remove a draft that has already been committed to a message.
	err = tx.QueryRowContext(ctx, `DELETE FROM files WHERE id=? AND user_id=? AND conversation_id=? AND draft=? RETURNING storage_path`, id, userID, convID, draft).Scan(&path)
	if errors.Is(err, sql.ErrNoRows) {
		return "", nil, tx.Commit()
	}
	if err != nil {
		return "", nil, err
	}
	// Limit cleanup to the upload's own conversation and automatic project copy.
	rows, err := tx.QueryContext(ctx, `DELETE FROM documents WHERE storage_path=? AND uploaded_by_user_id=? AND (conversation_id=? OR kb_id IN
 (SELECT p.kb_id FROM projects p JOIN conversations c ON c.project_id=p.id WHERE c.id=?)) RETURNING id`, path, userID, convID, convID)
	if err != nil {
		return "", nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var doc string
		if err := rows.Scan(&doc); err != nil {
			return "", nil, err
		}
		docs = append(docs, doc)
	}
	if err := rows.Err(); err != nil {
		return "", nil, err
	}
	return path, docs, tx.Commit()
}
