package store

import (
	"context"
	"database/sql"
	"strings"
)

type workSessionContextKey struct{}
type workSessionMetadata struct{ ID, Title string }

// WithWorkSession attributes a task-model call to a desktop session. It must
// remain separate from conversation_id, which names server chat conversations.
func WithWorkSession(ctx context.Context, id, title string) context.Context {
	if !ValidWorkSessionKey(id) {
		id, title = "", ""
	}
	return context.WithValue(ctx, workSessionContextKey{}, workSessionMetadata{id, title})
}

// UpdateWorkSessionTitle also fills the first turn's rows after asynchronous
// title generation. Ownership is required on both tables, including failures.
func UpdateWorkSessionTitle(ctx context.Context, db *sql.DB, userID, id, title string) error {
	if !ValidWorkSessionKey(id) || strings.TrimSpace(title) == "" {
		return nil
	}
	tx, err := db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	for _, table := range []string{"usage_logs", "work_usage_logs"} {
		if _, err := tx.ExecContext(ctx, "UPDATE "+table+" SET work_session_title=? WHERE user_id=? AND work_session_id=?", title, userID, id); err != nil {
			return err
		}
	}
	return tx.Commit()
}
