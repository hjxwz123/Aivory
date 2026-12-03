package rag

import (
	"context"
	"reflect"
	"strings"
	"testing"

	"aivory/server/internal/store"
)

// promptRecordingRouter keeps the prompts the ordinary (JSON) router received.
type promptRecordingRouter struct {
	recordingRouter
	prompts []string
}

func (r *promptRecordingRouter) RunJSON(ctx context.Context, kind string, prompt string, out any, opts RouterOpts) error {
	r.prompts = append(r.prompts, prompt)
	return r.recordingRouter.RunJSON(ctx, kind, prompt, out, opts)
}

func TestDocumentRouterSeesRecentConversationOnFollowUps(t *testing.T) {
	store.InvalidateConfig()
	t.Cleanup(store.InvalidateConfig)
	ctx := context.Background()
	db := seedEmbeddedConversationDoc(t, ctx)
	defer db.Close()
	// Force the router: the document no longer fits the full-text fast path.
	if err := store.SetSetting(db, "rag_full_text_threshold", 1); err != nil {
		t.Fatal(err)
	}
	history := []string{"user: 总结一下这份合同", "assistant: 合同共五条，第二条规定了付款方式。"}

	ordinary := &promptRecordingRouter{recordingRouter: recordingRouter{decision: RouteDecision{Strategy: "none"}}}
	svc := New(db, nil, nil)
	svc.SetTaskLLM(ordinary)
	if _, _, err := svc.RouteAndRetrieveDocumentScope(ctx, "u1", "c1", nil, []string{"d1"}, nil, "那第二条呢", history, 8); err != nil {
		t.Fatal(err)
	}
	if len(ordinary.prompts) != 1 {
		t.Fatalf("router prompts = %d, want 1", len(ordinary.prompts))
	}
	prompt := ordinary.prompts[0]
	for _, want := range []string{"Recent conversation", history[0], history[1], "Latest user message:\n那第二条呢"} {
		if !strings.Contains(prompt, want) {
			t.Fatalf("router prompt is missing %q:\n%s", want, prompt)
		}
	}
	if strings.Index(prompt, history[1]) > strings.Index(prompt, "Latest user message") {
		t.Fatalf("recent conversation must precede the latest message:\n%s", prompt)
	}

	typed := &typedDocumentTestRouter{handled: true, decision: RouteDecision{Strategy: "none"}}
	svc.SetTaskLLM(typed)
	if _, _, err := svc.RouteAndRetrieveDocumentScope(ctx, "u1", "c1", nil, []string{"d1"}, nil, "那第二条呢", history, 8); err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(typed.input.RecentConversation, history) {
		t.Fatalf("typed router conversation = %q, want %q", typed.input.RecentConversation, history)
	}
}

func TestShortFollowUpRetrievesWithPreviousQuestion(t *testing.T) {
	history := []string{"user: 合同里的违约条款是什么", "assistant: 违约条款分三点……"}
	if got := followUpRetrievalQuery(history, "第二点呢", []string{"第二点呢"}); got != "合同里的违约条款是什么 第二点呢" {
		t.Fatalf("follow-up query = %q", got)
	}
	for name, tc := range map[string]struct {
		history []string
		text    string
		queries []string
	}{
		"router rewrote the query": {history, "第二点呢", []string{"违约条款 第二点"}},
		"long self-contained text": {history, strings.Repeat("请详细解释", 13), nil},
		"no earlier user turn":     {[]string{"assistant: 你好"}, "第二点呢", nil},
		"repeated question":        {[]string{"user: 第二点呢"}, "第二点呢", nil},
	} {
		if got := followUpRetrievalQuery(tc.history, tc.text, tc.queries); got != "" {
			t.Fatalf("%s: follow-up query = %q, want none", name, got)
		}
	}
	long := []string{"user: " + strings.Repeat("长", 300)}
	got := followUpRetrievalQuery(long, "第二点呢", nil)
	if !strings.HasSuffix(got, " 第二点呢") || len([]rune(got)) > iterativeMaxQueryRunes {
		t.Fatalf("bounded follow-up query = %q (%d runes)", got, len([]rune(got)))
	}

	// End to end: a router that cannot rewrite (decision model fallback) still
	// searches with the contextual query.
	store.InvalidateConfig()
	t.Cleanup(store.InvalidateConfig)
	ctx := context.Background()
	db := seedEmbeddedConversationDoc(t, ctx)
	defer db.Close()
	if err := store.SetSetting(db, "rag_full_text_threshold", 1); err != nil {
		t.Fatal(err)
	}
	svc := New(db, nil, nil)
	svc.SetTaskLLM(&typedDocumentTestRouter{handled: true, decision: RouteDecision{Strategy: "retrieve", Queries: []string{"第二点呢"}}})
	_, decision, err := svc.RouteAndRetrieveDocumentScope(ctx, "u1", "c1", nil, []string{"d1"}, nil, "第二点呢", history, 8)
	if err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(decision.Queries, []string{"第二点呢", "合同里的违约条款是什么 第二点呢"}) {
		t.Fatalf("retrieval queries = %q", decision.Queries)
	}
}

