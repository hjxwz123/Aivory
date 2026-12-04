package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"strings"
	"time"
)

const workShareTokenPrefix = "wsh_"

func IsWorkShareToken(token string) bool {
	return strings.HasPrefix(token, workShareTokenPrefix)
}

func CreateWorkShare(ctx context.Context, db *sql.DB, userID, sessionID, title string, snapshot []byte) (*Share, error) {
	allowed, err := conversationSharingAllowedForUser(ctx, db, userID)
	if err != nil {
		return nil, err
	}
	if !allowed {
		return nil, ErrNotFound
	}
	share := &Share{
		ID: workShareTokenPrefix + genToken(), UserID: userID, Title: title,
		Snapshot: json.RawMessage(snapshot), CreatedAt: time.Now().Unix(),
	}
	_, err = db.ExecContext(ctx, `
		INSERT INTO work_shares(id, user_id, session_id, title, snapshot, created_at)
		VALUES (?, ?, ?, ?, ?, ?)
		ON CONFLICT(user_id, session_id) DO UPDATE SET
		id=excluded.id, title=excluded.title, snapshot=excluded.snapshot, created_at=excluded.created_at`,
		share.ID, userID, sessionID, title, string(snapshot), share.CreatedAt)
	if err != nil {
		return nil, err
	}
	return share, nil
}

func GetWorkShareInfo(ctx context.Context, db *sql.DB, userID, sessionID string) (*Share, error) {
	s := &Share{}
	err := db.QueryRowContext(ctx, `SELECT id, created_at FROM work_shares WHERE user_id=? AND session_id=?`, userID, sessionID).
		Scan(&s.ID, &s.CreatedAt)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, ErrNotFound
	}
	return s, err
}

func DeleteWorkShare(ctx context.Context, db *sql.DB, userID, sessionID string) error {
	_, err := db.ExecContext(ctx, `DELETE FROM work_shares WHERE user_id=? AND session_id=?`, userID, sessionID)
	return err
}

// GetPublicConversationShare resolves the token for the public reader and clone.
// Chat's asset lookups continue to require a share of a stored chat conversation.
func GetPublicConversationShare(ctx context.Context, db *sql.DB, token string) (*Share, error) {
	if !IsWorkShareToken(token) {
		return GetShareByToken(ctx, db, token)
	}
	s := &Share{ID: token}
	var snapshot string
	err := db.QueryRowContext(ctx, `SELECT user_id, title, snapshot, created_at FROM work_shares WHERE id=?`, token).
		Scan(&s.UserID, &s.Title, &snapshot, &s.CreatedAt)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, ErrNotFound
	}
	if err != nil {
		return nil, err
	}
	allowed, err := conversationSharingAllowedForUser(ctx, db, s.UserID)
	if err != nil {
		return nil, err
	}
	if !allowed {
		return nil, ErrNotFound
	}
	s.Snapshot = json.RawMessage(snapshot)
	return s, nil
}
