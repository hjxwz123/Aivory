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
	provider := &workTitleUsageProvider{}
	registry := llm.NewRegistry(nil)
	registry.Register(provider)
	task := llm.NewTaskLLM(fx.deps.DB, registry, nil)
	fx.deps.Orchestrator = llm.NewOrchestrator(fx.deps.DB, registry, nil, nil, nil, nil, task, nil, nil)
	for key, model := range map[string]string{"title_model_id": "m_fast", "task_model_id": "m_plain"} {
		if err := store.SetSetting(fx.deps.DB, key, model); err != nil {
			t.Fatal(err)
		}
	}

	req := httptest.NewRequest(http.MethodPost, "/api/work/title", strings.NewReader(`{"text":"Summarize the plan","locale":"zh","session_id":"work-title-test","session_title":"Original task"}`))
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
	var linked string
	if err := fx.deps.DB.QueryRow(`SELECT work_session_id FROM usage_logs WHERE user_id=? AND purpose='task.title' ORDER BY id DESC LIMIT 1`, fx.user.ID).Scan(&linked); err != nil || linked != "work-title-test" {
		t.Fatalf("missing title task association: %q %v", linked, err)
	}
	var label string
	if err := fx.deps.DB.QueryRow(`SELECT work_session_title FROM usage_logs WHERE user_id=? AND purpose='task.title' ORDER BY id DESC LIMIT 1`, fx.user.ID).Scan(&label); err != nil || label != "edited answer" {
		t.Fatalf("missing generated task title: %q %v", label, err)
	}
	call := provider.requests[0]
	if call.Model.ID != "m_fast" || call.ConversationID != "" || call.UserID != fx.user.ID ||
		!strings.Contains(call.SystemPrompt, "简体中文") {
		t.Fatalf("unexpected title call: model=%s conversation=%s user=%s prompt=%q", call.Model.ID, call.ConversationID, call.UserID, call.SystemPrompt)
	}
}

type workTitleUsageProvider struct{ editAttachmentsProvider }

func (p *workTitleUsageProvider) Stream(ctx context.Context, req llm.UnifiedChatRequest, runner llm.ToolRunner, emit func(llm.SseEvent)) (*llm.UnifiedResult, error) {
	result, err := p.editAttachmentsProvider.Stream(ctx, req, runner, emit)
	if result != nil {
		result.Usage = llm.Usage{InputTokens: 10, OutputTokens: 5}
	}
	return result, err
}