func TestNewAttachmentKeepsEarlierFileWhenRequestSpansFiles(t *testing.T) {
	for _, text := range []string{
		"这两个文件有什么区别",
		"和之前上传的那份对比一下",
		"compare it with the earlier file",
	} {
		t.Run(text, func(t *testing.T) {
			store.InvalidateConfig()
			t.Cleanup(store.InvalidateConfig)
			ctx := context.Background()
			db := seedEmbeddedConversationDoc(t, ctx)
			defer db.Close()
			if err := store.SetSetting(db, "rag_full_text_threshold", 10000); err != nil {
				t.Fatal(err)
			}
			for _, q := range []string{
				`INSERT INTO documents(id,conversation_id,filename,mime_type,size_bytes,status) VALUES('new-doc','c1','v2.txt','text/plain',10,'ready')`,
				`INSERT INTO chunks(id,document_id,conversation_id,seq,chunk_type,content,embedding_model) VALUES('new-chunk','new-doc','c1',0,'text','second version','')`,
			} {
				if _, err := db.ExecContext(ctx, q); err != nil {
					t.Fatal(err)
				}
			}
			svc := New(db, nil, nil)
			got, decision, err := svc.RouteAndRetrieveDocumentScope(ctx, "u1", "c1", nil, []string{"d1", "new-doc"}, []string{"new-doc"}, text, nil, 8)
			if err != nil {
				t.Fatal(err)
			}
			seen := map[string]bool{}
			for _, snippet := range got {
				seen[snippet.URL] = true
			}
			if decision.Strategy != "full_text" || !seen["doc://d1"] || !seen["doc://new-doc"] {
				t.Fatalf("decision=%+v snippets=%+v, want both files", decision, got)
			}
		})
	}
}

func TestDocumentScopeFollowsUploadAndAttachmentOrder(t *testing.T) {
	store.InvalidateConfig()
	t.Cleanup(store.InvalidateConfig)
	ctx := context.Background()
	db := seedEmbeddedConversationDoc(t, ctx)
	defer db.Close()
	if err := store.SetSetting(db, "rag_full_text_threshold", 10000); err != nil {
		t.Fatal(err)
	}
	// Ids sort opposite to upload time; d1 (seeded "now") is the newest.
	for _, q := range []string{
		`INSERT INTO documents(id,conversation_id,filename,mime_type,size_bytes,status,created_at) VALUES('z-doc','c1','first.txt','text/plain',10,'ready',100)`,
		`INSERT INTO documents(id,conversation_id,filename,mime_type,size_bytes,status,created_at) VALUES('a-doc','c1','second.txt','text/plain',10,'ready',200)`,
		`INSERT INTO chunks(id,document_id,conversation_id,seq,chunk_type,content,embedding_model) VALUES('z1','z-doc','c1',0,'text','first upload','')`,
		`INSERT INTO chunks(id,document_id,conversation_id,seq,chunk_type,content,embedding_model) VALUES('a1','a-doc','c1',0,'text','second upload','')`,
	} {
		if _, err := db.ExecContext(ctx, q); err != nil {
			t.Fatal(err)
		}
	}
	documentOrder := func(chunks []store.Chunk) []string {
		var out []string
		for _, chunk := range chunks {
			if len(out) == 0 || out[len(out)-1] != chunk.DocumentID {
				out = append(out, chunk.DocumentID)
			}
		}
		return out
	}
	scope, err := store.ListChunksInScope(ctx, db, nil, "c1")
	if err != nil {
		t.Fatal(err)
	}
	if got := documentOrder(scope); !reflect.DeepEqual(got, []string{"z-doc", "a-doc", "d1"}) {
		t.Fatalf("scope document order = %v, want upload order", got)
	}

	// The orchestrator lists documents in attachment order; that order wins.
	svc := New(db, nil, nil)
	got, decision, err := svc.RouteAndRetrieveDocumentScope(ctx, "u1", "c1", nil, []string{"a-doc", "d1", "z-doc"}, nil, "summarize", nil, 8)
	if err != nil || decision.Strategy != "full_text" {
		t.Fatalf("decision=%+v err=%v", decision, err)
	}
	var titles []string
	for _, snippet := range got {
		if len(titles) == 0 || titles[len(titles)-1] != snippet.Title {
			titles = append(titles, snippet.Title)
		}
	}
	if !reflect.DeepEqual(titles, []string{"second.txt", "f.txt", "first.txt"}) {
		t.Fatalf("injected file order = %v", titles)
	}
	for i, snippet := range got {
		if snippet.Index != i+1 {
			t.Fatalf("snippet labels not sequential: %+v", got)
		}
	}
}
