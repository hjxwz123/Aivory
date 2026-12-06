package store

import (
	"context"
	"path/filepath"
	"testing"
)

func TestGeneratingConversationIDsSeesOnlyLiveAssistantReplies(t *testing.T) {
	db, err := Open(filepath.Join(t.TempDir(), "generating.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = db.Close() })
	if err := Migrate(db); err != nil {
		t.Fatal(err)
	}
	ctx := context.Background()
	for _, statement := range []string{
		`INSERT INTO users(id,email,password_hash) VALUES('u1','generating@example.test','h')`,
		`INSERT INTO conversations(id,user_id,title) VALUES('live','u1','Live'),('done','u1','Done'),('stale','u1','Stale'),('other','u1','Other')`,
		`INSERT INTO messages(id,conversation_id,role,status,created_at) VALUES('m1','live','user','complete',900)`,
		`INSERT INTO messages(id,conversation_id,parent_id,role,status,created_at) VALUES('m2','live','m1','assistant','streaming',1000)`,
		`INSERT INTO messages(id,conversation_id,role,status,created_at) VALUES('m3','done','assistant','complete',1000)`,
		// A crash left this placeholder behind long ago.
		`INSERT INTO messages(id,conversation_id,role,status,created_at) VALUES('m4','stale','assistant','streaming',10)`,
		`INSERT INTO messages(id,conversation_id,role,status,created_at) VALUES('m5','other','assistant','streaming',1000)`,
	} {
		if _, err := db.ExecContext(ctx, statement); err != nil {
			t.Fatalf("execute %q: %v", statement, err)
		}
	}

	got, err := GeneratingConversationIDs(ctx, db, []string{"live", "done", "stale"}, 500)
	if err != nil {
		t.Fatal(err)
	}
	if len(got) != 1 || !got["live"] {
		t.Fatalf("generating = %v, want only live (other was not asked about)", got)
	}
	if got, err := GeneratingConversationIDs(ctx, db, nil, 500); err != nil || len(got) != 0 {
		t.Fatalf("empty ids = %v, %v", got, err)
	}
}
