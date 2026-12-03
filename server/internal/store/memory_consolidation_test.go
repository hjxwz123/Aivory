package store

import (
	"context"
	"database/sql"
	"errors"
	"path/filepath"
	"testing"
)

func openMemoryTestDB(t *testing.T) *sql.DB {
	t.Helper()
	db, err := Open(filepath.Join(t.TempDir(), "memory.db"))
	if err != nil {
		t.Fatalf("open: %v", err)
	}
	t.Cleanup(func() { _ = db.Close() })
	if err := Migrate(db); err != nil {
		t.Fatalf("migrate: %v", err)
	}
	exec(t, db, `INSERT INTO users(id,email,password_hash,role) VALUES('u1','u1@example.test','h','user'),('u2','u2@example.test','h','user')`)
	exec(t, db, `INSERT INTO conversations(id,user_id,title) VALUES('c1','u1','T')`)
	return db
}

func TestMemoryNormalisationIgnoresFormatting(t *testing.T) {
	for _, pair := range [][2]string{
		{"Prefers tea.", "prefers  TEA"},
		{"喜欢喝茶。", "喜欢 喝茶"},
		{"Ｌｉｖｅｓ ｉｎ Ｔｏｋｙｏ！", "lives in tokyo"},
		{"「素食者」", "素食者"},
	} {
		if NormalizeMemoryText(pair[0]) != NormalizeMemoryText(pair[1]) {
			t.Fatalf("%q and %q should normalise equally: %q vs %q", pair[0], pair[1], NormalizeMemoryText(pair[0]), NormalizeMemoryText(pair[1]))
		}
	}
	if NormalizeMemoryText("Prefers tea") == NormalizeMemoryText("Prefers coffee") {
		t.Fatal("different facts normalised equally")
	}
	for raw, want := range map[string]string{
		"Current City":  "current_city",
		"current-city":  "current_city",
		" current_city": "current_city",
		"语言":            "语言",
		"__":            "",
	} {
		if got := NormalizeMemorySlot(raw); got != want {
			t.Fatalf("NormalizeMemorySlot(%q) = %q, want %q", raw, got, want)
		}
	}
}

func TestSaveExplicitMemoryRefreshesInsteadOfDuplicating(t *testing.T) {
	ctx := context.Background()
	db := openMemoryTestDB(t)
	first, existed, err := SaveExplicitMemory(ctx, db, Memory{UserID: "u1", MemoryText: "Prefers tea.", Confidence: 0.7})
	if err != nil || existed {
		t.Fatalf("first save existed=%v err=%v", existed, err)
	}
	second, existed, err := SaveExplicitMemory(ctx, db, Memory{UserID: "u1", MemoryText: "prefers tea", Confidence: 0.95})
	if err != nil || !existed || second.ID != first.ID {
		t.Fatalf("restated save created a duplicate: existed=%v first=%s second=%+v err=%v", existed, first.ID, second, err)
	}
	if second.Confidence != 0.95 {
		t.Fatalf("explicit restatement should raise confidence, got %v", second.Confidence)
	}
	// Same slot and value with different wording is the same fact.
	if _, _, err := SaveExplicitMemory(ctx, db, Memory{UserID: "u1", MemoryText: "Lives in Tokyo", Slot: "Current City", Value: "Tokyo"}); err != nil {
		t.Fatal(err)
	}
	if _, existed, _ := SaveExplicitMemory(ctx, db, Memory{UserID: "u1", MemoryText: "Based in Tokyo", Slot: "current_city", Value: "tokyo"}); !existed {
		t.Fatal("same slot and value saved twice")
	}
	// Another user's identical memory is independent.
	if _, existed, _ := SaveExplicitMemory(ctx, db, Memory{UserID: "u2", MemoryText: "Prefers tea"}); existed {
		t.Fatal("deduplicated across users")
	}
	all, err := ListMemories(ctx, db, "u1", "")
	if err != nil || len(all) != 2 {
		t.Fatalf("u1 memories = %d (%v), want 2", len(all), err)
	}
	// A stale memory with the same text is history, not a duplicate.
	exec(t, db, `UPDATE memories SET status='STALE' WHERE id='`+first.ID+`'`)
	if _, existed, _ := SaveExplicitMemory(ctx, db, Memory{UserID: "u1", MemoryText: "Prefers tea"}); existed {
		t.Fatal("a stale memory blocked saving the fact again")
	}
}

