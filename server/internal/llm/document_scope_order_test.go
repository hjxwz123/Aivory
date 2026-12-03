package llm

import (
	"encoding/json"
	"reflect"
	"strings"
	"testing"

	"aivory/server/internal/store"
)

func TestOrderDocumentIDsByAttachmentFollowsBranchMessages(t *testing.T) {
	attachments := func(documentIDs ...string) json.RawMessage {
		list := make([]Attachment, 0, len(documentIDs))
		for _, id := range documentIDs {
			list = append(list, Attachment{ID: "file-" + id, DocumentID: id, Kind: "doc"})
		}
		raw, _ := json.Marshal(list)
		return raw
	}
	history := []store.Message{
		{ID: "m1", Role: "user", Attachments: attachments("doc-b", "doc-a")},
		{ID: "m2", Role: "assistant", Attachments: attachments("doc-x")},
		{ID: "m3", Role: "user", Attachments: json.RawMessage(`[]`)},
		{ID: "m4", Role: "user", Attachments: attachments("doc-c", "doc-deleted")},
	}
	// The store lists documents by creation time; doc-a and doc-b were uploaded
	// in the same second and tie. "legacy" has no message reference.
	got := orderDocumentIDsByAttachment(history, []string{"doc-a", "legacy", "doc-c", "doc-b"})
	want := []string{"legacy", "doc-b", "doc-a", "doc-c"}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("order = %v, want %v", got, want)
	}
	if got := orderDocumentIDsByAttachment(history, nil); len(got) != 0 {
		t.Fatalf("empty scope gained documents: %v", got)
	}
}

func TestMessagesBeforeExcludesTheCurrentTurn(t *testing.T) {
	history := []store.Message{{ID: "m1"}, {ID: "m2"}, {ID: "m3"}}
	if got := messagesBefore(history, "m3"); len(got) != 2 || got[1].ID != "m2" {
		t.Fatalf("messagesBefore = %+v", got)
	}
	if got := messagesBefore(history, "missing"); len(got) != 3 {
		t.Fatalf("unknown id should keep the history: %+v", got)
	}
}

func TestAttachedFileNoteNamesEveryNonImageAttachment(t *testing.T) {
	for _, tc := range []struct {
		file  store.File
		isPDF bool
		want  string
	}{
		{store.File{Filename: "plan.docx", Kind: "doc"}, false, `[Attached file "plan.docx".`},
		{store.File{Filename: "notes.md", Kind: "text"}, false, `[Attached file "notes.md".`},
		{store.File{Filename: "main.go", Kind: "code"}, false, `[Attached file "main.go".`},
		{store.File{Filename: "paper.pdf", Kind: "pdf"}, true, `[PDF attachment "paper.pdf".`},
		{store.File{Filename: "data.xlsx", Kind: "sheet"}, false, `[Attached file "data.xlsx".]`},
	} {
		got := attachedFileNote(&tc.file, tc.isPDF)
		if !strings.HasPrefix(got, tc.want) {
			t.Fatalf("%s note = %q, want prefix %q", tc.file.Filename, got, tc.want)
		}
	}
	if got := attachedFileNote(&store.File{Filename: "photo.png", Kind: "image"}, false); got != "" {
		t.Fatalf("image note = %q, want none", got)
	}
}
