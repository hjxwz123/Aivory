package store

import (
	"context"
	"path/filepath"
	"testing"
)

// TestRedeemCodeListShowsWhoRedeemedAndWhen covers the admin view: each code
// carries its latest redeemer and time, its history names every redeemer,
// and searching for a redeemer's email finds the codes that account used.
func TestRedeemCodeListShowsWhoRedeemedAndWhen(t *testing.T) {
	ctx := context.Background()
	db, err := Open(filepath.Join(t.TempDir(), "redeemers.db"))
	if err != nil {
		t.Fatalf("open: %v", err)
	}
	defer db.Close()
	if err := Migrate(db); err != nil {
		t.Fatalf("migrate: %v", err)
	}
	exec(t, db, `INSERT INTO user_groups(id, name, is_default) VALUES(?, 'Free', 1)`, DefaultGroupID)
	exec(t, db, `INSERT INTO users(id,email,password_hash,name,role,group_id) VALUES('u1','first@example.com','h','First','user','ug_free')`)
	exec(t, db, `INSERT INTO users(id,email,password_hash,name,role,group_id) VALUES('u2','second@example.com','h','Second','user','ug_free')`)

	shared, err := CreateRedeemCode(ctx, db, RedeemCode{Kind: RedeemKindCredits, Credits: 5, MaxUses: 3})
	if err != nil {
		t.Fatalf("create shared code: %v", err)
	}
	unused, err := CreateRedeemCode(ctx, db, RedeemCode{Kind: RedeemKindCredits, Credits: 5, MaxUses: 1})
	if err != nil {
		t.Fatalf("create unused code: %v", err)
	}
	for _, user := range []string{"u1", "u2"} {
		if _, _, err := RedeemCodeForUser(ctx, db, user, shared.Code, false); err != nil {
			t.Fatalf("redeem by %s: %v", user, err)
		}
	}
	// Both redemptions can land in the same second; pin distinct times.
	exec(t, db, `UPDATE redeem_redemptions SET granted_at=1000 WHERE user_id='u1'`)
	exec(t, db, `UPDATE redeem_redemptions SET granted_at=2000 WHERE user_id='u2'`)

	rows, err := ListRedeemCodes(ctx, db, RedeemCodeFilter{})
	if err != nil {
		t.Fatalf("list: %v", err)
	}
	byID := map[string]RedeemCode{}
	for _, row := range rows {
		byID[row.ID] = row
	}
	got := byID[shared.ID]
	if got.LastRedeemedAt != 2000 || got.LastRedeemedUserID != "u2" || got.LastRedeemedEmail != "second@example.com" || got.LastRedeemedName != "Second" {
		t.Fatalf("shared code latest redeemer = %+v", got)
	}
	if row := byID[unused.ID]; row.LastRedeemedAt != 0 || row.LastRedeemedEmail != "" {
		t.Fatalf("unused code has a redeemer: %+v", row)
	}

	history, err := ListRedemptionsForCode(ctx, db, shared.ID)
	if err != nil {
		t.Fatalf("history: %v", err)
	}
	if len(history) != 2 || history[0].UserEmail != "second@example.com" || history[1].UserEmail != "first@example.com" || history[1].UserName != "First" {
		t.Fatalf("history = %+v", history)
	}

	found, err := ListRedeemCodes(ctx, db, RedeemCodeFilter{Search: "FIRST@example"})
	if err != nil {
		t.Fatalf("search: %v", err)
	}
	if len(found) != 1 || found[0].ID != shared.ID {
		t.Fatalf("search by redeemer email = %+v", found)
	}
}
