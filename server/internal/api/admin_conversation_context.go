package api

import (
	"encoding/json"
	"net/http"
	"strings"

	"aivory/server/internal/store"
)

// adminContextListCap bounds each list on the admin context panel.
const adminContextListCap = 200

// adminConversationContext is what a conversation's answers can draw on
// besides the visible messages: the project (instructions and library), the
// knowledge bases attached to it, and the files uploaded into it, on any
// branch. An administrator reading the thread sees where an answer's material
// came from.
type adminConversationContext struct {
	RAGMode        string                      `json:"rag_mode"`
	Project        *adminContextProject        `json:"project"`
	KnowledgeBases []adminContextKnowledgeBase `json:"knowledge_bases"`
	Documents      []adminContextDocument      `json:"documents"`
	DocumentCount  int                         `json:"document_count"`
	Files          []adminContextFile          `json:"files"`
	FileCount      int                         `json:"file_count"`
}

type adminContextProject struct {
	ID              string                 `json:"id"`
	Name            string                 `json:"name"`
	HasInstructions bool                   `json:"has_instructions"`
	Documents       []adminContextDocument `json:"documents"`
	DocumentCount   int                    `json:"document_count"`
}

type adminContextKnowledgeBase struct {
	ID            string `json:"id"`
	Name          string `json:"name"`
	DocumentCount int    `json:"document_count"`
	// Missing: the conversation still names a knowledge base that was deleted.
	Missing bool `json:"missing,omitempty"`
}

type adminContextDocument struct {
	ID        string `json:"id"`
	Filename  string `json:"filename"`
	Status    string `json:"status"`
	CreatedAt int64  `json:"created_at"`
}

type adminContextFile struct {
	ID        string `json:"id"`
	Filename  string `json:"filename"`
	MimeType  string `json:"mime_type"`
	SizeBytes int64  `json:"size_bytes"`
	Draft     bool   `json:"draft"`
	CreatedAt int64  `json:"created_at"`
}

func adminContextDocuments(docs []store.Document) ([]adminContextDocument, int) {
	out := make([]adminContextDocument, 0, min(len(docs), adminContextListCap))
	for _, doc := range docs {
		if len(out) == adminContextListCap {
			break
		}
		out = append(out, adminContextDocument{ID: doc.ID, Filename: doc.Filename, Status: doc.Status, CreatedAt: doc.CreatedAt})
	}
	return out, len(docs)
}

func conversationKBIDs(raw json.RawMessage) []string {
	var ids []string
	if len(raw) == 0 || json.Unmarshal(raw, &ids) != nil {
		return nil
	}
	out := ids[:0]
	seen := map[string]bool{}
	for _, id := range ids {
		if id = strings.TrimSpace(id); id != "" && !seen[id] {
			seen[id] = true
			out = append(out, id)
		}
	}
	return out
}

// getConversationContextAdmin: GET /api/admin/conversations/:id/context.
func getConversationContextAdmin(d Deps, w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	conv, err := store.GetConversationByID(ctx, d.DB, pathParam(r, "id"))
	if err != nil {
		writeError(w, 404, errNotFound)
		return
	}
	out := adminConversationContext{
		RAGMode:        store.NormalizeConversationRAGMode(conv.RAGMode),
		KnowledgeBases: []adminContextKnowledgeBase{},
		Documents:      []adminContextDocument{},
		Files:          []adminContextFile{},
	}
	if conv.ProjectID != "" {
		if project, err := store.GetAdminProject(ctx, d.DB, conv.ProjectID); err == nil {
			out.Project = &adminContextProject{ID: project.ID, Name: project.Name, HasInstructions: strings.TrimSpace(project.Instructions) != "", Documents: []adminContextDocument{}}
			if project.KBID != "" {
				docs, err := store.ListDocuments(ctx, d.DB, "kb", project.KBID)
				if err != nil {
					writeError(w, 500, err)
					return
				}
				out.Project.Documents, out.Project.DocumentCount = adminContextDocuments(docs)
			}
		}
	}
	for _, id := range conversationKBIDs(conv.KBIDs) {
		kb, err := store.GetAdminKnowledgeBase(ctx, d.DB, id)
		if err != nil {
			out.KnowledgeBases = append(out.KnowledgeBases, adminContextKnowledgeBase{ID: id, Missing: true})
			continue
		}
		out.KnowledgeBases = append(out.KnowledgeBases, adminContextKnowledgeBase{ID: kb.ID, Name: kb.Name, DocumentCount: kb.DocumentCount})
	}
	docs, err := store.ListDocuments(ctx, d.DB, "conversation", conv.ID)
	if err != nil {
		writeError(w, 500, err)
		return
	}
	out.Documents, out.DocumentCount = adminContextDocuments(docs)
	files, err := store.ListFilesByConversation(ctx, d.DB, conv.ID, conv.UserID)
	if err != nil {
		writeError(w, 500, err)
		return
	}
	out.FileCount = len(files)
	for _, file := range files {
		if len(out.Files) == adminContextListCap {
			break
		}
		name := file.Filename
		if file.RelPath != "" {
			name = file.RelPath
		}
		out.Files = append(out.Files, adminContextFile{ID: file.ID, Filename: name, MimeType: file.MimeType, SizeBytes: file.SizeBytes, Draft: file.Draft, CreatedAt: file.CreatedAt})
	}
	writeJSON(w, 200, out)
}

// withRetrievals adds each assistant turn's retrieval record (admin views only).
func withRetrievals(d Deps, r *http.Request, convID string, ems []enrichedMessage) []enrichedMessage {
	records, err := store.ListMessageRetrievals(r.Context(), d.DB, convID)
	if err != nil {
		if d.Logger != nil {
			d.Logger.Printf("admin conversation %s: retrieval records: %v", convID, err)
		}
		return ems
	}
	for i := range ems {
		if record, ok := records[ems[i].ID]; ok {
			ems[i].Retrieval = record
		}
	}
	return ems
}
