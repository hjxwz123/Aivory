package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"sort"
	"strings"
	"time"
	"unicode"
)

// Memory statuses (design.md §4.16). Live memories are shown to the model and
// take part in deduplication; STALE and HISTORICAL_ONLY rows are history.
const (
	MemoryStatusActive         = "ACTIVE"
	MemoryStatusQueryDependent = "QUERY_DEPENDENT"
	MemoryStatusUnknownCurrent = "UNKNOWN_CURRENT"
	MemoryStatusStale          = "STALE"
	MemoryStatusHistoricalOnly = "HISTORICAL_ONLY"
)

const liveMemoryStatusSQL = `('ACTIVE','QUERY_DEPENDENT','UNKNOWN_CURRENT')`

const memoryColumns = `id, user_id, memory_text, memory_type, slot, value, status, confidence, source_message_ids, supersedes, superseded_by, affected_domains, reason, COALESCE(valid_from, 0), COALESCE(valid_until, 0), created_at, updated_at`

// ErrInvalidMemoryStatus rejects a status outside the memory status model.
var ErrInvalidMemoryStatus = errors.New("invalid memory status")

// ValidMemoryStatus reports whether status belongs to the memory status model.
func ValidMemoryStatus(status string) bool {
	switch status {
	case MemoryStatusActive, MemoryStatusQueryDependent, MemoryStatusUnknownCurrent, MemoryStatusStale, MemoryStatusHistoricalOnly:
		return true
	}
	return false
}

// IsLiveMemoryStatus reports whether a memory with this status is current.
func IsLiveMemoryStatus(status string) bool {
	switch status {
	case MemoryStatusActive, MemoryStatusQueryDependent, MemoryStatusUnknownCurrent:
		return true
	}
	return false
}

// NormalizeMemoryText folds a memory sentence to a comparison key: case,
// full-width ASCII, whitespace and punctuation are ignored, so "Prefers tea."
// and "prefers tea" or "喜欢喝茶。" and "喜欢喝茶" compare equal.
func NormalizeMemoryText(text string) string {
	var b strings.Builder
	b.Grow(len(text))
	for _, r := range text {
		switch {
		case r == '　':
			continue
		case r >= '！' && r <= '～':
			r -= 0xFEE0
		}
		if unicode.IsSpace(r) || unicode.IsPunct(r) || unicode.IsSymbol(r) {
			continue
		}
		b.WriteRune(unicode.ToLower(r))
	}
	return b.String()
}

// NormalizeMemorySlot turns a slot key into lower snake_case so "Current City",
// "current-city" and "current_city" name the same slot.
func NormalizeMemorySlot(slot string) string {
	var b strings.Builder
	underscore := false
	for _, r := range strings.TrimSpace(slot) {
		if unicode.IsLetter(r) || unicode.IsNumber(r) {
			b.WriteRune(unicode.ToLower(r))
			underscore = false
			continue
		}
		if b.Len() > 0 && !underscore {
			b.WriteByte('_')
			underscore = true
		}
	}
	return strings.TrimSuffix(b.String(), "_")
}

// ListLiveMemories returns the user's current memories (ACTIVE,
// QUERY_DEPENDENT and UNKNOWN_CURRENT), most recently updated first.
func ListLiveMemories(ctx context.Context, db *sql.DB, userID string, limit int) ([]Memory, error) {
	q := `SELECT ` + memoryColumns + ` FROM memories WHERE user_id=? AND status IN ` + liveMemoryStatusSQL + ` ORDER BY updated_at DESC, created_at DESC`
	args := []any{userID}
	if limit > 0 {
		q += ` LIMIT ?`
		args = append(args, limit)
	}
	return queryMemories(ctx, db, q, args...)
}

