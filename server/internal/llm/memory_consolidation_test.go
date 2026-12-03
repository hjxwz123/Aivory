package llm

import (
	"context"
	"database/sql"
	"errors"
	"io"
	"log"
	"path/filepath"
	"strings"
	"sync"
	"testing"

	"aivory/server/internal/store"
)

// scriptedMemoryProvider answers memory extraction calls from a queue and the
// duplicate / conflict checks with "no duplicate" / "no verdict".
type scriptedMemoryProvider struct {
	mu       sync.Mutex
	extract  []string
	prompts  []string
	failNext bool
}

func (p *scriptedMemoryProvider) ID() string { return "openai" }

func (p *scriptedMemoryProvider) Stream(_ context.Context, req UnifiedChatRequest, _ ToolRunner, _ func(SseEvent)) (*UnifiedResult, error) {
	var prompt strings.Builder
	for _, message := range req.History {
		prompt.WriteString(renderBlocksAsText(message.Blocks))
	}
	p.mu.Lock()
	defer p.mu.Unlock()
	reply := `{"duplicate_of":""}`
	switch text := prompt.String(); {
	case strings.Contains(text, "--- new user messages"):
		if p.failNext {
			p.failNext = false
			return nil, errors.New("task model unavailable")
		}
		p.prompts = append(p.prompts, text)
		reply = "[]"
		if len(p.extract) > 0 {
			reply, p.extract = p.extract[0], p.extract[1:]
		}
	case strings.Contains(text, "Existing memories on the same slot"):
		reply = "{}"
	}
	return &UnifiedResult{Blocks: []UnifiedBlock{{Kind: "text", Text: reply}}, Usage: Usage{InputTokens: 1, OutputTokens: 1}}, nil
}

func (p *scriptedMemoryProvider) extractionPrompts() []string {
	p.mu.Lock()
	defer p.mu.Unlock()
	return append([]string(nil), p.prompts...)
}

func setupMemoryWorkerTest(t *testing.T, responses ...string) (*sql.DB, *MemoryWorker, *scriptedMemoryProvider) {
	t.Helper()
	ctx := context.Background()
	db, err := store.Open(filepath.Join(t.TempDir(), "memory-worker.db"))
	if err != nil {
		t.Fatalf("open: %v", err)
	}
	t.Cleanup(func() { _ = db.Close() })
	t.Cleanup(store.InvalidateConfig)
	if err := store.Migrate(db); err != nil {
		t.Fatalf("migrate: %v", err)
	}
	for _, statement := range []string{
		`INSERT INTO users(id,email,password_hash,role) VALUES('mu','mu@example.test','h','user')`,
		`INSERT INTO channels(id,name,type) VALUES('mch','Memory channel','openai')`,
		`INSERT INTO models(id,channel_id,kind,request_id,label,enabled) VALUES('mtask','mch','chat','mtask','Memory task',1)`,
		`INSERT INTO conversations(id,user_id,title,model_id) VALUES('mc','mu','Memory conversation','mtask')`,
	} {
		if _, err := db.ExecContext(ctx, statement); err != nil {
			t.Fatalf("fixture %q: %v", statement, err)
		}
	}
	if err := store.SetSetting(db, "task_model_id", "mtask"); err != nil {
		t.Fatal(err)
	}
	if err := store.SetSetting(db, "memory_enabled", true); err != nil {
		t.Fatal(err)
	}
	provider := &scriptedMemoryProvider{extract: responses}
	registry := NewRegistry(log.New(io.Discard, "", 0))
	registry.Register(provider)
	worker := NewMemoryWorker(db, NewTaskLLM(db, registry, log.New(io.Discard, "", 0)), log.New(io.Discard, "", 0))
	return db, worker, provider
}

func addMemoryTestMessage(t *testing.T, db *sql.DB, id, text string, createdAt int64) {
	t.Helper()
	blocks := `[{"kind":"text","text":"` + text + `"}]`
	if _, err := db.Exec(`INSERT INTO messages(id,conversation_id,role,blocks,status,author_id,created_at) VALUES(?,?,?,?,?,?,?)`,
		id, "mc", "user", blocks, "complete", "mu", createdAt); err != nil {
		t.Fatalf("insert message: %v", err)
	}
}

