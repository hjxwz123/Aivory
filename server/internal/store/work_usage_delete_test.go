package store

import (
	"context"
	"errors"
	"path/filepath"
	"testing"
)

// TestDeleteWorkUsageOneAndFiltered covers the admin call log's delete row and
// delete filtered actions for Work mode: the filter removes exactly the rows
// the listing shows, and a missing id reports ErrNotFound.
func TestDeleteWorkUsageOneAndFiltered(t *testing.T) {
	ctx := context.Background()
	db, err := Open(filepath.Join(t.TempDir(), "work-usage-delete.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	if err := Migrate(db); err != nil {
		t.Fatal(err)
	}
	exec(t, db, `INSERT INTO users(id,email,password_hash,role) VALUES('u1','alice@test.invalid','h','user')`)
	exec(t, db, `INSERT INTO users(id,email,password_hash,role) VALUES('u2','bob@test.invalid','h','user')`)
	insert := func(id, user, status string, createdAt int64) {
		t.Helper()
		if err := InsertWorkUsage(ctx, db, WorkUsage{ID: id, UserID: user, Model: "model", Status: status, CreatedAt: createdAt}); err != nil {
			t.Fatal(err)
		}
	}
	insert("wu_a_ok", "u1", "ok", 2000)
	insert("wu_a_err", "u1", "error", 2000)
	insert("wu_a_old", "u1", "error", 500)
	insert("wu_b_err", "u2", "error", 2000)

	if err := DeleteWorkUsage(ctx, db, "wu_a_ok"); err != nil {
		t.Fatalf("delete one: %v", err)
	}
	if err := DeleteWorkUsage(ctx, db, "wu_a_ok"); !errors.Is(err, ErrNotFound) {
		t.Fatalf("delete missing: err=%v, want ErrNotFound", err)
	}

	// Alice's errors since t=1000: only wu_a_err matches.
	filter := WorkUsageFilter{Query: "alice", Status: "error", From: 1000, Limit: 1, Offset: 5}
	n, err := DeleteWorkUsageByFilter(ctx, db, filter)
	if err != nil || n != 1 {
		t.Fatalf("delete filtered: n=%d err=%v, want 1", n, err)
	}
	rows, totals, err := ListWorkUsage(ctx, db, WorkUsageFilter{})
	if err != nil {
		t.Fatal(err)
	}
	got := map[string]bool{}
	for _, row := range rows {
		got[row.ID] = true
	}
	if totals.Requests != 2 || !got["wu_a_old"] || !got["wu_b_err"] {
		t.Fatalf("remaining rows = %v (total %d), want wu_a_old and wu_b_err", got, totals.Requests)
	}
}