func queryMemories(ctx context.Context, db *sql.DB, q string, args ...any) ([]Memory, error) {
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

// FindDuplicateMemory returns the live memory that already states text (same
// normalized sentence), or the one on the same slot with the same value.
func FindDuplicateMemory(memories []Memory, text, slot, value string) *Memory {
	key := NormalizeMemoryText(text)
	slot = NormalizeMemorySlot(slot)
	valueKey := NormalizeMemoryText(value)
	for i := range memories {
		m := &memories[i]
		if !IsLiveMemoryStatus(m.Status) {
			continue
		}
		if key != "" && NormalizeMemoryText(m.MemoryText) == key {
			return m
		}
		if slot != "" && valueKey != "" && NormalizeMemorySlot(m.Slot) == slot && NormalizeMemoryText(m.Value) == valueKey {
			return m
		}
	}
	return nil
}

// TouchMemory records that a memory was stated again. A restated uncertain
// memory resolves its conflict (see ResolveMemoryConflict).
func TouchMemory(ctx context.Context, db *sql.DB, m *Memory, confidence float64) error {
	if m.Status == MemoryStatusUnknownCurrent {
		return ResolveMemoryConflict(ctx, db, m.UserID, m.ID)
	}
	_, err := db.ExecContext(ctx,
		`UPDATE memories SET confidence=CASE WHEN confidence < ? THEN ? ELSE confidence END, updated_at=? WHERE id=? AND user_id=?`,
		confidence, confidence, time.Now().Unix(), m.ID, m.UserID)
	return err
}

// SaveExplicitMemory stores a memory the user asked for (the settings page or
// the save_memory tool). A memory that already says the same thing is
// refreshed instead of duplicated; the boolean reports that case.
func SaveExplicitMemory(ctx context.Context, db *sql.DB, m Memory) (*Memory, bool, error) {
	m.MemoryText = strings.TrimSpace(m.MemoryText)
	m.Slot = NormalizeMemorySlot(m.Slot)
	m.Value = strings.TrimSpace(m.Value)
	if m.MemoryText == "" {
		return nil, false, errors.New("memory_text required")
	}
	live, err := ListLiveMemories(ctx, db, m.UserID, 0)
	if err != nil {
		return nil, false, err
	}
	if existing := FindDuplicateMemory(live, m.MemoryText, m.Slot, m.Value); existing != nil {
		if err := TouchMemory(ctx, db, existing, m.Confidence); err != nil {
			return nil, false, err
		}
		refreshed, err := GetMemory(ctx, db, existing.ID, m.UserID)
		return refreshed, true, err
	}
	if m.Status == "" {
		m.Status = MemoryStatusActive
	}
	created, err := CreateMemory(ctx, db, m)
	return created, false, err
}

// MemoryPatch is a user edit; nil fields keep their stored value.
type MemoryPatch struct {
	MemoryText *string
	Slot       *string
	Value      *string
	Status     *string
	Reason     *string
}

// UpdateMemory applies a user edit. Slot and value change together with the
// text so later conflict checks compare against what the user actually wrote.
// Confirming an UNKNOWN_CURRENT memory resolves its conflict.
func UpdateMemory(ctx context.Context, db *sql.DB, id, userID string, patch MemoryPatch) (*Memory, error) {
	current, err := GetMemory(ctx, db, id, userID)
	if err != nil {
		return nil, err
	}
	next := *current
	if patch.MemoryText != nil {
		next.MemoryText = strings.TrimSpace(*patch.MemoryText)
		if next.MemoryText == "" {
			return nil, errors.New("memory_text required")
		}
	}
	if patch.Slot != nil {
		next.Slot = NormalizeMemorySlot(*patch.Slot)
	}
	if patch.Value != nil {
		next.Value = strings.TrimSpace(*patch.Value)
	}
	if patch.Status != nil && strings.TrimSpace(*patch.Status) != "" {
		next.Status = strings.ToUpper(strings.TrimSpace(*patch.Status))
		if !ValidMemoryStatus(next.Status) {
			return nil, ErrInvalidMemoryStatus
		}
	}
	if patch.Reason != nil {
		next.Reason = strings.TrimSpace(*patch.Reason)
	}
	if _, err := db.ExecContext(ctx,
		`UPDATE memories SET memory_text=?, slot=?, value=?, status=?, reason=?, updated_at=? WHERE id=? AND user_id=?`,
		next.MemoryText, next.Slot, next.Value, next.Status, next.Reason, time.Now().Unix(), id, userID); err != nil {
		return nil, err
	}
	if current.Status == MemoryStatusUnknownCurrent && next.Status == MemoryStatusActive {
		if err := ResolveMemoryConflict(ctx, db, userID, id); err != nil {
			return nil, err
		}
	}
	return GetMemory(ctx, db, id, userID)
}

// ResolveMemoryConflict makes id the current memory for its slot: it becomes
// ACTIVE and every other UNKNOWN_CURRENT memory on the same slot (the other
// side of the unresolved conflict) becomes STALE, superseded by id.
func ResolveMemoryConflict(ctx context.Context, db *sql.DB, userID, id string) error {
	winner, err := GetMemory(ctx, db, id, userID)
	if err != nil {
		return err
	}
	now := time.Now().Unix()
	if _, err := db.ExecContext(ctx, `UPDATE memories SET status='ACTIVE', updated_at=? WHERE id=? AND user_id=?`, now, id, userID); err != nil {
		return err
	}
	slot := NormalizeMemorySlot(winner.Slot)
	if slot == "" {
		return nil
	}
	rivals, err := queryMemories(ctx, db,
		`SELECT `+memoryColumns+` FROM memories WHERE user_id=? AND id<>? AND status='UNKNOWN_CURRENT'`, userID, id)
	if err != nil {
		return err
	}
	by, _ := json.Marshal([]string{id})
	for _, rival := range rivals {
		if NormalizeMemorySlot(rival.Slot) != slot {
			continue
		}
		if _, err := db.ExecContext(ctx,
			`UPDATE memories SET status='STALE', reason=?, superseded_by=?, updated_at=? WHERE id=? AND user_id=?`,
			"conflict resolved in favour of a newer statement", string(by), now, rival.ID, userID); err != nil {
			return err
		}
	}
	return nil
}

// ConversationMemoryCursor returns the creation time of the newest user message
// already processed for memory in the conversation.
func ConversationMemoryCursor(ctx context.Context, db *sql.DB, convID string) (int64, error) {
	var cursor int64
	err := db.QueryRowContext(ctx, `SELECT memory_extracted_until FROM conversations WHERE id=?`, convID).Scan(&cursor)
	return cursor, err
}

// ClaimConversationMemoryRange advances the cursor from `from` to `to` only if
// no other worker moved it first, so each message is extracted once even with
// several workers or replicas.
func ClaimConversationMemoryRange(ctx context.Context, db *sql.DB, convID string, from, to int64) (bool, error) {
	res, err := db.ExecContext(ctx,
		`UPDATE conversations SET memory_extracted_until=? WHERE id=? AND memory_extracted_until=?`, to, convID, from)
	if err != nil {
		return false, err
	}
	n, err := res.RowsAffected()
	return n == 1, err
}

// ReleaseConversationMemoryRange undoes a claim whose extraction failed, so the
// next turn retries those messages. A cursor another worker has since moved
// is left alone.
func ReleaseConversationMemoryRange(ctx context.Context, db *sql.DB, convID string, from, to int64) error {
	_, err := db.ExecContext(ctx,
		`UPDATE conversations SET memory_extracted_until=? WHERE id=? AND memory_extracted_until=?`, from, convID, to)
	return err
}

// MarkConversationMemoryCaughtUp treats every message already in the
// conversation as processed. Imported shares and forks copy messages the user
// did not write in this conversation; only new turns should become memories.
func MarkConversationMemoryCaughtUp(ctx context.Context, db *sql.DB, convID string) error {
	_, err := db.ExecContext(ctx,
		`UPDATE conversations SET memory_extracted_until=COALESCE((SELECT MAX(created_at) FROM messages WHERE conversation_id=?), 0) WHERE id=?`,
		convID, convID)
	return err
}

// sortMemoriesByCreation orders memories oldest first, so the rendered list
// stays stable when a memory is merely refreshed.
func sortMemoriesByCreation(memories []Memory) {
	sort.SliceStable(memories, func(i, j int) bool {
		if memories[i].CreatedAt != memories[j].CreatedAt {
			return memories[i].CreatedAt < memories[j].CreatedAt
		}
		return memories[i].ID < memories[j].ID
	})
}