func memoriesByText(t *testing.T, db *sql.DB) map[string]store.Memory {
	t.Helper()
	all, err := store.ListMemories(context.Background(), db, "mu", "")
	if err != nil {
		t.Fatal(err)
	}
	out := make(map[string]store.Memory, len(all))
	for _, memory := range all {
		out[memory.MemoryText] = memory
	}
	return out
}

func newMessagesSection(prompt string) string {
	_, section, _ := strings.Cut(prompt, "--- new user messages")
	return section
}

func TestMemoryWorkerReadsEachMessageOnceAndUpdatesInsteadOfDuplicating(t *testing.T) {
	ctx := context.Background()
	db, worker, provider := setupMemoryWorkerTest(t,
		`[{"op":"add","memory_text":"喜欢喝茶","slot":"Drink","value":"茶","confidence":0.9},
		  {"op":"add","memory_text":"住在北京","slot":"city","value":"北京","confidence":0.9},
		  {"op":"add","memory_text":"喜欢喝茶。","slot":"beverage","value":"茶"}]`,
		`[{"op":"update","target":"m1","memory_text":"住在上海","slot":"city","value":"上海","confidence":0.9},
		  {"op":"add","memory_text":"住在上海","slot":"city","value":"上海"}]`,
	)
	addMemoryTestMessage(t, db, "msg-1", "我喜欢喝茶，住在北京", 100)
	if err := worker.Process(ctx, "mc"); err != nil {
		t.Fatal(err)
	}
	got := memoriesByText(t, db)
	if len(got) != 2 || got["喜欢喝茶"].Slot != "drink" || got["住在北京"].Status != store.MemoryStatusActive {
		t.Fatalf("first extraction = %+v, want two memories with a normalised slot", got)
	}

	// No new message: nothing is re-extracted.
	if err := worker.Process(ctx, "mc"); err != nil {
		t.Fatal(err)
	}
	if n := len(provider.extractionPrompts()); n != 1 {
		t.Fatalf("extraction calls = %d, want 1 (old messages must not be re-read)", n)
	}

	// The user deletes a memory; it must not come back from the old message.
	if err := store.DeleteMemory(ctx, db, got["喜欢喝茶"].ID, "mu"); err != nil {
		t.Fatal(err)
	}
	addMemoryTestMessage(t, db, "msg-2", "我搬到上海了", 200)
	if err := worker.Process(ctx, "mc"); err != nil {
		t.Fatal(err)
	}
	prompts := provider.extractionPrompts()
	if len(prompts) != 2 {
		t.Fatalf("extraction calls = %d, want 2", len(prompts))
	}
	second := prompts[1]
	if !strings.Contains(second, "m1 | city = 北京 | 住在北京") || !strings.Contains(second, "Current date: ") {
		t.Fatalf("saved memories were not offered to the extractor:\n%s", second)
	}
	fresh := newMessagesSection(second)
	if !strings.Contains(fresh, "我搬到上海了") || strings.Contains(fresh, "我喜欢喝茶") {
		t.Fatalf("new-message section should hold only the new turn:\n%s", fresh)
	}

	got = memoriesByText(t, db)
	if _, back := got["喜欢喝茶"]; back {
		t.Fatal("a deleted memory was re-created from an old message")
	}
	old, current := got["住在北京"], got["住在上海"]
	if old.Status != store.MemoryStatusStale || len(old.SupersededBy) != 1 || old.SupersededBy[0] != current.ID {
		t.Fatalf("old city not superseded: %+v", old)
	}
	if current.Status != store.MemoryStatusActive || len(current.Supersedes) != 1 || current.Supersedes[0] != old.ID {
		t.Fatalf("new city not active: %+v", current)
	}
	if len(got) != 2 {
		t.Fatalf("the add that repeated the update created a duplicate: %+v", got)
	}
	if len(current.SourceMessageIDs) != 1 || current.SourceMessageIDs[0] != "msg-2" {
		t.Fatalf("provenance = %v, want only the new message", current.SourceMessageIDs)
	}
}

