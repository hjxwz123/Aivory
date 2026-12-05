package api

import (
	"encoding/json"
	"net/http"
	"regexp"
	"strings"

	"aivory/server/internal/store"
)

const (
	workEndpointGemini = "models"
	workGeminiGenerate = "generateContent"
	workGeminiStream   = "streamGenerateContent"
)

var workGeminiID = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._-]*$`)

func validWorkGeminiID(id string, limit int) bool {
	return len(id) <= limit && !strings.Contains(id, "..") && workGeminiID.MatchString(id)
}

// The SDK uses the Gemini model name to choose the thinking and tool formats.
// Bindings are ordered by priority. Use the first native model ID if a channel
// provides one, and keep the public ID for routing and session history.
func workGeminiModel(model store.WorkModel) string {
	if model.API == store.WorkAPIGemini {
		for _, binding := range model.Channels {
			id := binding.UpstreamModel
			if id == "" {
				id = model.Model
			}
			if strings.HasPrefix(id, "gemini-") || strings.HasPrefix(id, "gemma-") || strings.HasPrefix(id, "gemma4-") {
				if id != model.Model {
					return id
				}
				break
			}
		}
	}
	return ""
}

func workGeminiOperation(r *http.Request) (model string, stream, ok bool) {
	model, action, found := strings.Cut(pathParam(r, "operation"), ":")
	if !found || !validWorkGeminiID(model, 128) {
		return "", false, false
	}
	switch action {
	case workGeminiGenerate:
		return model, false, r.URL.RawQuery == ""
	case workGeminiStream:
		return model, true, r.URL.RawQuery == "alt=sse"
	}
	return "", false, false
}

func workGeminiStatus(status int) string {
	switch status {
	case http.StatusUnauthorized:
		return "UNAUTHENTICATED"
	case http.StatusNotFound:
		return "NOT_FOUND"
	case http.StatusBadRequest, http.StatusRequestEntityTooLarge:
		return "INVALID_ARGUMENT"
	case http.StatusPaymentRequired, http.StatusTooManyRequests:
		return "RESOURCE_EXHAUSTED"
	case http.StatusServiceUnavailable, http.StatusBadGateway:
		return "UNAVAILABLE"
	default:
		return "INTERNAL"
	}
}

type workGeminiUsage struct {
	Prompt     *int `json:"promptTokenCount"`
	Cached     *int `json:"cachedContentTokenCount"`
	Candidates *int `json:"candidatesTokenCount"`
	Thoughts   *int `json:"thoughtsTokenCount"`
	ToolPrompt *int `json:"toolUsePromptTokenCount"`
}

func (m *workMeter) geminiEvent(data []byte) {
	var chunk struct {
		Error          json.RawMessage `json:"error"`
		PromptFeedback struct {
			BlockReason string `json:"blockReason"`
		} `json:"promptFeedback"`
		Usage      *workGeminiUsage `json:"usageMetadata"`
		Candidates []struct {
			FinishReason string `json:"finishReason"`
			Content      struct {
				Parts []struct {
					Text         string          `json:"text"`
					FunctionCall json.RawMessage `json:"functionCall"`
				} `json:"parts"`
			} `json:"content"`
		} `json:"candidates"`
	}
	if json.Unmarshal(data, &chunk) != nil {
		return
	}
	m.frameError(chunk.Error, false, "")
	if chunk.PromptFeedback.BlockReason != "" {
		m.finished = true
	}
	if usage := chunk.Usage; usage != nil {
		// SSE frames contain cumulative snapshots and can omit earlier fields.
		for _, count := range []struct {
			current **int
			next    *int
		}{
			{&m.gemini.Prompt, usage.Prompt}, {&m.gemini.Cached, usage.Cached},
			{&m.gemini.Candidates, usage.Candidates}, {&m.gemini.Thoughts, usage.Thoughts},
			{&m.gemini.ToolPrompt, usage.ToolPrompt},
		} {
			if count.next != nil {
				*count.current = count.next
				m.seen = true
			}
		}
		value := func(count *int) int {
			if count == nil {
				return 0
			}
			return max(*count, 0)
		}
		prompt := value(m.gemini.Prompt)
		cached := min(value(m.gemini.Cached), prompt)
		m.tokens = workTokens{
			Input: prompt - cached + value(m.gemini.ToolPrompt), Output: value(m.gemini.Candidates) + value(m.gemini.Thoughts),
			CacheRead: cached,
		}
	}
	for _, candidate := range chunk.Candidates {
		if candidate.FinishReason != "" {
			m.finished = true
		}
		for _, part := range candidate.Content.Parts {
			m.contentBytes += len(part.Text) + len(part.FunctionCall)
		}
	}
}
