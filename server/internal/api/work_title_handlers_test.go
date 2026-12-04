package api

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"aivory/server/internal/llm"
	"aivory/server/internal/store"
)

func TestWorkTitleUsesConfiguredTitleModel(t *testing.T) {
	fx := seedImageCapabilityFixture(t)
	provider := &editAttachmentsProvider{}
	registry := llm.NewRegistry(nil)
	registry.Register(provider)
	task := llm.NewTaskLLM(fx.deps.DB, registry, nil)
	fx.deps.Orchestrator = llm.NewOrchestrator(fx.deps.DB, registry, nil, nil, nil, nil, task, nil, nil)
	for key, model := range map[string]string{"title_model_id": "m_fast", "task_model_id": "m_plain"} {
		if err := store.SetSetting(fx.deps.DB, key, model); err != nil {
			t.Fatal(err)
		}
	}

	req := httptest.NewRequest(http.MethodPost, "/api/work/title", strings.NewReader(`{"text":"Summarize the plan","locale":"zh"}`))
	req = req.WithContext(context.WithValue(req.Context(), userCtxKey{}, fx.user))
	rec := httptest.NewRecorder()
	workTitleHandler(fx.deps, rec, req)
	var result struct{ Title string }
	if rec.Code != http.StatusOK || json.Unmarshal(rec.Body.Bytes(), &result) != nil || result.Title != "edited answer" {
		t.Fatalf("status=%d body=%s", rec.Code, rec.Body.String())
	}
	if len(provider.requests) != 1 {
		t.Fatalf("provider calls = %d", len(provider.requests))
	}
	call := provider.requests[0]
	if call.Model.ID != "m_fast" || call.ConversationID != "" || call.UserID != fx.user.ID ||
		!strings.Contains(call.SystemPrompt, "简体中文") {
		t.Fatalf("unexpected title call: model=%s conversation=%s user=%s prompt=%q", call.Model.ID, call.ConversationID, call.UserID, call.SystemPrompt)
	}
}