func TestMemoryWorkerForgetsOnRequestAndIgnoresInventedTargets(t *testing.T) {
	ctx := context.Background()
	db, worker, _ := setupMemoryWorkerTest(t,
		`[{"op":"delete","target":"m1","forget":true},{"op":"delete","target":"m42"},{"op":"update","target":"m77","memory_text":"Has a dog","slot":"pet","value":"dog"}]`,
	)
	cat, err := store.CreateMemory(ctx, db, store.Memory{UserID: "mu", MemoryText: "Has a cat", Slot: "pet_cat", Value: "cat"})
	if err != nil {
		t.Fatal(err)
	}
	addMemoryTestMessage(t, db, "msg-forget", "Forget that I have a cat. I have a dog now.", 100)
	if err := worker.Process(ctx, "mc"); err != nil {
		t.Fatal(err)
	}
	if _, err := store.GetMemory(ctx, db, cat.ID, "mu"); !errors.Is(err, store.ErrNotFound) {
		t.Fatalf("forgotten memory still stored: %v", err)
	}
	got := memoriesByText(t, db)
	if len(got) != 1 || got["Has a dog"].Status != store.MemoryStatusActive {
		t.Fatalf("an update with an unknown target should be added as new: %+v", got)
	}
}

func TestMemoryWorkerRetriesAfterFailureAndRunsOncePerMessageConcurrently(t *testing.T) {
	ctx := context.Background()
	db, worker, provider := setupMemoryWorkerTest(t, `[{"op":"add","memory_text":"Prefers tea","slot":"drink","value":"tea"}]`)
	addMemoryTestMessage(t, db, "msg-tea", "I prefer tea", 100)

	provider.failNext = true
	if err := worker.Process(ctx, "mc"); err != nil {
		t.Fatal(err)
	}
	if cursor, _ := store.ConversationMemoryCursor(ctx, db, "mc"); cursor != 0 {
		t.Fatalf("a failed extraction kept the cursor at %d; the next turn would skip the message", cursor)
	}

	var wg sync.WaitGroup
	for range 3 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			_ = worker.Process(ctx, "mc")
		}()
	}
	wg.Wait()
	if n := len(provider.extractionPrompts()); n != 1 {
		t.Fatalf("concurrent jobs made %d extraction calls, want 1", n)
	}
	if got := memoriesByText(t, db); len(got) != 1 {
		t.Fatalf("concurrent jobs saved %d memories, want 1: %+v", len(got), got)
	}
	if cursor, _ := store.ConversationMemoryCursor(ctx, db, "mc"); cursor != 100 {
		t.Fatalf("cursor = %d, want 100", cursor)
	}
}

func TestMemoryWorkerRestatementConfirmsUnresolvedConflict(t *testing.T) {
	ctx := context.Background()
	db, worker, _ := setupMemoryWorkerTest(t, `[{"op":"add","memory_text":"Lives in Osaka","slot":"city","value":"Osaka"}]`)
	tokyo, _ := store.CreateMemory(ctx, db, store.Memory{UserID: "mu", MemoryText: "Lives in Tokyo", Slot: "city", Value: "Tokyo", Status: store.MemoryStatusUnknownCurrent})
	osaka, _ := store.CreateMemory(ctx, db, store.Memory{UserID: "mu", MemoryText: "Lives in Osaka.", Slot: "city", Value: "Osaka", Status: store.MemoryStatusUnknownCurrent})
	addMemoryTestMessage(t, db, "msg-osaka", "I live in Osaka", 100)
	if err := worker.Process(ctx, "mc"); err != nil {
		t.Fatal(err)
	}
	if m, _ := store.GetMemory(ctx, db, osaka.ID, "mu"); m.Status != store.MemoryStatusActive {
		t.Fatalf("restated memory status = %s, want ACTIVE", m.Status)
	}
	if m, _ := store.GetMemory(ctx, db, tokyo.ID, "mu"); m.Status != store.MemoryStatusStale {
		t.Fatalf("conflicting memory status = %s, want STALE", m.Status)
	}
	if got := memoriesByText(t, db); len(got) != 2 {
		t.Fatalf("restatement added a row: %+v", got)
	}
}
