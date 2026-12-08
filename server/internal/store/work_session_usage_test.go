package store

import (
	"context"
	"path/filepath"
	"testing"
)

func TestWorkUsageTitlesAndOwnership(t *testing.T) {
	db, err := Open(filepath.Join(t.TempDir(), "work-usage.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	if err := Migrate(db); err != nil {
		t.Fatal(err)
	}
	// Running migration again must preserve the metadata.
	for _, user := range []string{"u1", "u2"} {
		exec(t, db, `INSERT INTO users(id,email,password_hash,role) VALUES(?,?, 'h','user')`, user, user+"@test.invalid")
		if err := InsertWorkUsage(context.Background(), db, WorkUsage{UserID: user, Model: "model", WorkSessionID: "same-session", WorkSessionTitle: "Original", Status: "ok"}); err != nil {
			t.Fatal(err)
		}
		ctx := WithWorkSession(context.Background(), "same-session", "Original")
		if err := LogUsage(ctx, db, UsageLog{UserID: user, ModelID: "title-model", Purpose: "task.title"}); err != nil {
			t.Fatal(err)
		}
	}
	if err := UpdateWorkSessionTitle(context.Background(), db, "u1", "same-session", "修复登录"); err != nil {
		t.Fatal(err)
	}
	if err := Migrate(db); err != nil {
		t.Fatal(err)
	}
	for _, user := range []string{"u1", "u2"} {
		want := "Original"
		if user == "u1" {
			want = "修复登录"
		}
		rows, _, err := ListWorkUsage(context.Background(), db, WorkUsageFilter{UserID: user, Query: want})
		if err != nil || len(rows) != 1 || rows[0].WorkSessionTitle != want {
			t.Fatalf("work usage user=%s rows=%+v err=%v", user, rows, err)
		}
		logs, err := AdminUsageRecords(context.Background(), db, UsageFilter{}, 50, 0)
		if err != nil {
			t.Fatal(err)
		}
		for _, row := range logs {
			if row.UserID == user && (row.WorkSessionID != "same-session" || row.WorkSessionTitle != want || row.ConversationDeleted) {
				t.Fatalf("task association: %+v", row)
			}
		}
	}
}

func TestReorderWorkModelsPersistsCatalog(t *testing.T) {
	db, err := Open(filepath.Join(t.TempDir(), "work-order.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	if err := Migrate(db); err != nil {
		t.Fatal(err)
	}
	ids := map[string]string{}
	for _, id := range []string{"a", "b", "c"} {
		created, err := CreateWorkModel(context.Background(), db, WorkModel{Model: id, Label: id, API: WorkAPIResponses, Enabled: true})
		if err != nil {
			t.Fatal(err)
		}
		ids[id] = created.ID
	}
	if err := ReorderWorkModels(context.Background(), db, []string{ids["c"], ids["a"], ids["b"]}); err != nil {
		t.Fatal(err)
	}
	for _, enabled := range []bool{false, true} {
		rows, err := ListWorkModels(context.Background(), db, enabled)
		if err != nil || len(rows) != 3 {
			t.Fatalf("list: %v %+v", err, rows)
		}
		for i, id := range []string{"c", "a", "b"} {
			if rows[i].Model != id || rows[i].SortOrder != i {
				t.Fatalf("order: %+v", rows)
			}
		}
	}
}
