package api

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"testing"

	"aivory/server/internal/store"
)

func TestAdminConversationShowsItsContextAndRetrievals(t *testing.T) {
	db := openMigrated(t, filepath.Join(t.TempDir(), "admin-context.db"))
	t.Cleanup(func() { _ = db.Close() })
	mustExec(t, db, `INSERT INTO users(id,email,password_hash,role) VALUES('u1','u1@example.test','h','user')`)
	mustExec(t, db, `INSERT INTO channels(id,name,type) VALUES('ch1','Embedding','openai')`)
	mustExec(t, db, `INSERT INTO models(id,channel_id,kind,request_id,label,dim) VALUES('emb','ch1','embedding','emb','Embedding',3)`)
	mustExec(t, db, `INSERT INTO knowledge_bases(id,user_id,name,embedding_model_id,embedding_dim) VALUES('kb-data','u1','Evaluation data','emb',3),('kb-project','u1','Project library','emb',3)`)
	mustExec(t, db, `INSERT INTO projects(id,user_id,name,kb_id,instructions) VALUES('p1','u1','Paper','kb-project','Answer in English')`)
	mustExec(t, db, `INSERT INTO conversations(id,user_id,title,project_id,kb_ids,rag_mode) VALUES('c1','u1','Datasets','p1','["kb-data","kb-gone"]','inject')`)
	mustExec(t, db, `INSERT INTO documents(id,kb_id,filename,mime_type,status,size_bytes) VALUES('d-project','kb-project','summary.csv','text/csv','ready',10)`)
	mustExec(t, db, `INSERT INTO documents(id,conversation_id,filename,mime_type,status,size_bytes) VALUES('d-upload','c1','manual_pairwise_judgments.jsonl','application/json','ready',20)`)
	mustExec(t, db, `INSERT INTO messages(id,conversation_id,role) VALUES('m-user','c1','user')`)
	mustExec(t, db, `INSERT INTO messages(id,conversation_id,parent_id,role) VALUES('m-answer','c1','m-user','assistant')`)
	mustExec(t, db, `UPDATE conversations SET active_leaf_id='m-answer' WHERE id='c1'`)

	// What the orchestrator stores after retrieving, including a passage the answer did not cite.
	record := json.RawMessage(`{"status":"found","scope":"knowledge_base","mode":"inject","kb_ids":["kb-data"],"sources":[{"index":1,"title":"summary.csv","source":"kb"},{"index":2,"title":"manual_pairwise_judgments.jsonl","source":"kb"}]}`)
	if err := store.SaveMessageRetrieval(t.Context(), db, "m-answer", "c1", record); err != nil {
		t.Fatal(err)
	}

	d := Deps{DB: db}
	req := withPathParam(httptest.NewRequest(http.MethodGet, "/api/admin/conversations/c1/context", nil), "id", "c1")
	rec := httptest.NewRecorder()
	getConversationContextAdmin(d, rec, req)
	if rec.Code != 200 {
		t.Fatalf("context: %d %s", rec.Code, rec.Body)
	}
	var got adminConversationContext
	if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil {
		t.Fatal(err)
	}
	if got.RAGMode != "inject" || got.Project == nil || got.Project.Name != "Paper" || !got.Project.HasInstructions {
		t.Fatalf("project/mode: %+v", got)
	}
	if got.Project.DocumentCount != 1 || got.Project.Documents[0].Filename != "summary.csv" {
		t.Fatalf("project library: %+v", got.Project.Documents)
	}
	if len(got.KnowledgeBases) != 2 || got.KnowledgeBases[0].Name != "Evaluation data" || !got.KnowledgeBases[1].Missing {
		t.Fatalf("knowledge bases: %+v", got.KnowledgeBases)
	}
	if got.DocumentCount != 1 || got.Documents[0].Filename != "manual_pairwise_judgments.jsonl" {
		t.Fatalf("documents: %+v", got.Documents)
	}

	for _, mode := range []string{"", "tree"} {
		url := "/api/admin/conversations/c1/messages"
		if mode != "" {
			url += "?mode=" + mode
		}
		rec := httptest.NewRecorder()
		listConversationMessagesAdmin(d, rec, withPathParam(httptest.NewRequest(http.MethodGet, url, nil), "id", "c1"))
		var messages []struct {
			ID        string `json:"id"`
			Retrieval *struct {
				Status  string            `json:"status"`
				Sources []json.RawMessage `json:"sources"`
			} `json:"retrieval"`
		}
		if err := json.Unmarshal(rec.Body.Bytes(), &messages); err != nil || len(messages) != 2 {
			t.Fatalf("messages (%q): %v %s", mode, err, rec.Body)
		}
		if messages[0].Retrieval != nil || messages[1].Retrieval == nil || len(messages[1].Retrieval.Sources) != 2 || messages[1].Retrieval.Status != "found" {
			t.Fatalf("retrieval (%q): %+v", mode, messages)
		}
	}

	// The record goes with its message.
	mustExec(t, db, `PRAGMA foreign_keys=ON`)
	mustExec(t, db, `DELETE FROM messages WHERE id='m-answer'`)
	left, err := store.ListMessageRetrievals(t.Context(), db, "c1")
	if err != nil || len(left) != 0 {
		t.Fatalf("records after delete: %v %v", left, err)
	}
}
