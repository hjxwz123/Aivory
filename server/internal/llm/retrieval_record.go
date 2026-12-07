package llm

import (
	"aivory/server/internal/rag"
)

// turnRetrieval is what retrieval found for one assistant turn. The answer's
// citations keep only what it cites (with an attached knowledge base, uncited
// passages are dropped), so this record is how an administrator sees every
// passage the model was given, and why a turn had none.
type turnRetrieval struct {
	Status   string            `json:"status"` // found | no_hit | skipped | error | timed_out
	Scope    string            `json:"scope"`  // knowledge_base | documents
	Mode     string            `json:"mode"`   // auto | inject
	Strategy string            `json:"strategy,omitempty"`
	Queries  []string          `json:"queries,omitempty"`
	KBIDs    []string          `json:"kb_ids,omitempty"`
	Sources  []retrievalSource `json:"sources"`
}

type retrievalSource struct {
	Index   int    `json:"index"`
	Title   string `json:"title"`
	Source  string `json:"source,omitempty"`
	URL     string `json:"url,omitempty"`
	Snippet string `json:"snippet,omitempty"`
}

// retrievalSnippetRunes bounds each stored passage: enough to recognise it.
const retrievalSnippetRunes = 600

func newTurnRetrieval(kbIDs []string, mode string, decision rag.RouteDecision, snippets []rag.Snippet, err error, timedOut bool) turnRetrieval {
	record := turnRetrieval{
		Status:   "no_hit",
		Scope:    "documents",
		Mode:     mode,
		Strategy: decision.Strategy,
		Queries:  decision.Queries,
		KBIDs:    kbIDs,
		Sources:  make([]retrievalSource, 0, len(snippets)),
	}
	if len(kbIDs) > 0 {
		record.Scope = "knowledge_base"
	}
	switch {
	case timedOut:
		record.Status = "timed_out"
	case err != nil:
		record.Status = "error"
	case len(snippets) > 0:
		record.Status = "found"
	case decision.Strategy == "none":
		record.Status = "skipped"
	}
	for _, snippet := range snippets {
		text := []rune(snippet.Snippet)
		if len(text) > retrievalSnippetRunes {
			text = append(text[:retrievalSnippetRunes], '…')
		}
		record.Sources = append(record.Sources, retrievalSource{
			Index: snippet.Index, Title: snippet.Title, Source: snippet.Source, URL: snippet.URL, Snippet: string(text),
		})
	}
	return record
}
