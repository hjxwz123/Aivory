package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"time"
)

// SaveMessageRetrieval records what retrieval found for an assistant turn.
// Answers cite only some of what was retrieved (and with an attached knowledge
// base only cited passages are kept in citations), so this is the one place an
// administrator can see every passage the model was given.
func SaveMessageRetrieval(ctx context.Context, db *sql.DB, messageID, conversationID string, data json.RawMessage) error {
	_, err := db.ExecContext(ctx, `INSERT INTO message_retrievals(message_id, conversation_id, data, created_at) VALUES(?,?,?,?)
		ON CONFLICT(message_id) DO UPDATE SET data=excluded.data, created_at=excluded.created_at`,
		messageID, conversationID, string(data), time.Now().Unix())
	return err
}

// ListMessageRetrievals returns a conversation's retrieval records by message id.
func ListMessageRetrievals(ctx context.Context, db *sql.DB, conversationID string) (map[string]json.RawMessage, error) {
	rows, err := db.QueryContext(ctx, `SELECT message_id, data FROM message_retrievals WHERE conversation_id=?`, conversationID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := map[string]json.RawMessage{}
	for rows.Next() {
		var id, data string
		if err := rows.Scan(&id, &data); err != nil {
			return nil, err
		}
		if json.Valid([]byte(data)) {
			out[id] = json.RawMessage(data)
		}
	}
	return out, rows.Err()
}
