package store

import (
	"context"
	"path/filepath"
	"testing"
)

func TestPersonalUsageRecordsShowOnlyUserSafeFields(t *testing.T) {
	db, err := Open(filepath.Join(t.TempDir(), "personal-usage.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	if err := Migrate(db); err != nil {
		t.Fatal(err)
	}
	for _, statement := range []string{
		`INSERT INTO users(id,email,password_hash) VALUES('me','me@example.test','h'),('other','other@example.test','h')`,
		`INSERT INTO channels(id,name,type) VALUES('ch','Channel','openai')`,
		`INSERT INTO models(id,channel_id,kind,request_id,label,enabled) VALUES('chat-model','ch','chat','gpt-x','Chat Model',1),('route-model','ch','chat','route-x','Secret Router',1)`,
		`INSERT INTO conversations(id,user_id,title) VALUES('conv','me','Trip plan')`,
	} {
		exec(t, db, statement)
	}
	ctx := context.Background()
	logs := []UsageLog{
		{UserID: "me", ConversationID: "conv", ModelID: "chat-model", Purpose: "chat", Credits: 2.5},
		{UserID: "me", ConversationID: "conv", ModelID: "route-model", Purpose: "task.router", Credits: 0.1},
		{UserID: "me", ConversationID: "gone", ModelID: "chat-model", Purpose: "task.title"},
		{UserID: "me", MessageID: "private_1", ConversationID: "conv", ModelID: "chat-model", Purpose: "chat", Credits: 1},
		{UserID: "me", ConversationID: "conv", ModelID: "chat-model", Purpose: "chat", Status: "error", Error: "upstream"},
		{UserID: "me", ConversationID: "conv", ModelID: "chat-model", Purpose: "chat", Status: "error", Error: "late", Credits: 0.5},
		{UserID: "other", ConversationID: "conv", ModelID: "chat-model", Purpose: "chat", Credits: 9},
	}
	for _, purpose := range []string{"task.title", "task.memory_extract", "task.moderation", "task.tool_route",
		"task.compact", "task.downgrade", "task.rag_map_reduce", "task.research_plan", "task.vision_caption",
		"task.image_prompt", "verify", "embedding", "something.new"} {
		if !PersonalUsageHidesModel(purpose) {
			t.Fatalf("%s should hide its model", purpose)
		}
	}
	for _, purpose := range []string{"chat", "image", "audio.transcription", "ppt"} {
		if PersonalUsageHidesModel(purpose) {
			t.Fatalf("%s should show its model", purpose)
		}
	}
	for _, entry := range logs {
		if err := LogUsageAnalytics(ctx, db, entry); err != nil {
			t.Fatal(err)
		}
	}
	records, total, err := ListPersonalUsageRecords(ctx, db, "me", 10, 0)
	if err != nil {
		t.Fatal(err)
	}
	// The free failed call is upstream noise; the charged failed call stays.
	if total != 5 || len(records) != 5 {
		t.Fatalf("total=%d records=%d, want 5", total, len(records))
	}
	byCredits := map[float64]PersonalUsageRecord{}
	for _, record := range records {
		byCredits[record.Credits] = record
	}
	if chat := byCredits[2.5]; chat.ModelName != "Chat Model" || chat.ConversationTitle != "Trip plan" || chat.ConversationState != "" || chat.ModelHidden {
		t.Fatalf("chat row = %+v", chat)
	}
	if route := byCredits[0.1]; route.ModelName != "" || !route.ModelHidden || route.Purpose != "task.router" {
		t.Fatalf("routing model leaked: %+v", route)
	}
	if private := byCredits[1]; private.ConversationState != "private" || private.ConversationTitle != "" {
		t.Fatalf("private row = %+v", private)
	}
	if deleted := byCredits[0]; deleted.ConversationState != "deleted" || deleted.Purpose != "task.title" || deleted.ModelName != "" || !deleted.ModelHidden {
		t.Fatalf("deleted-conversation row = %+v", deleted)
	}
	if records[0].Credits != 0.5 {
		t.Fatalf("records not newest first: %+v", records[0])
	}
	page, total, err := ListPersonalUsageRecords(ctx, db, "me", 2, 4)
	if err != nil || total != 5 || len(page) != 1 {
		t.Fatalf("second page len=%d total=%d err=%v", len(page), total, err)
	}
}
