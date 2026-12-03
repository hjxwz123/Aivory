package store

import (
	"context"
	"database/sql"
	"strings"
)

// PersonalUsageRecord is the user-facing view of one usage_logs row. It is a
// strict subset of AdminUsageRecord: no cost, tokens, channels or request
// diagnostics. usage_logs is the admin's diagnostic log and may be pruned at
// any time, so this list is a reference, not a ledger.
type PersonalUsageRecord struct {
	ID        int64  `json:"id"`
	CreatedAt int64  `json:"created_at"`
	Purpose   string `json:"purpose"`
	// ModelName is the model's display label, only for chat, image, speech and
	// AI PPT calls; empty for background calls and removed models.
	ModelName string `json:"model_name"`
	// ModelHidden is true when the model name is withheld on purpose.
	ModelHidden       bool   `json:"model_hidden,omitempty"`
	ConversationTitle string `json:"conversation_title"`
	// ConversationState is "" (normal / none), "private" or "deleted".
	ConversationState string  `json:"conversation_state,omitempty"`
	Credits           float64 `json:"credits"`
}

const personalUsageRecordsMaxPage = 50

// personalUsageVisibleModelPurposes are the calls where the user picked or
// directly experiences the model. Every other call (routing, titles, memory,
// moderation, retrieval, research, indexing, …) is a background step whose
// model is an administrator's internal choice, and new purposes default to
// hidden.
var personalUsageVisibleModelPurposes = map[string]bool{
	"chat":                true,
	"image":               true,
	"audio.transcription": true,
	AiPPTUsagePurpose:     true,
}

// PersonalUsageHidesModel reports whether a purpose's model name is withheld
// from the user's own call log.
func PersonalUsageHidesModel(purpose string) bool {
	return !personalUsageVisibleModelPurposes[purpose]
}

// personalUsageVisible keeps successful calls and any failed call that still
// moved credits, so a charge is never hidden while upstream noise is.
const personalUsageVisible = `u.user_id = ? AND (COALESCE(u.status,'ok') <> 'error' OR COALESCE(u.credits,0) > 0)`

// ListPersonalUsageRecords returns one page of the user's own calls, newest
// first, plus the number of retained rows.
func ListPersonalUsageRecords(ctx context.Context, db *sql.DB, userID string, limit, offset int) ([]PersonalUsageRecord, int, error) {
	if limit <= 0 || limit > personalUsageRecordsMaxPage {
		limit = personalUsageRecordsMaxPage
	}
	if offset < 0 {
		offset = 0
	}
	var total int
	if err := db.QueryRowContext(ctx, `SELECT COUNT(*) FROM usage_logs u WHERE `+personalUsageVisible, userID).Scan(&total); err != nil {
		return nil, 0, err
	}
	rows, err := db.QueryContext(ctx, `SELECT u.id, u.created_at, u.purpose, COALESCE(m.label,''),
	       CASE WHEN substr(COALESCE(u.message_id,''),1,8)='private_' THEN '' ELSE COALESCE(c.title,'') END,
	       CASE WHEN substr(COALESCE(u.message_id,''),1,8)='private_' THEN 'private'
	            WHEN u.conversation_id IS NOT NULL AND u.conversation_id <> '' AND c.id IS NULL THEN 'deleted'
	            ELSE '' END,
	       COALESCE(u.credits,0)
	  FROM usage_logs u
	  LEFT JOIN models m ON m.id = u.model_id
	  LEFT JOIN conversations c ON c.id = u.conversation_id
	 WHERE `+personalUsageVisible+`
	 ORDER BY u.created_at DESC, u.id DESC LIMIT ? OFFSET ?`, userID, limit, offset)
	if err != nil {
		return nil, 0, err
	}
	defer rows.Close()
	out := []PersonalUsageRecord{}
	for rows.Next() {
		var record PersonalUsageRecord
		if err := rows.Scan(&record.ID, &record.CreatedAt, &record.Purpose, &record.ModelName,
			&record.ConversationTitle, &record.ConversationState, &record.Credits); err != nil {
			return nil, 0, err
		}
		if PersonalUsageHidesModel(record.Purpose) {
			record.ModelName, record.ModelHidden = "", true
		}
		record.ConversationTitle = strings.TrimSpace(record.ConversationTitle)
		out = append(out, record)
	}
	return out, total, rows.Err()
}