func TestUpdateMemoryEditsSlotValueAndResolvesConflicts(t *testing.T) {
	ctx := context.Background()
	db := openMemoryTestDB(t)
	beijing, _ := CreateMemory(ctx, db, Memory{UserID: "u1", MemoryText: "Lives in Beijing", Slot: "city", Value: "Beijing", Status: MemoryStatusUnknownCurrent})
	shanghai, _ := CreateMemory(ctx, db, Memory{UserID: "u1", MemoryText: "Lives in Shanghai", Slot: "city", Value: "Shanghai", Status: MemoryStatusUnknownCurrent})
	job, _ := CreateMemory(ctx, db, Memory{UserID: "u1", MemoryText: "Works as a designer", Slot: "job", Value: "designer", Status: MemoryStatusUnknownCurrent})

	text, slot, value := "Lives in Shanghai, Pudong", "City", "Shanghai Pudong"
	status := "active"
	updated, err := UpdateMemory(ctx, db, shanghai.ID, "u1", MemoryPatch{MemoryText: &text, Slot: &slot, Value: &value, Status: &status})
	if err != nil {
		t.Fatal(err)
	}
	if updated.MemoryText != text || updated.Slot != "city" || updated.Value != value || updated.Status != MemoryStatusActive {
		t.Fatalf("edit not applied: %+v", updated)
	}
	loser, _ := GetMemory(ctx, db, beijing.ID, "u1")
	if loser.Status != MemoryStatusStale || len(loser.SupersededBy) != 1 || loser.SupersededBy[0] != shanghai.ID {
		t.Fatalf("conflicting memory not retired: %+v", loser)
	}
	other, _ := GetMemory(ctx, db, job.ID, "u1")
	if other.Status != MemoryStatusUnknownCurrent {
		t.Fatalf("a different slot was touched: %+v", other)
	}

	bad := "DELETED"
	if _, err := UpdateMemory(ctx, db, job.ID, "u1", MemoryPatch{Status: &bad}); !errors.Is(err, ErrInvalidMemoryStatus) {
		t.Fatalf("invalid status err = %v", err)
	}
	if _, err := UpdateMemory(ctx, db, job.ID, "u2", MemoryPatch{MemoryText: &text}); !errors.Is(err, ErrNotFound) {
		t.Fatalf("cross-user edit err = %v", err)
	}
}

func TestListMemoriesActiveShowsUnconfirmedInCreationOrder(t *testing.T) {
	ctx := context.Background()
	db := openMemoryTestDB(t)
	for _, q := range []string{
		`INSERT INTO memories(id,user_id,memory_text,status,created_at,updated_at) VALUES('m-new','u1','newest','ACTIVE',300,300)`,
		`INSERT INTO memories(id,user_id,memory_text,status,created_at,updated_at) VALUES('m-old','u1','oldest','ACTIVE',100,900)`,
		`INSERT INTO memories(id,user_id,memory_text,status,created_at,updated_at) VALUES('m-unsure','u1','unsure','UNKNOWN_CURRENT',200,200)`,
		`INSERT INTO memories(id,user_id,memory_text,status,created_at,updated_at) VALUES('m-stale','u1','stale','STALE',150,150)`,
	} {
		exec(t, db, q)
	}
	got, err := ListMemoriesActive(ctx, db, "u1")
	if err != nil {
		t.Fatal(err)
	}
	var ids []string
	for _, m := range got {
		ids = append(ids, m.ID)
	}
	if len(ids) != 3 || ids[0] != "m-old" || ids[1] != "m-unsure" || ids[2] != "m-new" {
		t.Fatalf("injected memories = %v, want [m-old m-unsure m-new]", ids)
	}
}

func TestConversationMemoryCursorClaimsEachRangeOnce(t *testing.T) {
	ctx := context.Background()
	db := openMemoryTestDB(t)
	if ok, err := ClaimConversationMemoryRange(ctx, db, "c1", 0, 100); err != nil || !ok {
		t.Fatalf("first claim ok=%v err=%v", ok, err)
	}
	if ok, _ := ClaimConversationMemoryRange(ctx, db, "c1", 0, 200); ok {
		t.Fatal("a second worker claimed an already claimed range")
	}
	if err := ReleaseConversationMemoryRange(ctx, db, "c1", 0, 100); err != nil {
		t.Fatal(err)
	}
	if cursor, _ := ConversationMemoryCursor(ctx, db, "c1"); cursor != 0 {
		t.Fatalf("released cursor = %d, want 0", cursor)
	}
	// A release after someone else moved the cursor is ignored.
	_, _ = ClaimConversationMemoryRange(ctx, db, "c1", 0, 300)
	_ = ReleaseConversationMemoryRange(ctx, db, "c1", 0, 100)
	if cursor, _ := ConversationMemoryCursor(ctx, db, "c1"); cursor != 300 {
		t.Fatalf("stale release moved the cursor to %d", cursor)
	}
	exec(t, db, `INSERT INTO messages(id,conversation_id,role,blocks,created_at) VALUES('msg1','c1','user','[]',500),('msg2','c1','assistant','[]',510)`)
	if err := MarkConversationMemoryCaughtUp(ctx, db, "c1"); err != nil {
		t.Fatal(err)
	}
	if cursor, _ := ConversationMemoryCursor(ctx, db, "c1"); cursor != 510 {
		t.Fatalf("caught-up cursor = %d, want 510", cursor)
	}
}
