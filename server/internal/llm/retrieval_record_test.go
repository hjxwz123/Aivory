package llm

import (
	"context"
	"errors"
	"strings"
	"testing"

	"aivory/server/internal/rag"
)

func TestTurnRetrievalRecordsEveryPassageAndWhyNoneCame(t *testing.T) {
	long := strings.Repeat("评", retrievalSnippetRunes+50)
	found := newTurnRetrieval([]string{"kb1"}, "auto", rag.RouteDecision{Strategy: "retrieve", Queries: []string{"human evaluation"}},
		[]rag.Snippet{{Index: 1, Title: "summary.csv", Source: "kb", Snippet: "scores"}, {Index: 2, Title: "judgments.jsonl", Source: "kb", Snippet: long}}, nil, false)
	if found.Status != "found" || found.Scope != "knowledge_base" || len(found.Sources) != 2 || found.Queries[0] != "human evaluation" {
		t.Fatalf("found: %+v", found)
	}
	if got := []rune(found.Sources[1].Snippet); len(got) != retrievalSnippetRunes+1 || got[len(got)-1] != '…' {
		t.Fatalf("long passages are shortened, got %d runes", len(got))
	}
	for _, c := range []struct {
		name     string
		decision rag.RouteDecision
		err      error
		timedOut bool
		want     string
	}{
		{"router skipped", rag.RouteDecision{Strategy: "none"}, nil, false, "skipped"},
		{"nothing matched", rag.RouteDecision{Strategy: "retrieve"}, nil, false, "no_hit"},
		{"failed", rag.RouteDecision{}, errors.New("embedder down"), false, "error"},
		{"timed out", rag.RouteDecision{}, context.DeadlineExceeded, true, "timed_out"},
	} {
		record := newTurnRetrieval(nil, "auto", c.decision, nil, c.err, c.timedOut)
		if record.Status != c.want || record.Scope != "documents" || record.Sources == nil {
			t.Fatalf("%s: %+v", c.name, record)
		}
	}
}
