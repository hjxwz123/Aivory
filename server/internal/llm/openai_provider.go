package llm

import (
	"bufio"
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net/http"
	"reflect"
	"sort"
	"strings"
	"time"

	"aivory/server/internal/envcfg"
)

// Env-overridable defaults (§ config-reference). Each falls back to the
// original hardcoded value when its AIVORY_* variable is unset.
var (
	toolResultSummaryTruncationOpenAI = 240
)

// SSE scanner buffer sizing — low-level transport plumbing, not a tunable in
// practice, so hardcoded rather than env-overridable (unlike the knobs above).
const (
	readOpenAIChatStreamBufInit = 64 * 1024
	readOpenAIChatStreamBufMax  = 1024 * 1024
	openAIResponsesTailTimeout  = 2 * time.Second
	openAIResponsesTailLimit    = 1 << 20
)

// OpenAIProvider supports both the Chat Completions ("chat") and Responses
// API ("responses") formats — the model's protocol decides at request
// time. When no api_key is set the implementation falls back to the mock
// provider so the orchestrator never errors mid-stream because of missing
// credentials.
type OpenAIProvider struct {
	logger *log.Logger
}

// ID returns "openai".
func (p *OpenAIProvider) ID() string { return "openai" }

// enforceOpenAIOutputTokenCap keeps a strict internal-task budget authoritative
// even when a model's admin extra_params still contains an output-limit alias
// for the other OpenAI API format. Chat Completions accepts max_tokens or the
// newer max_completion_tokens, while Responses uses max_output_tokens. Sending
// conflicting aliases can either be rejected upstream or let a larger alias win.
// Ordinary chat calls retain their configured parameters unchanged.
func enforceOpenAIOutputTokenCap(body map[string]any, req UnifiedChatRequest, responses bool) {
	if !req.StrictMaxOutputTokens || req.MaxOutputTokens <= 0 {
		return
	}
	if responses {
		delete(body, "max_tokens")
		delete(body, "max_completion_tokens")
		body["max_output_tokens"] = req.MaxOutputTokens
		return
	}

	delete(body, "max_output_tokens")
	if _, usesCompletionTokens := body["max_completion_tokens"]; usesCompletionTokens {
		delete(body, "max_tokens")
		body["max_completion_tokens"] = req.MaxOutputTokens
		return
	}
	body["max_tokens"] = req.MaxOutputTokens
}

// Stream runs one model turn against either OpenAI format.
func (p *OpenAIProvider) Stream(ctx context.Context, req UnifiedChatRequest, tools ToolRunner, onEvent func(SseEvent)) (*UnifiedResult, error) {
	ctx = contextWithSearchOnly(ctx, req.SearchOnly)
	if req.Model.APIKey == "" && req.Model.Fallback == nil {
		return nil, errors.New("this channel has no API key configured")
	}
	// A Responses-hosted image tool can continue editing one of its own generated
	// artifacts even when the administrator did not mark the mainline text model
	// as generally vision-capable. User uploads are still gated by the API layer.
	if !req.Model.Vision && !officialImageGenerationEnabled(req) {
		req.History = stripImageBlocks(req.History)
	}
	switch req.Model.APIFormat {
	case "responses":
		return p.streamResponses(ctx, req, tools, onEvent)
	default:
		return p.streamChat(ctx, req, tools, onEvent)
	}
}

func officialImageGenerationEnabled(req UnifiedChatRequest) bool {
	if !hostedToolsConfigured(req) {
		return false
	}
	body := MergeOfficialToolRequests(nil, req.OfficialToolRequests)
	return responsesRequestHasToolType(body, "image_generation")
}

// addMissingOpenAIChatReasoning repairs Chat Completions Raw written before
// reasoning fields were preserved. The canonical blocks retain each reasoning
// round for UI rendering, while Raw retains the assistant/tool message sequence.
// Aligning both lets old conversations continue without inventing reasoning for
// cross-provider history, whose Raw is deliberately absent.
func addMissingOpenAIChatReasoning(turns []map[string]any, blocks []UnifiedBlock) {
	assistantCount := 0
	for _, turn := range turns {
		if turn["role"] == "assistant" {
			assistantCount++
		}
	}
	if assistantCount == 0 {
		return
	}

	rounds := openAIChatReasoningRounds(blocks)
	for len(rounds) < assistantCount {
		rounds = append(rounds, "")
	}
	assistantIndex := 0
	for _, turn := range turns {
		if turn["role"] != "assistant" {
			continue
		}
		reasoning := ""
		if assistantIndex < len(rounds) {
			reasoning = rounds[assistantIndex]
		}
		assistantIndex++
		if reasoning == "" || openAIChatTurnHasReasoning(turn) {
			continue
		}
		turn["reasoning_content"] = reasoning
	}
}

func openAIChatTurnHasReasoning(turn map[string]any) bool {
	for _, field := range []string{"reasoning_content", "reasoning"} {
		if value, _ := turn[field].(string); value != "" {
			return true
		}
	}
	return false
}

// openAIChatReasoningRounds mirrors streamChat's canonical block order. A
// tool_call closes one assistant round; the next thinking/text block starts the
// post-tool round. Empty rounds are retained so multiple Raw assistant messages
// stay aligned even if only some of them emitted reasoning.
func openAIChatReasoningRounds(blocks []UnifiedBlock) []string {
	rounds := []string{}
	var current strings.Builder
	afterToolCall := false
	started := false
	for _, block := range blocks {
		switch block.Kind {
		case "thinking":
			if afterToolCall {
				afterToolCall = false
			}
			current.WriteString(block.Text)
			started = true
		case "text":
			if afterToolCall {
				afterToolCall = false
			}
			started = true
		case "tool_call":
			if !afterToolCall {
				rounds = append(rounds, current.String())
				current.Reset()
				afterToolCall = true
			}
			started = true
		}
	}
	if started && !afterToolCall {
		rounds = append(rounds, current.String())
	}
	return rounds
}

func (p *OpenAIProvider) streamChat(ctx context.Context, req UnifiedChatRequest, tools ToolRunner, onEvent func(SseEvent)) (*UnifiedResult, error) {
	// §4.13 prompt-mode: no native function calling — drive the text protocol.
	if req.ToolModePrompt {
		_, blocks, usage, cites, images, raw, err := RunPromptToolLoopWithRaw(
			ctx, req.SystemPrompt, req.History, req.Tools,
			p.promptRunOnce(req), tools, onEvent,
		)
		if err != nil {
			return promptToolErrorResult(ctx, blocks, raw, usage, cites, images, err)
		}
		return &UnifiedResult{Blocks: blocks, Raw: raw, StopReason: "end_turn", Usage: usage, Citations: cites, GeneratedImages: images}, nil
	}

	messages := []map[string]any{}
	if req.SystemPrompt != "" {
		messages = append(messages, map[string]any{"role": "system", "content": req.SystemPrompt})
	}
	for _, m := range req.History {
		if m.Role != "user" && m.Role != "assistant" {
			continue
		}
		// Same-vendor raw replay (§2.3-C).
		if m.Role == "assistant" && len(m.Raw) > 2 && !isPromptToolRawEnvelope(m.Raw) && (req.Model.Vision || !nativeRawContainsImage(m.Raw)) {
			var turns []map[string]any
			if err := json.Unmarshal(m.Raw, &turns); err == nil && len(turns) > 0 && turns[0]["role"] != nil {
				// Several OpenAI-compatible reasoning models require the assistant's
				// reasoning payload to be replayed verbatim on every subsequent Chat
				// Completions request. Rows written before reasoning replay support may
				// have the canonical thinking blocks but no wire field in Raw; repair
				// those turns without overwriting native fields that are already intact.
				addMissingOpenAIChatReasoning(turns, m.Blocks)
				messages = append(messages, turns...)
				continue
			}
		}
		text := renderBlocksAsText(m.Blocks)
		// Image attachments → multimodal content array (data URI form). Document
		// attachments are intentionally excluded: PDFs/DOCX/PPTX/etc. always enter
		// the model through the RAG text path, never native provider file blocks.
		imgParts := []map[string]any{}
		for _, b := range m.Blocks {
			// image_url parts are only valid on the user role: OpenAI's content-part
			// enum for system/assistant/tool accepts text only, so an image that rode
			// onto a non-user turn (share/fork history) triggers "unknown variant
			// `image_url`, expected `text`". Drop it here (defense in depth alongside
			// resolveAttachments' role gate).
			if req.Model.Vision && m.Role == "user" && b.Kind == "image" && b.Data != "" {
				imgParts = append(imgParts, map[string]any{
					"type":      "image_url",
					"image_url": map[string]any{"url": "data:" + b.MimeType + ";base64," + b.Data},
				})
			}
		}
		if len(imgParts) > 0 {
			content := make([]map[string]any, 0, len(imgParts)+1)
			if text != "" {
				content = append(content, map[string]any{"type": "text", "text": text})
			}
			content = append(content, imgParts...)
			messages = append(messages, map[string]any{"role": m.Role, "content": content})
		} else {
			messages = append(messages, map[string]any{"role": m.Role, "content": text})
		}
	}

	maxIter := envcfg.Int("AIVORY_LLM_MAX_ITER_2", 20)
	historyLen := len(messages)
	allText := strings.Builder{}
	allBlocks := []UnifiedBlock{}
	allCitations := []Citation{}
	usage := Usage{}
	var finalizationPending error
	if signal := toolFinalizationFromContext(ctx); signal != nil {
		finalizationPending = signal
	}

	for i := 0; i < maxIter || finalizationPending != nil; i++ {
		finalizing := finalizationPending != nil
		finalizationSignal := finalizationPending
		finalizationPending = nil
		roundModel := req.Model
		if finalizing {
			roundModel.Fallback = nil
		}
		requestMessages := messages
		if finalizing {
			requestMessages = append([]map[string]any{}, messages...)
			requestMessages = append(requestMessages, map[string]any{
				"role": "system", "content": toolFinalizationInstruction(finalizationSignal, ctx),
			})
		}
		body := map[string]any{
			"model":          req.Model.RequestID,
			"messages":       requestMessages,
			"stream":         true,
			"stream_options": map[string]any{"include_usage": true},
		}
		if req.MaxOutputTokens > 0 {
			body["max_tokens"] = req.MaxOutputTokens
		}
		nativeToolsEnabled := len(req.Tools) > 0 && !req.ToolModePrompt && !finalizing
		if nativeToolsEnabled {
			openAITools := []map[string]any{}
			for _, t := range req.Tools {
				openAITools = append(openAITools, map[string]any{
					"type": "function",
					"function": map[string]any{
						"name":        t.Name,
						"description": t.Description,
						"parameters":  json.RawMessage(t.InputSchema),
					},
				})
			}
			body["tools"] = openAITools
		}
		if req.ToolModePrompt {
			body["stop"] = []string{PromptToolStopSequence()}
		}
		body = MergeRequestParams(body, req.ExtraParams, req.ParamControls, req.ParamOverrides)
		body = StripToolFields(body, nativeToolsEnabled)
		if !finalizing {
			body = MergeOfficialToolRequests(body, req.OfficialToolRequests)
		}
		enforceOpenAIOutputTokenCap(body, req, false)
		enforcePrivateRequest(body, req, "openai")
		raw, _ := json.Marshal(body)
		var (
			text      string
			reasoning openAIChatReasoning
			calls     []openAIToolCall
			finish    string
			u         Usage
		)
		err := doProviderParsedRequest(ctx, roundModel, req.FallbackUsed, func(baseURL, apiKey string) (*http.Request, error) {
			hr, e := http.NewRequestWithContext(ctx, "POST", OpenAIBaseURL(baseURL)+"/chat/completions", bytes.NewReader(raw))
			if e != nil {
				return nil, e
			}
			hr.Header.Set("authorization", "Bearer "+apiKey)
			hr.Header.Set("content-type", "application/json")
			hr.Header.Set("accept", "text/event-stream")
			return hr, nil
		}, func(resp *http.Response, emit func(SseEvent)) error {
			text, reasoning, finish, u = "", openAIChatReasoning{}, "", Usage{}
			calls = nil
			if statusErr := requireProviderSuccess(resp, "openai"); statusErr != nil {
				return statusErr
			}
			var readErr error
			text, reasoning, calls, finish, u, readErr = readOpenAIChatStream(resp.Body, emit)
			// Bind usage before doProviderParsedRequest can retry this hidden task
			// against fallback credentials. The next attempt resets u.
			attachProviderRequestUsage(ctx, u)
			return readErr
		}, onEvent)
		if err != nil {
			partialBlocks := append([]UnifiedBlock{}, allBlocks...)
			if reasoning.Text != "" {
				partialBlocks = append(partialBlocks, UnifiedBlock{Kind: "thinking", Text: reasoning.Text})
			}
			if text != "" {
				partialBlocks = append(partialBlocks, UnifiedBlock{Kind: "text", Text: text})
			}
			for _, call := range calls {
				partialBlocks = append(partialBlocks, UnifiedBlock{
					Kind: "tool_call", ToolName: call.Name, ToolID: call.ID,
					Input: validPartialToolInput(call.Input),
				})
			}
			partialUsage := usage
			partialUsage.InputTokens += u.InputTokens
			partialUsage.OutputTokens += u.OutputTokens
			partialUsage.CacheReadTokens += u.CacheReadTokens
			partialUsage.CacheWriteTokens += u.CacheWriteTokens
			if finalizing && !errors.Is(err, context.Canceled) {
				err = toolFinalizationError(finalizationSignal, err)
			}
			// Stop button / kill: preserve what streamed so far (§6.2) instead of
			// blanking the message.
			if errors.Is(err, context.Canceled) || errors.Is(err, context.DeadlineExceeded) {
				raw, _ := json.Marshal(messages[historyLen:])
				return &UnifiedResult{Blocks: partialBlocks, Raw: raw, StopReason: "stopped", Usage: partialUsage, Citations: allCitations}, err
			}
			visible := providerVisibleOutputFromContext(ctx)
			if len(partialBlocks) > 0 || usageHasValue(partialUsage) || (visible != nil && visible.Load()) {
				raw, _ := json.Marshal(messages[historyLen:])
				return &UnifiedResult{Blocks: partialBlocks, Raw: raw, StopReason: "error", Usage: partialUsage, Citations: allCitations}, err
			}
			return nil, err
		}
		allText.WriteString(text)
		// Thinking precedes the round's text so the reasoning trace reads
		// think → answer/tool in order.
		if reasoning.Text != "" {
			allBlocks = append(allBlocks, UnifiedBlock{Kind: "thinking", Text: reasoning.Text})
		}
		if text != "" {
			allBlocks = append(allBlocks, UnifiedBlock{Kind: "text", Text: text})
		}
		usage.InputTokens += u.InputTokens
		usage.OutputTokens += u.OutputTokens
		usage.CacheReadTokens += u.CacheReadTokens
		usage.CacheWriteTokens += u.CacheWriteTokens
		if req.Private && len(calls) > 0 {
			return &UnifiedResult{Blocks: allBlocks, Usage: usage}, ErrPrivateTools
		}
		if finalizing {
			assistant := map[string]any{"role": "assistant", "content": text}
			if reasoning.Text != "" {
				assistant[reasoning.WireField()] = reasoning.Text
			}
			if text != "" || reasoning.Text != "" {
				messages = append(messages, assistant)
			}
			if len(calls) > 0 || strings.TrimSpace(text) == "" {
				raw, _ := json.Marshal(messages[historyLen:])
				return &UnifiedResult{
					Blocks: allBlocks, Raw: raw, StopReason: toolFinalizationStopReason(finalizationSignal),
					Usage: usage, Citations: allCitations,
				}, toolFinalizationError(finalizationSignal, errors.New("model did not return a tool-free final answer"))
			}
			raw, _ := json.Marshal(messages[historyLen:])
			if finish == "" {
				finish = "stop"
			}
			return &UnifiedResult{
				Blocks: allBlocks, Raw: raw, StopReason: finish,
				Usage: usage, Citations: allCitations,
			}, nil
		}

		assistant := map[string]any{"role": "assistant", "content": text}
		if reasoning.Text != "" {
			assistant[reasoning.WireField()] = reasoning.Text
		}
		if len(calls) > 0 {
			toolCalls := []map[string]any{}
			for _, c := range calls {
				toolCalls = append(toolCalls, map[string]any{
					"id":   c.ID,
					"type": "function",
					"function": map[string]any{
						"name":      c.Name,
						"arguments": string(c.Input),
					},
				})
			}
			assistant["tool_calls"] = toolCalls
		}
		messages = append(messages, assistant)

		if finish != "tool_calls" || len(calls) == 0 {
			raw, _ := json.Marshal(messages[historyLen:])
			return &UnifiedResult{
				Blocks:     allBlocks,
				Raw:        raw,
				StopReason: finish,
				Usage:      usage,
				Citations:  allCitations,
			}, nil
		}

		specs := make([]toolCallSpec, len(calls))
		for i, tc := range calls {
			specs[i] = toolCallSpec{ID: tc.ID, Name: tc.Name, Input: tc.Input}
		}
		results := runToolsConcurrent(ctx, tools, specs, onEvent)
		batchFinalizationErr := toolBatchFinalization(ctx, results)
		for i, tc := range calls {
			r := results[i]
			out := r.Output
			status := "complete"
			if r.Err != nil {
				status = "error"
				out = publicToolErrorOutput(r.Err, ctx)
			}
			allCitations = append(allCitations, r.Citations...)
			onEvent(SseEvent{Type: "tool_result", Name: tc.Name, ID: tc.ID, Summary: truncate(out, toolResultSummaryTruncationOpenAI), Status: status})
			allBlocks = append(allBlocks, UnifiedBlock{
				Kind: "tool_call", ToolName: tc.Name, ToolID: tc.ID,
				Input: tc.Input, Summary: truncate(out, toolResultSummaryTruncationOpenAI),
			})
			allBlocks = append(allBlocks, canonicalToolOutputBlock(tc.Name, tc.ID, out, status))
			messages = append(messages, map[string]any{
				"role":         "tool",
				"tool_call_id": tc.ID,
				"content":      out,
			})
		}
		if batchFinalizationErr != nil {
			finalizationPending = batchFinalizationErr
		} else if i+1 >= maxIter {
			finalizationPending = &ErrToolBudgetExceeded{Kind: "iterations", Limit: maxIter}
		}
	}
	raw, _ := json.Marshal(messages[historyLen:])
	return &UnifiedResult{
		Blocks:     allBlocks,
		Raw:        raw,
		StopReason: "max_iterations",
		Usage:      usage,
		Citations:  allCitations,
	}, nil
}

// promptRunOnce returns a PromptToolRunner performing ONE Chat Completions
// call (no native tools, stop on </tool_call>) for §4.13 prompt-mode.
func (p *OpenAIProvider) promptRunOnce(req UnifiedChatRequest) PromptToolRunner {
	return func(ctx context.Context, history []UnifiedMessage, system string) (PromptToolRound, error) {
		ctx = contextWithoutProviderVisibleOutput(ctx)
		roundModel := req.Model
		if isToolBudgetFinalization(ctx) {
			roundModel.Fallback = nil
		}
		messages := []map[string]any{}
		if system != "" {
			messages = append(messages, map[string]any{"role": "system", "content": system})
		}
		for _, m := range history {
			if m.Role != "user" && m.Role != "assistant" {
				continue
			}
			text := strings.Builder{}
			imageParts := []map[string]any{}
			for _, b := range m.Blocks {
				if b.Kind == "text" {
					text.WriteString(b.Text)
					text.WriteString("\n")
				}
				if req.Model.Vision && m.Role == "user" && b.Kind == "image" && b.Data != "" {
					imageParts = append(imageParts, map[string]any{
						"type":      "image_url",
						"image_url": map[string]any{"url": "data:" + b.MimeType + ";base64," + b.Data},
					})
				}
			}
			messageText := strings.TrimRight(text.String(), "\n")
			if len(imageParts) > 0 {
				content := make([]map[string]any, 0, len(imageParts)+1)
				if messageText != "" {
					content = append(content, map[string]any{"type": "text", "text": messageText})
				}
				content = append(content, imageParts...)
				messages = append(messages, map[string]any{"role": m.Role, "content": content})
				continue
			}
			messages = append(messages, map[string]any{"role": m.Role, "content": messageText})
		}
		body := map[string]any{
			"model":          req.Model.RequestID,
			"messages":       messages,
			"stream":         true,
			"stream_options": map[string]any{"include_usage": true},
			"stop":           []string{PromptToolStopSequence()},
		}
		if req.MaxOutputTokens > 0 {
			body["max_tokens"] = req.MaxOutputTokens
		}
		body = MergeRequestParams(body, req.ExtraParams, req.ParamControls, req.ParamOverrides)
		body = StripToolFields(body, false)
		if !isToolBudgetFinalization(ctx) {
			body = MergeOfficialToolRequests(body, req.OfficialToolRequests)
		}
		enforceOpenAIOutputTokenCap(body, req, false)
		enforcePrivateRequest(body, req, "openai")
		raw, _ := json.Marshal(body)
		var (
			text string
			u    Usage
		)
		err := doProviderParsedRequest(ctx, roundModel, req.FallbackUsed, func(baseURL, apiKey string) (*http.Request, error) {
			hr, e := http.NewRequestWithContext(ctx, "POST", OpenAIBaseURL(baseURL)+"/chat/completions", bytes.NewReader(raw))
			if e != nil {
				return nil, e
			}
			hr.Header.Set("authorization", "Bearer "+apiKey)
			hr.Header.Set("content-type", "application/json")
			hr.Header.Set("accept", "text/event-stream")
			return hr, nil
		}, func(resp *http.Response, emit func(SseEvent)) error {
			text, u = "", Usage{}
			if statusErr := requireProviderSuccess(resp, "openai"); statusErr != nil {
				return statusErr
			}
			var readErr error
			text, _, _, _, u, readErr = readOpenAIChatStream(resp.Body, emit)
			return readErr
		}, func(SseEvent) {})
		return PromptToolRound{Text: text, Usage: u}, err
	}
}

// promptResponsesRunOnce performs one Responses-format round for a model whose
// local Functions use the text protocol. Hosted tools remain in the upstream
// request and execute provider-side; local Function declarations are withheld so
// only RunPromptToolLoop can dispatch them through the application registry.
func (p *OpenAIProvider) promptResponsesRunOnce(req UnifiedChatRequest) PromptToolRunner {
	return func(ctx context.Context, history []UnifiedMessage, system string) (PromptToolRound, error) {
		ctx = contextWithoutProviderVisibleOutput(ctx)
		round := req
		round.SystemPrompt = system
		round.History = history
		round.Tools = nil
		round.ToolModePrompt = false
		if isToolBudgetFinalization(ctx) {
			round.OfficialToolNames = nil
			round.OfficialToolRequests = nil
		}
		result, err := p.streamResponses(
			ctx,
			round,
			toolDefAllowlistRunner{allowed: map[string]bool{}},
			func(SseEvent) {},
		)
		if result == nil {
			return PromptToolRound{}, err
		}
		return PromptToolRound{
			Text: promptRoundText(result.Blocks), Blocks: result.Blocks, Usage: result.Usage,
			Citations: result.Citations, GeneratedImages: result.GeneratedImages,
			Raw:                  result.Raw,
			UsageAlreadyAttached: true,
		}, err
	}
}

type openAIToolCall struct {
	ID    string
	Name  string
	Input json.RawMessage
}

// hostedToolCall records an OpenAI-hosted tool round (web_search etc.) the model
// ran server-side, so we can persist it as a tool_call block (§2.3-B).
type hostedToolCall struct {
	ID, Name, Summary, Status string
	// ImageBase64 is populated for OpenAI-hosted image_generation calls. It is
	// deliberately kept out of outputItems/Raw and decoded only when building the
	// UnifiedResult, preventing a generated image from being duplicated in SQL.
	ImageBase64       string
	ImagePartialIndex int
}

// responseLineScanner has the small Scanner API used below but no token-size
// ceiling. Responses image_generation completion events contain the final image
// as one base64 JSON field and routinely exceed bufio.Scanner's 1 MiB limit.
type responseLineScanner struct {
	reader *bufio.Reader
	text   string
	err    error
}

func newResponseLineScanner(r io.Reader) *responseLineScanner {
	return &responseLineScanner{reader: bufio.NewReaderSize(r, 64*1024)}
}

func (s *responseLineScanner) Scan() bool {
	if s.err != nil {
		return false
	}
	line, err := s.reader.ReadString('\n')
	if err != nil && !errors.Is(err, io.EOF) {
		s.err = err
		return false
	}
	if len(line) == 0 && errors.Is(err, io.EOF) {
		return false
	}
	s.text = strings.TrimSuffix(strings.TrimSuffix(line, "\n"), "\r")
	if errors.Is(err, io.EOF) {
		s.err = io.EOF
	}
	return true
}

func (s *responseLineScanner) Text() string { return s.text }

func (s *responseLineScanner) Err() error {
	if errors.Is(s.err, io.EOF) {
		return nil
	}
	return s.err
}

// hostedToolName removes the Responses output-item suffix while preserving the
// provider's own tool namespace. In particular, code_interpreter and
// image_generation must not be renamed to Aivory's local python_execute and
// image_generate Functions; those are separate tools with separate policy.
func hostedToolName(itemType string) string {
	return strings.TrimSuffix(itemType, "_call")
}

func appendResponsesInclude(body map[string]any, values ...string) {
	if body == nil {
		return
	}
	seen := map[string]bool{}
	include := []string{}
	switch cur := body["include"].(type) {
	case []string:
		for _, s := range cur {
			if s != "" && !seen[s] {
				seen[s] = true
				include = append(include, s)
			}
		}
	case []any:
		for _, v := range cur {
			if s, _ := v.(string); s != "" && !seen[s] {
				seen[s] = true
				include = append(include, s)
			}
		}
	}
	for _, s := range values {
		if s != "" && !seen[s] {
			seen[s] = true
			include = append(include, s)
		}
	}
	if len(include) > 0 {
		body["include"] = include
	}
}

func responsesRequestHasTools(body map[string]any) bool {
	value, ok := body["tools"]
	if !ok {
		return false
	}
	if tools, isArray := jsonArrayItems(value); isArray {
		return len(tools) > 0
	}
	return value != nil
}

func responsesRequestHasToolType(body map[string]any, toolType string) bool {
	tools, ok := jsonArrayItems(body["tools"])
	if !ok {
		return false
	}
	for _, value := range tools {
		tool, ok := value.(map[string]any)
		if ok && tool["type"] == toolType {
			return true
		}
	}
	return false
}

func responseOutputFunctionCallIDs(items []map[string]any) map[string]bool {
	callIDs := map[string]bool{}
	for _, item := range items {
		if t, _ := item["type"].(string); t == "function_call" {
			if callID, _ := item["call_id"].(string); callID != "" {
				callIDs[callID] = true
			}
		}
	}
	return callIDs
}

// responsesEasyInputMessage is the channel-neutral representation for prior
// user/assistant text. String content selects the EasyInputMessage schema
// without pretending rebuilt history is a complete ResponseOutputMessage or
// relying on the ambiguous assistant content-array discriminator used by
// Responses-compatible gateways.
func responsesEasyInputMessage(role, text string) map[string]any {
	return map[string]any{
		"role":    role,
		"content": text,
	}
}

// prepareResponsesReplayItems preserves complete response.output messages for
// stateless tool continuation. Legacy assistant messages that cannot form a
// valid ResponseOutputMessage degrade to portable string-content history.
// Terminal calls from compatible gateways get a missing status repaired without
// mutating the captured provider response.
func prepareResponsesReplayItems(items []map[string]any) []map[string]any {
	if len(items) == 0 {
		return items
	}
	prepared := make([]map[string]any, 0, len(items))
	for _, item := range items {
		item, _ = responsesPortableReasoningReplayItem(item)
		if responsesOutputMessageReplayable(item) {
			prepared = append(prepared, responsesCompletedReplayItem(item))
			continue
		}
		if easy, ok := responsesAssistantMessageAsEasyInput(item); ok {
			prepared = append(prepared, easy)
			continue
		}
		prepared = append(prepared, responsesCompletedReplayItem(item))
	}
	return prepared
}

// response output_text logprobs are observation metadata, not continuation
// state. Some compatible gateways return them but reject the same field when
// their output message is replayed as input, including later tool rounds in the
// very first user turn. Strip them before every replay instead of spending an
// upstream request on a predictable schema error.
func stripResponsesReplayLogprobsItem(item map[string]any) (map[string]any, bool) {
	if len(item) == 0 {
		return item, false
	}
	clone := item
	changed := false
	cloneForChange := func() {
		if changed {
			return
		}
		clone = make(map[string]any, len(item)+1)
		for key, value := range item {
			clone[key] = value
		}
		changed = true
	}
	if _, exists := item["logprobs"]; exists {
		cloneForChange()
		delete(clone, "logprobs")
	}

	if content, ok := jsonArrayItems(item["content"]); ok {
		normalized := make([]any, len(content))
		contentChanged := false
		for i, rawPart := range content {
			normalized[i] = rawPart
			part, ok := rawPart.(map[string]any)
			if !ok || part == nil {
				continue
			}
			if _, exists := part["logprobs"]; !exists {
				continue
			}
			partClone := make(map[string]any, len(part))
			for key, value := range part {
				partClone[key] = value
			}
			delete(partClone, "logprobs")
			normalized[i] = partClone
			contentChanged = true
		}
		if contentChanged {
			cloneForChange()
			clone["content"] = normalized
		}
	}
	return clone, changed
}

func stripResponsesReplayLogprobsInput(input []map[string]any) ([]map[string]any, bool) {
	if len(input) == 0 {
		return input, false
	}
	stripped := make([]map[string]any, len(input))
	changed := false
	for i, item := range input {
		var itemChanged bool
		stripped[i], itemChanged = stripResponsesReplayLogprobsItem(item)
		changed = changed || itemChanged
	}
	if !changed {
		return input, false
	}
	return stripped, true
}

// Responses-compatible gateways do not all accept the full native output
// metadata emitted by another gateway. Normalize only on the compatibility
// retry path: successful native channels keep provider-specific IDs intact,
// while strict gateways get portable IDs and input-safe fields.
func normalizeResponsesReplayItem(item map[string]any) map[string]any {
	clone, changed := stripResponsesReplayLogprobsItem(item)
	cloneForChange := func() {
		if changed {
			return
		}
		copied := make(map[string]any, len(clone)+1)
		for key, value := range clone {
			copied[key] = value
		}
		clone = copied
		changed = true
	}

	itemType, _ := clone["type"].(string)
	if prefix := responsesReplayIDPrefix(itemType); prefix != "" {
		if id, _ := clone["id"].(string); id != "" && !strings.HasPrefix(id, prefix) {
			cloneForChange()
			clone["id"] = prefix + id
		}
	}

	// `phase` is useful response metadata, but several OpenAI-compatible
	// gateways reject it when a prior output message is replayed as input.
	if _, exists := clone["phase"]; exists {
		cloneForChange()
		delete(clone, "phase")
	}
	return clone
}

func responsesReplayIDPrefix(itemType string) string {
	switch itemType {
	case "message":
		return "msg_"
	case "reasoning":
		return "rs_"
	case "function_call":
		return "fc_"
	case "web_search_call":
		return "ws_"
	case "file_search_call":
		return "fs_"
	case "code_interpreter_call":
		return "ci_"
	case "image_generation_call":
		return "ig_"
	case "computer_call":
		return "cu_"
	default:
		return ""
	}
}

func normalizeResponsesReplayInput(input []map[string]any) ([]map[string]any, bool) {
	if len(input) == 0 {
		return input, false
	}
	normalized := make([]map[string]any, len(input))
	changed := false
	for i, item := range input {
		normalized[i] = normalizeResponsesReplayItem(item)
		if !reflect.DeepEqual(normalized[i], item) {
			changed = true
		}
	}
	if !changed {
		return input, false
	}
	return normalized, true
}

// Only message IDs are repaired here. Other replay metadata retains its
// existing compatibility path and ordinary channel fallback behavior.
func responsesMessageIDCompatibilityError(err error) bool {
	return err != nil && strings.Contains(strings.ToLower(err.Error()), "message id must be a string starting with 'msg_'")
}

func responsesMessageIDError(err error) error {
	if responsesMessageIDCompatibilityError(err) {
		return &providerRequestNoFallbackError{error: err}
	}
	return err
}

func repairResponsesMessageIDs(input []map[string]any) ([]map[string]any, bool) {
	repaired := append([]map[string]any(nil), input...)
	changed := false
	for i, item := range input {
		itemType, _ := item["type"].(string)
		id, _ := item["id"].(string)
		if itemType != "message" || id == "" || strings.HasPrefix(id, "msg_") {
			continue
		}
		clone := make(map[string]any, len(item))
		for key, value := range item {
			clone[key] = value
		}
		clone["id"] = "msg_" + id
		repaired[i] = clone
		changed = true
	}
	return repaired, changed
}

func responsesReplayCompatibilityError(err error) bool {
	if err == nil {
		return false
	}
	message := strings.ToLower(strings.ReplaceAll(err.Error(), `\"`, `"`))
	if strings.Contains(message, "message id must be a string starting with 'msg_'") {
		return true
	}
	return strings.Contains(message, "unknown field") &&
		(strings.Contains(message, "phase") || strings.Contains(message, "logprobs"))
}

func openAIResponsesStreamError(event map[string]any) error {
	if err := providerEventError("openai responses", event); err != nil {
		return err
	}
	// Some compatible relays send an error as a 200 SSE frame with top-level
	// `code`/`message`, rather than the Responses `error` or `type:error` shape.
	// Treat it as terminal so the replay compatibility retry can inspect it.
	code, _ := event["code"].(string)
	message, _ := event["message"].(string)
	if strings.TrimSpace(code) != "" && strings.TrimSpace(message) != "" {
		return fmt.Errorf("openai responses stream error: %s", strings.TrimSpace(message))
	}
	return nil
}

// Some Responses-compatible channel pools return only a reasoning summary on
// one backend, then route the tool continuation to a stricter backend that
// requires the same thinking payload as reasoning_text. Official stateless
// responses use encrypted_content, which remains authoritative and untouched.
func responsesPortableReasoningReplayItem(item map[string]any) (map[string]any, bool) {
	itemType, _ := item["type"].(string)
	if itemType != "reasoning" || !responsesJSONValueEmpty(item["encrypted_content"]) {
		return item, false
	}
	if content, ok := jsonArrayItems(item["content"]); ok && len(content) > 0 {
		return item, false
	}

	summary, ok := jsonArrayItems(item["summary"])
	if !ok || len(summary) == 0 {
		return item, false
	}
	content := make([]map[string]any, 0, len(summary))
	for _, rawPart := range summary {
		part, _ := rawPart.(map[string]any)
		if partType, _ := part["type"].(string); partType != "summary_text" {
			continue
		}
		text, _ := part["text"].(string)
		if text == "" {
			continue
		}
		content = append(content, map[string]any{"type": "reasoning_text", "text": text})
	}
	if len(content) == 0 {
		return item, false
	}

	clone := make(map[string]any, len(item)+1)
	for key, value := range item {
		clone[key] = value
	}
	clone["content"] = content
	return clone, true
}

// PrepareResponsesReasoningInput applies the same compatibility conversion to
// a relayed Responses request, preserving the other input items and their order.
func PrepareResponsesReasoningInput(input json.RawMessage) (json.RawMessage, error) {
	var items []json.RawMessage
	if json.Unmarshal(input, &items) != nil {
		return input, nil
	}
	changed := false
	for i, raw := range items {
		var kind struct {
			Type string `json:"type"`
		}
		if json.Unmarshal(raw, &kind) != nil || kind.Type != "reasoning" {
			continue
		}
		var item map[string]any
		decoder := json.NewDecoder(bytes.NewReader(raw))
		decoder.UseNumber()
		if decoder.Decode(&item) != nil {
			continue
		}
		prepared, updated := responsesPortableReasoningReplayItem(item)
		if !updated {
			continue
		}
		encoded, err := json.Marshal(prepared)
		if err != nil {
			return nil, err
		}
		items[i] = encoded
		changed = true
	}
	if !changed {
		return input, nil
	}
	return json.Marshal(items)
}

type responsesOutputMergeStage uint8

const (
	responsesOutputAdded responsesOutputMergeStage = iota
	responsesOutputDone
	responsesOutputTerminal
)

// responsesOutputItem accumulates one response.output item without allocating
// a slice up to an untrusted content_index. Parts are materialized in numeric
// order only when the item is ready for replay.
type responsesOutputItem struct {
	fields       map[string]any
	parts        map[string]map[int]any
	arrayPresent map[string]bool
	itemDone     bool
}

func newResponsesOutputItem(itemID, itemType string) *responsesOutputItem {
	fields := map[string]any{}
	if itemID != "" {
		fields["id"] = itemID
	}
	if itemType != "" {
		fields["type"] = itemType
	}
	return &responsesOutputItem{
		fields:       fields,
		parts:        map[string]map[int]any{},
		arrayPresent: map[string]bool{},
	}
}

func (item *responsesOutputItem) merge(incoming map[string]any, stage responsesOutputMergeStage) {
	if item == nil || incoming == nil {
		return
	}
	for key, value := range incoming {
		switch key {
		case "content", "summary":
			parts, isArray := jsonArrayItems(value)
			if !isArray {
				item.fields[key] = value
				continue
			}
			item.arrayPresent[key] = true
			for index, part := range parts {
				item.mergePart(key, index, part, "", "", false)
			}
		case "encrypted_content":
			// The official output_item.added ciphertext may be incomplete. Never
			// retain it. An explicit null from output_item.done is authoritative,
			// while a compact terminal snapshot must not erase a complete done value.
			if stage == responsesOutputAdded {
				continue
			}
			if stage == responsesOutputTerminal && item.itemDone && responsesJSONValueEmpty(value) &&
				!responsesJSONValueEmpty(item.fields[key]) {
				continue
			}
			item.fields[key] = value
		case "arguments":
			// Function arguments are progressive. The dedicated arguments.done
			// event or a non-empty completed snapshot supplies the full string.
			if stage == responsesOutputAdded {
				continue
			}
			if responsesJSONValueEmpty(value) && !responsesJSONValueEmpty(item.fields[key]) {
				continue
			}
			item.fields[key] = value
		case "result":
			// Hosted image bytes are persisted as artifacts, not replayed in Raw.
			continue
		default:
			item.fields[key] = value
		}
	}
	if stage == responsesOutputDone {
		item.itemDone = true
	}
}

func (item *responsesOutputItem) mergePart(arrayField string, index int, incoming any, textField, text string, appendText bool) {
	if item == nil || index < 0 {
		return
	}
	item.arrayPresent[arrayField] = true
	if item.parts[arrayField] == nil {
		item.parts[arrayField] = map[int]any{}
	}
	existing := item.parts[arrayField][index]
	existingMap, existingIsMap := existing.(map[string]any)
	incomingMap, incomingIsMap := incoming.(map[string]any)
	if !incomingIsMap {
		if incoming != nil || existing == nil {
			item.parts[arrayField][index] = incoming
		}
		return
	}
	merged := make(map[string]any, len(existingMap)+len(incomingMap)+2)
	if existingIsMap {
		for key, value := range existingMap {
			merged[key] = value
		}
	}
	for key, value := range incomingMap {
		if (key == "text" || key == "refusal") && responsesJSONValueEmpty(value) &&
			!responsesJSONValueEmpty(merged[key]) {
			continue
		}
		merged[key] = value
	}
	if textField != "" {
		previous, _ := merged[textField].(string)
		if appendText {
			merged[textField] = previous + text
		} else if text != "" || previous == "" {
			merged[textField] = text
		}
	}
	item.parts[arrayField][index] = merged
}

func (item *responsesOutputItem) setString(key, value string) {
	if item == nil {
		return
	}
	item.fields[key] = value
}

func (item *responsesOutputItem) stringField(key string) string {
	if item == nil {
		return ""
	}
	value, _ := item.fields[key].(string)
	return value
}

func (item *responsesOutputItem) snapshot() map[string]any {
	if item == nil {
		return nil
	}
	result := make(map[string]any, len(item.fields)+len(item.arrayPresent))
	for key, value := range item.fields {
		result[key] = value
	}
	for arrayField := range item.arrayPresent {
		indexed := item.parts[arrayField]
		indexes := make([]int, 0, len(indexed))
		for index, part := range indexed {
			if part != nil {
				indexes = append(indexes, index)
			}
		}
		sort.Ints(indexes)
		parts := make([]any, 0, len(indexes))
		for _, index := range indexes {
			parts = append(parts, indexed[index])
		}
		result[arrayField] = parts
	}
	return result
}

func responsesJSONValueEmpty(value any) bool {
	switch typed := value.(type) {
	case nil:
		return true
	case string:
		return typed == ""
	case []any:
		return len(typed) == 0
	case []map[string]any:
		return len(typed) == 0
	default:
		return false
	}
}

func responsesCompletedReplayItem(item map[string]any) map[string]any {
	itemType, _ := item["type"].(string)
	if !strings.HasSuffix(itemType, "_call") {
		return item
	}
	if status, _ := item["status"].(string); strings.TrimSpace(status) != "" {
		return item
	}
	clone := make(map[string]any, len(item)+1)
	for key, value := range item {
		clone[key] = value
	}
	clone["status"] = "completed"
	return clone
}

func responsesOutputMessageReplayable(item map[string]any) bool {
	itemType, _ := item["type"].(string)
	role, _ := item["role"].(string)
	if itemType != "message" || role != "assistant" {
		return false
	}
	if id, _ := item["id"].(string); strings.TrimSpace(id) == "" {
		return false
	}
	if status, _ := item["status"].(string); strings.TrimSpace(status) == "" {
		return false
	}
	content, ok := jsonArrayItems(item["content"])
	if !ok || len(content) == 0 {
		return false
	}
	for _, rawPart := range content {
		part, _ := rawPart.(map[string]any)
		if part == nil {
			return false
		}
		partType, _ := part["type"].(string)
		if partType != "output_text" && partType != "refusal" {
			return false
		}
	}
	return true
}

func responsesAssistantMessageAsEasyInput(item map[string]any) (map[string]any, bool) {
	role, _ := item["role"].(string)
	if role != "assistant" {
		return nil, false
	}
	itemType, _ := item["type"].(string)
	if itemType != "" && itemType != "message" {
		return nil, false
	}
	var text strings.Builder
	if content, ok := jsonArrayItems(item["content"]); ok {
		for _, rawPart := range content {
			part, _ := rawPart.(map[string]any)
			if part == nil {
				continue
			}
			partType, _ := part["type"].(string)
			switch partType {
			case "output_text", "input_text":
				partText, _ := part["text"].(string)
				text.WriteString(partText)
			case "refusal":
				partText, _ := part["refusal"].(string)
				text.WriteString(partText)
			}
		}
	} else if value, isText := item["content"].(string); isText {
		text.WriteString(value)
	}
	if text.Len() == 0 {
		return nil, false
	}
	easy := responsesEasyInputMessage(role, text.String())
	if phase, _ := item["phase"].(string); phase != "" {
		easy["phase"] = phase
	}
	return easy, true
}

type openAIResponseCallBuf struct {
	ID, Name string
	Args     strings.Builder
	Started  bool
	ItemDone bool
	Complete bool
}

func (call *openAIResponseCallBuf) setArguments(arguments string) {
	if call == nil {
		return
	}
	call.Args.Reset()
	call.Args.WriteString(arguments)
}

type openAIChatReasoning struct {
	Text  string
	Field string
}

func (r openAIChatReasoning) WireField() string {
	if r.Field == "reasoning" {
		return "reasoning"
	}
	return "reasoning_content"
}

// Chat Completions JSON belongs to an SSE event, not an individual data line.
// Retain the line limit and also bound the combined data of a multi-line event.
func readOpenAIChatEvent(scanner *bufio.Scanner) (string, error) {
	var data strings.Builder
	hasData := false
	for scanner.Scan() {
		line := scanner.Text()
		if line == "" {
			if hasData {
				return strings.TrimSpace(data.String()), nil
			}
			continue
		}
		if !strings.HasPrefix(line, "data:") {
			continue
		}
		value := strings.TrimPrefix(line, "data:")
		value = strings.TrimPrefix(value, " ")
		separator := 0
		if hasData {
			separator = 1
		}
		if data.Len()+separator+len(value) > readOpenAIChatStreamBufMax {
			return "", fmt.Errorf("openai chat stream event exceeds %d bytes", readOpenAIChatStreamBufMax)
		}
		if hasData {
			data.WriteByte('\n')
		}
		data.WriteString(value)
		hasData = true
	}
	// Keep accepting the final event without a blank line, as the line reader did.
	if hasData {
		return strings.TrimSpace(data.String()), nil
	}
	if err := scanner.Err(); err != nil {
		return "", err
	}
	return "", io.EOF
}

func readOpenAIChatStream(body io.Reader, onEvent func(SseEvent)) (string, openAIChatReasoning, []openAIToolCall, string, Usage, error) {
	scanner := bufio.NewScanner(body)
	scanner.Buffer(make([]byte, readOpenAIChatStreamBufInit), readOpenAIChatStreamBufMax)
	text := strings.Builder{}
	reasoning := strings.Builder{}
	reasoningField := ""
	snapshotReasoning := func() openAIChatReasoning {
		return openAIChatReasoning{Text: reasoning.String(), Field: reasoningField}
	}
	appendReasoning := func(field, value string) {
		if value == "" {
			return
		}
		if reasoningField == "" {
			reasoningField = field
		}
		reasoning.WriteString(value)
		onEvent(SseEvent{Type: "thinking_delta", Text: value})
	}
	usage := Usage{}
	finish := "end_turn"
	sawEvent := false
	terminal := false
	// Tool calls are accumulated by index — OpenAI streams partial args.
	toolByIdx := map[int]*openAIToolCall{}
	toolStarted := map[int]bool{}
	snapshotCalls := func() []openAIToolCall {
		indexes := make([]int, 0, len(toolByIdx))
		for idx := range toolByIdx {
			indexes = append(indexes, idx)
		}
		sort.Ints(indexes)
		calls := make([]openAIToolCall, 0, len(indexes))
		for _, idx := range indexes {
			call := *toolByIdx[idx]
			if len(call.Input) == 0 {
				call.Input = json.RawMessage("{}")
			}
			calls = append(calls, call)
		}
		return calls
	}
	for {
		payload, readErr := readOpenAIChatEvent(scanner)
		if readErr != nil {
			if readErr != io.EOF && !terminal {
				return text.String(), snapshotReasoning(), snapshotCalls(), finish, usage, readErr
			}
			break
		}
		if payload == "" {
			continue
		}
		if payload == "[DONE]" {
			terminal = true
			break
		}
		// Some Chat-compatible gateways send the usage-only chunk after the
		// finish_reason frame. Keep that accounting, but never let trailing proxy
		// noise turn an already completed response into a retry.
		if terminal {
			var trailer map[string]any
			if json.Unmarshal([]byte(payload), &trailer) == nil {
				if u, ok := trailer["usage"].(map[string]any); ok {
					updateOpenAIUsage(&usage, u, false)
				}
			}
			continue
		}
		var ev map[string]any
		if err := json.Unmarshal([]byte(payload), &ev); err != nil {
			return text.String(), snapshotReasoning(), snapshotCalls(), finish, usage,
				fmt.Errorf("openai chat stream invalid JSON: %w", err)
		}
		if streamErr := providerEventError("openai chat", ev); streamErr != nil {
			return text.String(), snapshotReasoning(), snapshotCalls(), finish, usage, streamErr
		}
		choices, _ := ev["choices"].([]any)
		if len(choices) > 0 {
			sawEvent = true
		}
		for _, c := range choices {
			ch, _ := c.(map[string]any)
			delta, _ := ch["delta"].(map[string]any)
			// Reasoning models on the Chat Completions wire (OpenAI o-series via
			// compatible gateways, DeepSeek-R1, etc.) stream chain-of-thought as
			// `reasoning_content` or `reasoning` deltas — surface them as thinking.
			// Some DeepSeek-compatible gateways put the SAME text in both fields
			// on every chunk; appending both would double every token in the UI.
			if rc, _ := delta["reasoning_content"].(string); rc != "" {
				rg, _ := delta["reasoning"].(string)
				appendReasoning("reasoning_content", rc)
				if rg != "" && rg != rc {
					appendReasoning("reasoning", rg)
				}
			} else if s, _ := delta["reasoning"].(string); s != "" {
				appendReasoning("reasoning", s)
			}
			if s, _ := delta["content"].(string); s != "" {
				text.WriteString(s)
				onEvent(SseEvent{Type: "text_delta", Text: s})
			}
			if tcs, ok := delta["tool_calls"].([]any); ok {
				for _, raw := range tcs {
					tc, _ := raw.(map[string]any)
					idx := intOf(tc["index"])
					cur, isExisting := toolByIdx[idx]
					if !isExisting {
						cur = &openAIToolCall{}
						toolByIdx[idx] = cur
					}
					if id, _ := tc["id"].(string); id != "" {
						cur.ID = id
					}
					if fn, _ := tc["function"].(map[string]any); fn != nil {
						if n, _ := fn["name"].(string); n != "" {
							if !toolStarted[idx] {
								// First slice that names the tool — emit tool_start.
								onEvent(SseEvent{Type: "tool_start", Name: n, ID: cur.ID})
								toolStarted[idx] = true
							}
							cur.Name = n
						}
						if a, _ := fn["arguments"].(string); a != "" {
							cur.Input = append(cur.Input, []byte(a)...)
							// Surface partial JSON to the frontend so the
							// search term / code / etc renders as it arrives.
							onEvent(SseEvent{Type: "tool_input", ID: cur.ID, Name: cur.Name, PartialJson: a})
						}
					}
				}
			}
			if fr, _ := ch["finish_reason"].(string); fr != "" {
				finish = fr
				terminal = true
			}
		}
		if u, ok := ev["usage"].(map[string]any); ok {
			sawEvent = true
			updateOpenAIUsage(&usage, u, false)
		}
	}
	calls := snapshotCalls()
	if err := scanner.Err(); err != nil && !terminal {
		return text.String(), snapshotReasoning(), calls, finish, usage, err
	}
	if !sawEvent {
		return text.String(), snapshotReasoning(), calls, finish, usage, invalidProviderStream("openai chat", "empty response")
	}
	if !terminal {
		return text.String(), snapshotReasoning(), calls, finish, usage, invalidProviderStream("openai chat", "response ended before a terminal event")
	}
	return text.String(), snapshotReasoning(), calls, finish, usage, nil
}

// streamResponses drives the OpenAI Responses API (`POST /v1/responses`),
// which has a distinct request/response shape from Chat Completions: messages
// become `input` items, tool calls are `function_call` output items, and tool
// results are fed back as `function_call_output` input items (§2.3-E).
//
// §4.10-E compliance:
//   - We use the streaming Responses endpoint so text/reasoning deltas reach
//     the user in real-time (the non-streaming form blocks the whole turn).
//   - `store: false` is REQUIRED by the design: we manage our own conversation
//     state, OpenAI must NOT persist it server-side. Without this flag,
//     reasoning items leak across sessions and billing surprises follow.
//   - `arguments` is the JSON-STRING form expected by the wire protocol; we
//     pass `json.RawMessage(c.Input)` so it's emitted as a string literal,
//     not double-encoded to `"\"{\\\"x\\\":1}\""` (which the upstream rejects).
//   - reasoning summary deltas (`response.output_text.delta` for type=summary)
//     are emitted as `thinking_delta` events so the UI's collapsed-thinking
//     pane updates live.
func (p *OpenAIProvider) streamResponses(ctx context.Context, req UnifiedChatRequest, tools ToolRunner, onEvent func(SseEvent)) (*UnifiedResult, error) {
	if req.ToolModePrompt {
		_, blocks, usage, cites, images, raw, err := RunPromptToolLoopWithRaw(
			ctx, req.SystemPrompt, req.History, req.Tools,
			p.promptResponsesRunOnce(req), tools, onEvent,
		)
		if err != nil {
			return promptToolErrorResult(ctx, blocks, raw, usage, cites, images, err)
		}
		return &UnifiedResult{Blocks: blocks, Raw: raw, StopReason: "end_turn", Usage: usage, Citations: cites, GeneratedImages: images}, nil
	}

	// Build the input list from history. Hosted image output is persisted as an
	// artifact, then attached to the following user turn as input_image. This keeps
	// multi-turn editing stateless (`store:false`) without replaying the original
	// multi-megabyte image_generation_call.result from message Raw.
	input := []map[string]any{}
	pendingGeneratedImages := []map[string]any{}
	hostedImageContext := officialImageGenerationEnabled(req)
	for _, m := range req.History {
		if m.Role != "user" && m.Role != "assistant" {
			continue
		}
		// Same-vendor raw replay (§2.3-C) for Responses-format tool turns. Raw
		// from Chat Completions has role/tool_calls; Responses raw has typed
		// output/input items (`message`, `reasoning`, `function_call`,
		// `function_call_output`). Accept only the latter so switching an OpenAI
		// model between chat/responses formats cannot poison the request body.
		if m.Role == "assistant" && len(m.Raw) > 2 && !isPromptToolRawEnvelope(m.Raw) && !nativeRawContainsImage(m.Raw) {
			var items []map[string]any
			if err := json.Unmarshal(m.Raw, &items); err == nil && len(items) > 0 && items[0]["type"] != nil {
				input = append(input, prepareResponsesReplayItems(items)...)
				continue
			}
		}
		messageText := renderBlocksAsText(m.Blocks)
		if m.Role == "assistant" {
			if messageText != "" {
				input = append(input, responsesEasyInputMessage("assistant", messageText))
			}
		} else {
			parts := []map[string]any{}
			if messageText != "" {
				parts = append(parts, map[string]any{"type": "input_text", "text": messageText})
			}
			if len(pendingGeneratedImages) > 0 {
				parts = append(parts, pendingGeneratedImages...)
				pendingGeneratedImages = nil
			}
			// Multimodal: pass image blocks through. Document attachments are
			// intentionally excluded: PDFs/DOCX/PPTX/etc. always enter the model
			// through the RAG text path, never native provider file blocks.
			for _, b := range m.Blocks {
				if req.Model.Vision && b.Kind == "image" && b.Data != "" {
					parts = append(parts, map[string]any{
						"type":      "input_image",
						"image_url": "data:" + b.MimeType + ";base64," + b.Data,
					})
				}
			}
			if len(parts) > 0 {
				input = append(input, map[string]any{
					"role":    "user",
					"content": parts,
				})
			}
		}
		if hostedImageContext && m.Role == "assistant" {
			for _, b := range m.Blocks {
				if b.Kind == "artifact" && b.Data != "" && strings.HasPrefix(strings.ToLower(b.MimeType), "image/") {
					pendingGeneratedImages = append(pendingGeneratedImages, map[string]any{
						"type":      "input_image",
						"image_url": "data:" + b.MimeType + ";base64," + b.Data,
					})
				}
			}
		}
	}

	var respTools []map[string]any
	for _, t := range req.Tools {
		respTools = append(respTools, map[string]any{
			"type":        "function",
			"name":        t.Name,
			"description": t.Description,
			"parameters":  json.RawMessage(t.InputSchema),
		})
	}

	maxIter := envcfg.Int("AIVORY_LLM_MAX_ITER_3", 20)
	historyLen := len(input)
	allText := strings.Builder{}
	allBlocks := []UnifiedBlock{}
	allCitations := []Citation{}
	allGeneratedImages := []GeneratedImage{}
	usage := Usage{}
	var finalizationPending error
	if signal := toolFinalizationFromContext(ctx); signal != nil {
		finalizationPending = signal
	}

	for i := 0; i < maxIter || finalizationPending != nil; i++ {
		finalizing := finalizationPending != nil
		finalizationSignal := finalizationPending
		finalizationPending = nil
		roundModel := req.Model
		if finalizing {
			roundModel.Fallback = nil
		}
		requestInput := input
		if stripped, changed := stripResponsesReplayLogprobsInput(requestInput); changed {
			requestInput = stripped
			input = stripped
		}
		body := map[string]any{
			"model": req.Model.RequestID,
			"input": requestInput,
			// §4.10-E hard rule: do NOT let OpenAI persist conversation state.
			"store":  false,
			"stream": true,
		}
		instructions := req.SystemPrompt
		if finalizing {
			instructions = strings.TrimSpace(instructions + "\n\n" + toolFinalizationInstruction(finalizationSignal, ctx))
		}
		if instructions != "" {
			body["instructions"] = instructions
		}
		if req.MaxOutputTokens > 0 {
			body["max_output_tokens"] = req.MaxOutputTokens
		}
		nativeToolsEnabled := len(respTools) > 0 && !finalizing
		if nativeToolsEnabled {
			body["tools"] = respTools
		}
		body = MergeRequestParams(body, req.ExtraParams, req.ParamControls, req.ParamOverrides)
		body = StripToolFields(body, nativeToolsEnabled)
		if !finalizing {
			body = MergeOfficialToolRequests(body, req.OfficialToolRequests)
		}
		// Request fragments may contribute hosted tools and their options, but
		// provider-owned transport and state fields remain authoritative. This
		// implementation replays response items locally and never mixes that state
		// with an upstream conversation or previous_response_id.
		body["model"] = req.Model.RequestID
		body["input"] = requestInput
		body["store"] = false
		body["stream"] = true
		delete(body, "conversation")
		delete(body, "previous_response_id")
		enforceOpenAIOutputTokenCap(body, req, true)
		// Ask the API to return the sources the hosted web_search consulted, so
		// we can surface them as citations. For stateless Responses tool loops
		// (`store:false`), also carry encrypted reasoning items forward; otherwise
		// reasoning models can lose their hidden chain between a function_call and
		// the matching function_call_output.
		includes := []string{}
		if responsesRequestHasToolType(body, "web_search") {
			includes = append(includes, "web_search_call.action.sources")
		}
		if responsesRequestHasTools(body) {
			includes = append(includes, "reasoning.encrypted_content")
		}
		appendResponsesInclude(body, includes...)
		enforcePrivateRequest(body, req, "openai")
		raw, _ := json.Marshal(body)
		var (
			text        string
			reasoning   string
			calls       []openAIToolCall
			hosted      []hostedToolCall
			citations   []Citation
			u           Usage
			outputItems []map[string]any
			generated   []GeneratedImage
		)
		// A relay can accept a Responses request and then close the HTTP body
		// before sending even one usable SSE event (commonly surfaced by Go as
		// unexpected EOF). Replaying is safe only while THIS provider round has
		// emitted nothing: no user-visible text/thinking and no tool event can be
		// duplicated. This matters for post-tool continuation rounds, where the
		// turn-scoped visible flag is already committed by the preceding tool call
		// and therefore intentionally disables the normal channel fallback path.
		roundEmitted := false
		emitRound := func(ev SseEvent) {
			roundEmitted = true
			onEvent(ev)
		}
		runRequest := func() error {
			upstreamCtx, cancelUpstream := context.WithCancel(ctx)
			defer cancelUpstream()
			return doProviderParsedRequestWithRepair(ctx, roundModel, req.FallbackUsed, func(baseURL, apiKey string) (*http.Request, error) {
				hr, e := http.NewRequestWithContext(upstreamCtx, "POST", OpenAIBaseURL(baseURL)+"/responses", bytes.NewReader(raw))
				if e != nil {
					return nil, e
				}
				hr.Header.Set("authorization", "Bearer "+apiKey)
				hr.Header.Set("content-type", "application/json")
				hr.Header.Set("accept", "text/event-stream")
				return hr, nil
			}, func(resp *http.Response, emit func(SseEvent)) error {
				text, reasoning, u = "", "", Usage{}
				calls, hosted, citations, outputItems, generated = nil, nil, nil, nil, nil
				if statusErr := requireProviderSuccess(resp, "openai responses"); statusErr != nil {
					return responsesMessageIDError(statusErr)
				}
				var readErr error
				text, reasoning, calls, hosted, citations, u, outputItems, readErr = readOpenAIResponsesStream(resp.Body, emit)
				// Record this exact attempt before a transparent channel fallback or
				// the one-shot unexpected-EOF retry overwrites u.
				attachProviderRequestUsage(ctx, u)
				if readErr != nil {
					return responsesMessageIDError(readErr)
				}
				var imageErr error
				hosted, generated, imageErr = decodeHostedGeneratedImages(hosted)
				if imageErr != nil {
					return imageErr
				}
				// The terminal event ends parsing, but the provider may still be
				// finishing HTTP. Closing an unread body here cancels that request.
				// Drain the tail without interpreting it as another model event.
				tailTimer := time.AfterFunc(openAIResponsesTailTimeout, cancelUpstream)
				_, _ = io.CopyN(io.Discard, resp.Body, openAIResponsesTailLimit)
				tailTimer.Stop()
				return nil
			}, emitRound, func(err error) bool {
				if !responsesMessageIDCompatibilityError(err) {
					return false
				}
				repaired, changed := repairResponsesMessageIDs(requestInput)
				if !changed {
					return false
				}
				requestInput, input = repaired, repaired
				body["input"] = repaired
				raw, _ = json.Marshal(body)
				return true
			})
		}
		err := runRequest()
		// A strict Responses gateway may reject native replay metadata after the
		// request has already crossed a channel pool. No output was emitted for
		// these schema errors, so retry the same round once with portable replay
		// items; successful native channels keep their original metadata path.
		if !finalizing && !roundEmitted && !responsesMessageIDCompatibilityError(err) && responsesReplayCompatibilityError(err) {
			if normalized, changed := normalizeResponsesReplayInput(requestInput); changed {
				if p.logger != nil {
					p.logger.Printf("openai responses: retrying once with normalized replay metadata (model=%s)", req.Model.RequestID)
				}
				requestInput = normalized
				input = normalized
				body["input"] = requestInput
				enforcePrivateRequest(body, req, "openai")
				raw, _ = json.Marshal(body)
				roundEmitted = false
				err = runRequest()
			}
		}
		if !finalizing && errors.Is(err, io.ErrUnexpectedEOF) && !roundEmitted && ctx.Err() == nil {
			if p.logger != nil {
				p.logger.Printf("openai responses: upstream stream ended with unexpected EOF before any event; retrying once (model=%s)", req.Model.RequestID)
			}
			err = runRequest()
		}
		allGeneratedImages = append(allGeneratedImages, generated...)
		if err != nil {
			partialBlocks := append([]UnifiedBlock{}, allBlocks...)
			if reasoning != "" {
				partialBlocks = append(partialBlocks, UnifiedBlock{Kind: "thinking", Text: reasoning})
			}
			for _, h := range hosted {
				partialBlocks = append(partialBlocks, UnifiedBlock{Kind: "tool_call", ToolName: h.Name, ToolID: h.ID, Summary: h.Summary})
			}
			for _, call := range calls {
				partialBlocks = append(partialBlocks, UnifiedBlock{
					Kind: "tool_call", ToolName: call.Name, ToolID: call.ID,
					Input: validPartialToolInput(call.Input),
				})
			}
			if text != "" {
				partialBlocks = append(partialBlocks, UnifiedBlock{Kind: "text", Text: text})
			}
			partialCitations := append(append([]Citation{}, allCitations...), citations...)
			partialUsage := usage
			partialUsage.InputTokens += u.InputTokens
			partialUsage.OutputTokens += u.OutputTokens
			partialUsage.CacheReadTokens += u.CacheReadTokens
			partialUsage.CacheWriteTokens += u.CacheWriteTokens
			if finalizing && !errors.Is(err, context.Canceled) {
				err = toolFinalizationError(finalizationSignal, err)
			}
			partialInput := append([]map[string]any{}, input...)
			completedToolResult := false
			// A hosted Responses tool can finish before a later relay/provider error
			// terminates the round. Keep only completed items that contain a
			// recognized tool result. This preserves their full compaction evidence
			// without replaying a dangling local function_call or arbitrary partial
			// provider state on the next chat turn.
			for _, item := range outputItems {
				itemRaw, marshalErr := json.Marshal(item)
				if marshalErr != nil || len(extractCompactionRawToolOutputs(itemRaw)) == 0 {
					continue
				}
				completedToolResult = true
				partialInput = append(partialInput, item)
			}
			if text != "" {
				// Keep the visible partial answer in replay history, but never retain
				// a current-round function/hosted call without its required output.
				partialInput = append(partialInput, responsesEasyInputMessage("assistant", text))
			}
			partialRaw, _ := json.Marshal(partialInput[historyLen:])
			// Stop button / kill: preserve the partial (§6.2).
			if errors.Is(err, context.Canceled) || errors.Is(err, context.DeadlineExceeded) {
				return &UnifiedResult{Blocks: partialBlocks, Raw: partialRaw, StopReason: "stopped", Usage: partialUsage, Citations: partialCitations, GeneratedImages: allGeneratedImages}, err
			}
			visible := providerVisibleOutputFromContext(ctx)
			if len(partialBlocks) > 0 || completedToolResult || len(partialCitations) > len(allCitations) || usageHasValue(partialUsage) || (visible != nil && visible.Load()) {
				return &UnifiedResult{Blocks: partialBlocks, Raw: partialRaw, StopReason: "error", Usage: partialUsage, Citations: partialCitations, GeneratedImages: allGeneratedImages}, err
			}
			return nil, err
		}
		usage.InputTokens += u.InputTokens
		usage.OutputTokens += u.OutputTokens
		usage.CacheReadTokens += u.CacheReadTokens
		usage.CacheWriteTokens += u.CacheWriteTokens
		allCitations = append(allCitations, citations...)
		// Persist the reasoning summary as a thinking block so it survives reload
		// (it was only streamed live before).
		if reasoning != "" {
			allBlocks = append(allBlocks, UnifiedBlock{Kind: "thinking", Text: reasoning})
		}
		if finalizing {
			if text != "" {
				allText.WriteString(text)
				allBlocks = append(allBlocks, UnifiedBlock{Kind: "text", Text: text})
			}
			if len(calls) > 0 || len(hosted) > 0 || strings.TrimSpace(text) == "" {
				if text != "" {
					input = append(input, responsesEasyInputMessage("assistant", text))
				}
				raw, _ := json.Marshal(input[historyLen:])
				return &UnifiedResult{
					Blocks: allBlocks, Raw: raw, StopReason: toolFinalizationStopReason(finalizationSignal),
					Usage: usage, Citations: allCitations, GeneratedImages: allGeneratedImages,
				}, toolFinalizationError(finalizationSignal, errors.New("model did not return a tool-free final answer"))
			}
			if len(outputItems) > 0 {
				input = append(input, outputItems...)
			} else {
				input = append(input, responsesEasyInputMessage("assistant", text))
			}
			raw, _ := json.Marshal(input[historyLen:])
			return &UnifiedResult{
				Blocks: allBlocks, Raw: raw, StopReason: "end_turn",
				Usage: usage, Citations: allCitations, GeneratedImages: allGeneratedImages,
			}, nil
		}
		// Persist OpenAI-hosted tool rounds as tool_call blocks so reloads show
		// the same steps the user saw live (§2.3-B).
		for _, h := range hosted {
			allBlocks = append(allBlocks, UnifiedBlock{
				Kind: "tool_call", ToolName: h.Name, ToolID: h.ID, Summary: h.Summary,
			})
		}
		if text != "" {
			allText.WriteString(text)
			allBlocks = append(allBlocks, UnifiedBlock{Kind: "text", Text: text})
		}
		if len(outputItems) > 0 {
			input = append(input, outputItems...)
		} else if text != "" {
			// Compatibility fallback for OpenAI-compatible gateways that stream
			// deltas but omit response.completed.output.
			input = append(input, responsesEasyInputMessage("assistant", text))
		}

		if len(calls) == 0 {
			raw, _ := json.Marshal(input[historyLen:])
			return &UnifiedResult{
				Blocks:          allBlocks,
				Raw:             raw,
				StopReason:      "end_turn",
				Usage:           usage,
				Citations:       allCitations,
				GeneratedImages: allGeneratedImages,
			}, nil
		}

		if req.Private {
			return &UnifiedResult{Blocks: allBlocks, Usage: usage}, ErrPrivateTools
		}
		// Insert the function_call items the model emitted (echo them back
		// alongside their outputs — required by the Responses protocol). Official
		// OpenAI responses include those items in response.output; keep this manual
		// path only for compatible gateways that omit the completed output list.
		replayedCallIDs := responseOutputFunctionCallIDs(outputItems)
		for _, c := range calls {
			if replayedCallIDs[c.ID] {
				continue
			}
			input = append(input, map[string]any{
				"type":    "function_call",
				"call_id": c.ID,
				"name":    c.Name,
				"status":  "completed",
				// Responses requires `arguments` to be a JSON STRING. Passing
				// json.RawMessage serialises it as an OBJECT and the API rejects
				// it with "expected a string, got an object" on input[N].arguments.
				"arguments": string(c.Input),
			})
		}

		// Execute tools concurrently, then feed function_call_output items.
		specs := make([]toolCallSpec, len(calls))
		for j, c := range calls {
			specs[j] = toolCallSpec{ID: c.ID, Name: c.Name, Input: c.Input}
		}
		results := runToolsConcurrent(ctx, tools, specs, onEvent)
		batchFinalizationErr := toolBatchFinalization(ctx, results)
		for j, c := range calls {
			r := results[j]
			out := r.Output
			status := "complete"
			if r.Err != nil {
				status = "error"
				out = publicToolErrorOutput(r.Err, ctx)
			}
			allCitations = append(allCitations, r.Citations...)
			onEvent(SseEvent{Type: "tool_result", Name: c.Name, ID: c.ID, Summary: truncate(out, toolResultSummaryTruncationOpenAI), Status: status})
			allBlocks = append(allBlocks, UnifiedBlock{
				Kind: "tool_call", ToolName: c.Name, ToolID: c.ID,
				Input: c.Input, Summary: truncate(out, toolResultSummaryTruncationOpenAI),
			})
			allBlocks = append(allBlocks, canonicalToolOutputBlock(c.Name, c.ID, out, status))
			input = append(input, map[string]any{
				"type":    "function_call_output",
				"call_id": c.ID,
				"output":  out,
			})
		}
		if batchFinalizationErr != nil {
			finalizationPending = batchFinalizationErr
		} else if i+1 >= maxIter {
			finalizationPending = &ErrToolBudgetExceeded{Kind: "iterations", Limit: maxIter}
		}
	}
	raw, _ := json.Marshal(input[historyLen:])
	return &UnifiedResult{
		Blocks:          allBlocks,
		Raw:             raw,
		StopReason:      "max_iterations",
		Usage:           usage,
		Citations:       allCitations,
		GeneratedImages: allGeneratedImages,
	}, nil
}

func decodeHostedGeneratedImages(hosted []hostedToolCall) ([]hostedToolCall, []GeneratedImage, error) {
	images := make([]GeneratedImage, 0, len(hosted))
	var decodeErrors []error
	for i := range hosted {
		if hosted[i].Name != "image_generation" {
			continue
		}
		encoded := hosted[i].ImageBase64
		hosted[i].ImageBase64 = ""
		if encoded == "" {
			if strings.EqualFold(hosted[i].Status, "completed") {
				hosted[i].Summary = "The hosted image result was missing."
				decodeErrors = append(decodeErrors, fmt.Errorf("hosted image result %q was missing", hosted[i].ID))
			}
			continue
		}
		data, err := base64.StdEncoding.DecodeString(encoded)
		if err != nil {
			hosted[i].Summary = "The hosted image result could not be decoded."
			decodeErrors = append(decodeErrors, fmt.Errorf("decode hosted image result %q: %w", hosted[i].ID, err))
			continue
		}
		if len(data) == 0 {
			hosted[i].Summary = "The hosted image result was empty."
			decodeErrors = append(decodeErrors, fmt.Errorf("hosted image result %q was empty", hosted[i].ID))
			continue
		}
		mimeType := providerImageMIMEFromBytes(data)
		if mimeType == "" {
			hosted[i].Summary = "The hosted image result had an unsupported format."
			decodeErrors = append(decodeErrors, fmt.Errorf("hosted image result %q had an unsupported format", hosted[i].ID))
			continue
		}
		hosted[i].Summary = mimeType
		images = append(images, GeneratedImage{Data: data, MimeType: mimeType, SourceID: hosted[i].ID})
	}
	return hosted, images, errors.Join(decodeErrors...)
}

// readOpenAIResponsesStream consumes the Responses SSE event stream. The event
// taxonomy is:
//   - response.output_text.delta — final-answer text, or commentary when its
//     parent message carries phase=commentary
//   - response.reasoning_summary_text.delta — reasoning summary delta (forward
//     as thinking_delta so the collapsed pane updates live)
//   - response.output_item.added (type=function_call) — start of a tool call
//   - response.function_call_arguments.delta — partial JSON for tool args
//   - response.completed — final response with usage + finalized items
//
// The function returns the joined visible text, the parsed function-call list,
// usage, and the finalized response.output items needed to continue stateless
// Responses tool loops.
func readOpenAIResponsesStream(body io.Reader, onEvent func(SseEvent)) (string, string, []openAIToolCall, []hostedToolCall, []Citation, Usage, []map[string]any, error) {
	scanner := newResponseLineScanner(body)
	text := strings.Builder{}
	reasoning := strings.Builder{}
	usage := Usage{}
	// Web-search citations: inline url_citation annotations + the sources the
	// hosted web_search_call consulted (via include). Deduped by URL, emitted
	// live, and returned for persistence.
	var citations []Citation
	seenCite := map[string]bool{}
	addCitation := func(url, title, snippet string) {
		url = strings.TrimSpace(url)
		if url == "" || seenCite[url] {
			return
		}
		seenCite[url] = true
		c := Citation{
			ID:      fmt.Sprintf("oac%d", len(citations)+1),
			Index:   len(citations) + 1,
			Title:   strings.TrimSpace(title),
			URL:     url,
			Snippet: strings.TrimSpace(snippet),
			Source:  "web",
		}
		citations = append(citations, c)
		onEvent(SseEvent{Type: "citation", Citation: &c})
	}
	callsByItem := map[string]*openAIResponseCallBuf{} // item_id -> buffer
	order := []string{}
	hostedByItem := map[string]*hostedToolCall{} // item_id → hosted tool round
	hostedOrder := []string{}
	hostedStarted := map[string]bool{}
	outputByItem := map[string]*responsesOutputItem{} // item_id -> progressive output item
	outputOrder := []string{}
	outputSeen := map[string]bool{}
	outputIndexByItem := map[string]int{}
	outputDone := map[string]bool{}
	completedOutput := []map[string]any{}
	ensureOutput := func(itemID, itemType string) *responsesOutputItem {
		if itemID == "" {
			return nil
		}
		if existing := outputByItem[itemID]; existing != nil {
			if itemType != "" && existing.stringField("type") == "" {
				existing.setString("type", itemType)
			}
			return existing
		}
		item := newResponsesOutputItem(itemID, itemType)
		outputByItem[itemID] = item
		return item
	}
	rememberOutput := func(itemID string, outputIndex any) {
		if itemID == "" {
			return
		}
		if !outputSeen[itemID] {
			outputSeen[itemID] = true
			outputOrder = append(outputOrder, itemID)
		}
		if index, ok := responsesNonnegativeInteger(outputIndex); ok {
			outputIndexByItem[itemID] = index
		}
	}
	ensureCall := func(itemID string) (*openAIResponseCallBuf, bool) {
		if itemID == "" {
			return nil, false
		}
		if existing := callsByItem[itemID]; existing != nil {
			return existing, false
		}
		call := &openAIResponseCallBuf{}
		callsByItem[itemID] = call
		order = append(order, itemID)
		return call, true
	}
	updateCall := func(call *openAIResponseCallBuf, item map[string]any) {
		if call == nil || item == nil {
			return
		}
		if callID, _ := item["call_id"].(string); callID != "" {
			call.ID = callID
		}
		if name, _ := item["name"].(string); name != "" {
			call.Name = name
		}
	}
	emitCallStart := func(call *openAIResponseCallBuf, itemID string) {
		if call == nil || call.Started || call.Name == "" {
			return
		}
		call.Started = true
		callID := call.ID
		if callID == "" {
			callID = itemID
		}
		onEvent(SseEvent{Type: "tool_start", Name: call.Name, ID: callID})
	}
	ensureHosted := func(itemID, itemType string) *hostedToolCall {
		if itemID == "" || !strings.HasSuffix(itemType, "_call") || itemType == "function_call" {
			return nil
		}
		if existing := hostedByItem[itemID]; existing != nil {
			return existing
		}
		h := &hostedToolCall{ID: itemID, Name: hostedToolName(itemType), ImagePartialIndex: -1}
		hostedByItem[itemID] = h
		hostedOrder = append(hostedOrder, itemID)
		return h
	}
	captureHostedImage := func(item map[string]any) {
		itemID, _ := item["id"].(string)
		itemType, _ := item["type"].(string)
		h := ensureHosted(itemID, itemType)
		if h == nil || itemType != "image_generation_call" {
			return
		}
		if status, _ := item["status"].(string); status != "" {
			h.Status = status
		}
		if result, _ := item["result"].(string); result != "" {
			h.ImageBase64 = result
			h.ImagePartialIndex = int(^uint(0) >> 1)
		}
		// The durable artifact is the source of truth. Persisting this field would
		// duplicate several megabytes in messages.raw and every replay request.
		delete(item, "result")
	}
	streamedParts := map[string]bool{}
	partKey := func(kind, itemID string, index int) string {
		return fmt.Sprintf("%s\x00%s\x00%d", kind, itemID, index)
	}
	emitPartDelta := func(kind, itemID string, index int, value string) {
		if value == "" {
			return
		}
		streamedParts[partKey(kind, itemID, index)] = true
		switch kind {
		case "reasoning", "summary", "commentary":
			reasoning.WriteString(value)
			onEvent(SseEvent{Type: "thinking_delta", Text: value})
		default:
			text.WriteString(value)
			onEvent(SseEvent{Type: "text_delta", Text: value})
		}
	}
	emitPartDoneFallback := func(kind, itemID string, index int, value string) {
		key := partKey(kind, itemID, index)
		if streamedParts[key] {
			return
		}
		emitPartDelta(kind, itemID, index, value)
	}
	outputTextKind := func(itemID string) string {
		if item := outputByItem[itemID]; item != nil && responsesPhaseIsCommentary(item.stringField("phase")) {
			return "commentary"
		}
		return "output"
	}
	hostedResultEmitted := map[string]bool{}
	finishHosted := func(item map[string]any) {
		itemID, _ := item["id"].(string)
		h := hostedByItem[itemID]
		if h == nil || hostedResultEmitted[itemID] {
			return
		}
		status := "complete"
		if s, _ := item["status"].(string); s != "" && s != "completed" {
			status = "error"
		}
		if action, _ := item["action"].(map[string]any); action != nil {
			if sources, ok := jsonArrayItems(action["sources"]); ok {
				for _, source := range sources {
					sourceMap, _ := source.(map[string]any)
					if sourceMap == nil {
						continue
					}
					url, _ := sourceMap["url"].(string)
					title, _ := sourceMap["title"].(string)
					addCitation(url, title, "")
				}
			}
		}
		hostedResultEmitted[itemID] = true
		onEvent(SseEvent{Type: "tool_result", Name: h.Name, ID: itemID, Status: status})
	}
	appendTerminalText := func(builder *strings.Builder, completedText, eventType string) {
		if completedText == "" {
			return
		}
		current := builder.String()
		delta := ""
		switch {
		case current == "":
			delta = completedText
		case strings.HasPrefix(completedText, current):
			delta = strings.TrimPrefix(completedText, current)
		}
		if delta == "" {
			return
		}
		builder.WriteString(delta)
		onEvent(SseEvent{Type: eventType, Text: delta})
	}
	captureTerminalResponse := func(response map[string]any, completed bool) {
		if response == nil {
			return
		}
		if responseUsage, ok := response["usage"].(map[string]any); ok {
			updateOpenAIUsage(&usage, responseUsage, true)
		}
		output, hasOutput := jsonArrayItems(response["output"])
		if !hasOutput {
			return
		}
		completedOutput = completedOutput[:0]
		for terminalIndex, raw := range output {
			incoming, _ := raw.(map[string]any)
			if incoming == nil {
				continue
			}
			itemID, _ := incoming["id"].(string)
			itemType, _ := incoming["type"].(string)
			captureHostedImage(incoming)
			item := ensureOutput(itemID, itemType)
			if item == nil {
				item = newResponsesOutputItem("", itemType)
			}
			item.merge(incoming, responsesOutputTerminal)
			status, hasStatus := incoming["status"].(string)
			if completed && (!hasStatus || status == "") && item.stringField("status") == "in_progress" {
				item.setString("status", "completed")
			}
			if !completed && (!hasStatus || status == "") && !item.itemDone &&
				(item.stringField("status") == "" || item.stringField("status") == "in_progress") {
				item.setString("status", "incomplete")
			}
			if itemID != "" {
				rememberOutput(itemID, nil)
				if _, hasIndex := outputIndexByItem[itemID]; !hasIndex {
					outputIndexByItem[itemID] = terminalIndex
				}
			}
			if itemType == "function_call" {
				call, _ := ensureCall(itemID)
				if call != nil {
					updateCall(call, incoming)
					if arguments := item.stringField("arguments"); arguments != "" {
						call.setArguments(arguments)
					}
					if completed {
						call.Complete = status == "" || status == "completed"
					} else if hasStatus && status != "" {
						call.Complete = status == "completed"
					} else if !call.ItemDone {
						call.Complete = false
					}
					emitCallStart(call, itemID)
				}
			}
			if strings.HasSuffix(itemType, "_call") && itemType != "function_call" {
				h := ensureHosted(itemID, itemType)
				if h != nil {
					if !hostedStarted[itemID] {
						hostedStarted[itemID] = true
						onEvent(SseEvent{Type: "tool_start", Name: h.Name, ID: itemID})
					}
					if status != "" {
						h.Status = status
					} else if completed && h.Status == "" {
						h.Status = "completed"
					}
					finishHosted(incoming)
				}
			}
			completedOutput = append(completedOutput, item.snapshot())
		}
		appendTerminalText(&text, responsesVisibleText(completedOutput), "text_delta")
		appendTerminalText(&reasoning, responsesThinkingText(completedOutput), "thinking_delta")
	}
	sawEvent := false
	terminal := false
	seenSequence := map[int]bool{}
responseLoop:
	for scanner.Scan() {
		line := scanner.Text()
		if !strings.HasPrefix(line, "data:") {
			continue
		}
		payload := strings.TrimSpace(strings.TrimPrefix(line, "data:"))
		if payload == "" {
			continue
		}
		if payload == "[DONE]" {
			terminal = true
			break
		}
		var ev map[string]any
		if err := json.Unmarshal([]byte(payload), &ev); err != nil {
			calls, hosted, outputItems := finalizeOpenAIResponsesStream(callsByItem, order, hostedByItem, hostedOrder, outputByItem, outputOrder, outputIndexByItem, outputDone, completedOutput, true)
			return text.String(), reasoning.String(), calls, hosted, citations, usage, outputItems,
				fmt.Errorf("openai responses stream invalid JSON: %w", err)
		}
		if rawSequence, exists := ev["sequence_number"]; exists {
			if sequence, ok := responsesNonnegativeInteger(rawSequence); ok {
				if seenSequence[sequence] {
					continue
				}
				seenSequence[sequence] = true
			}
		}
		if streamErr := openAIResponsesStreamError(ev); streamErr != nil {
			calls, hosted, outputItems := finalizeOpenAIResponsesStream(callsByItem, order, hostedByItem, hostedOrder, outputByItem, outputOrder, outputIndexByItem, outputDone, completedOutput, true)
			return text.String(), reasoning.String(), calls, hosted, citations, usage, outputItems, streamErr
		}
		typ, _ := ev["type"].(string)
		switch typ {
		case "response.output_text.delta", "response.output_text.done":
			sawEvent = true
			itemID, _ := ev["item_id"].(string)
			index, _ := responsesNonnegativeInteger(ev["content_index"])
			valueKey := "delta"
			appendText := true
			if typ == "response.output_text.done" {
				valueKey = "text"
				appendText = false
			}
			value, _ := ev[valueKey].(string)
			if item := ensureOutput(itemID, "message"); item != nil {
				if item.stringField("role") == "" {
					item.setString("role", "assistant")
				}
				if phase, _ := ev["phase"].(string); phase != "" && item.stringField("phase") == "" {
					item.setString("phase", phase)
				}
				item.mergePart("content", index, map[string]any{"type": "output_text"}, "text", value, appendText)
				rememberOutput(itemID, ev["output_index"])
			}
			kind := outputTextKind(itemID)
			if appendText {
				emitPartDelta(kind, itemID, index, value)
			} else {
				emitPartDoneFallback(kind, itemID, index, value)
			}
		case "response.refusal.delta", "response.refusal.done":
			sawEvent = true
			itemID, _ := ev["item_id"].(string)
			index, _ := responsesNonnegativeInteger(ev["content_index"])
			valueKey := "delta"
			appendText := true
			if typ == "response.refusal.done" {
				valueKey = "refusal"
				appendText = false
			}
			value, _ := ev[valueKey].(string)
			if item := ensureOutput(itemID, "message"); item != nil {
				if item.stringField("role") == "" {
					item.setString("role", "assistant")
				}
				item.mergePart("content", index, map[string]any{"type": "refusal"}, "refusal", value, appendText)
				rememberOutput(itemID, ev["output_index"])
			}
			if appendText {
				emitPartDelta("refusal", itemID, index, value)
			} else {
				emitPartDoneFallback("refusal", itemID, index, value)
			}
		case "response.reasoning_summary_text.delta", "response.reasoning_summary_text.done":
			sawEvent = true
			itemID, _ := ev["item_id"].(string)
			index, _ := responsesNonnegativeInteger(ev["summary_index"])
			valueKey := "delta"
			appendText := true
			if typ == "response.reasoning_summary_text.done" {
				valueKey = "text"
				appendText = false
			}
			value, _ := ev[valueKey].(string)
			if item := ensureOutput(itemID, "reasoning"); item != nil {
				item.mergePart("summary", index, map[string]any{"type": "summary_text"}, "text", value, appendText)
				rememberOutput(itemID, ev["output_index"])
			}
			if appendText {
				emitPartDelta("summary", itemID, index, value)
			} else {
				emitPartDoneFallback("summary", itemID, index, value)
			}
		case "response.reasoning.delta":
			sawEvent = true
			if value, _ := ev["delta"].(string); value != "" {
				emitPartDelta("reasoning", "", 0, value)
			}
		case "response.reasoning_text.delta", "response.reasoning_text.done":
			sawEvent = true
			itemID, _ := ev["item_id"].(string)
			index, _ := responsesNonnegativeInteger(ev["content_index"])
			valueKey := "delta"
			appendText := true
			if typ == "response.reasoning_text.done" {
				valueKey = "text"
				appendText = false
			}
			value, _ := ev[valueKey].(string)
			if item := ensureOutput(itemID, "reasoning"); item != nil {
				item.mergePart("content", index, map[string]any{"type": "reasoning_text"}, "text", value, appendText)
				rememberOutput(itemID, ev["output_index"])
			}
			if appendText {
				emitPartDelta("reasoning", itemID, index, value)
			} else {
				emitPartDoneFallback("reasoning", itemID, index, value)
			}
		case "response.reasoning_summary_part.added", "response.reasoning_summary_part.done":
			sawEvent = true
			part, _ := ev["part"].(map[string]any)
			itemID, _ := ev["item_id"].(string)
			index, _ := responsesNonnegativeInteger(ev["summary_index"])
			if item := ensureOutput(itemID, "reasoning"); item != nil && part != nil {
				item.mergePart("summary", index, part, "", "", false)
				rememberOutput(itemID, ev["output_index"])
			}
			if typ == "response.reasoning_summary_part.done" {
				value, _ := part["text"].(string)
				emitPartDoneFallback("summary", itemID, index, value)
			}
		case "response.content_part.added", "response.content_part.done":
			sawEvent = true
			part, _ := ev["part"].(map[string]any)
			partType, _ := part["type"].(string)
			itemID, _ := ev["item_id"].(string)
			index, _ := responsesNonnegativeInteger(ev["content_index"])
			defaultType := "message"
			if partType == "reasoning_text" {
				defaultType = "reasoning"
			}
			if item := ensureOutput(itemID, defaultType); item != nil && part != nil {
				if defaultType == "message" && item.stringField("role") == "" {
					item.setString("role", "assistant")
				}
				item.mergePart("content", index, part, "", "", false)
				rememberOutput(itemID, ev["output_index"])
			}
			if typ == "response.content_part.done" {
				switch partType {
				case "reasoning_text":
					value, _ := part["text"].(string)
					emitPartDoneFallback("reasoning", itemID, index, value)
				case "output_text":
					value, _ := part["text"].(string)
					emitPartDoneFallback("output", itemID, index, value)
				case "refusal":
					value, _ := part["refusal"].(string)
					emitPartDoneFallback("refusal", itemID, index, value)
				}
			}
		case "response.output_text.annotation.added":
			sawEvent = true
			// Inline web-search citations the model attached to the answer text.
			if ann, _ := ev["annotation"].(map[string]any); ann != nil {
				if at, _ := ann["type"].(string); at == "url_citation" {
					url, _ := ann["url"].(string)
					title, _ := ann["title"].(string)
					addCitation(url, title, "")
				}
			}
		case "response.output_item.added":
			sawEvent = true
			it, _ := ev["item"].(map[string]any)
			if it == nil {
				continue
			}
			itemID, _ := it["id"].(string)
			t, _ := it["type"].(string)
			captureHostedImage(it)
			if item := ensureOutput(itemID, t); item != nil {
				item.merge(it, responsesOutputAdded)
				rememberOutput(itemID, ev["output_index"])
			}
			if t == "function_call" {
				call, _ := ensureCall(itemID)
				updateCall(call, it)
				emitCallStart(call, itemID)
			} else if strings.HasSuffix(t, "_call") {
				// §2.3-B OpenAI-hosted tool round (web_search_call, …). OpenAI
				// runs it server-side; surface a live tool step to the UI.
				h := ensureHosted(itemID, t)
				if h == nil {
					continue
				}
				if !hostedStarted[itemID] {
					hostedStarted[itemID] = true
					onEvent(SseEvent{Type: "tool_start", Name: h.Name, ID: itemID})
				}
			}
		case "response.output_item.done":
			sawEvent = true
			it, _ := ev["item"].(map[string]any)
			if it == nil {
				continue
			}
			itemID, _ := it["id"].(string)
			itemType, _ := it["type"].(string)
			captureHostedImage(it)
			if item := ensureOutput(itemID, itemType); item != nil {
				item.merge(it, responsesOutputDone)
				if _, hasStatus := it["status"]; !hasStatus && item.stringField("status") == "in_progress" {
					item.setString("status", "completed")
				}
				rememberOutput(itemID, ev["output_index"])
				outputDone[itemID] = true
			}
			if itemType == "function_call" {
				call, _ := ensureCall(itemID)
				updateCall(call, it)
				if arguments, _ := it["arguments"].(string); arguments != "" {
					call.setArguments(arguments)
					if item := outputByItem[itemID]; item != nil {
						item.setString("arguments", arguments)
					}
				}
				status, _ := it["status"].(string)
				call.ItemDone = true
				call.Complete = status == "" || status == "completed"
				emitCallStart(call, itemID)
			}
			finishHosted(it)
		case "response.image_generation_call.partial_image":
			sawEvent = true
			itemID, _ := ev["item_id"].(string)
			h := ensureHosted(itemID, "image_generation_call")
			if h == nil {
				continue
			}
			partial, _ := ev["partial_image_b64"].(string)
			if partial == "" {
				partial, _ = ev["partial_image"].(string)
			}
			if partial == "" {
				partial, _ = ev["b64_json"].(string)
			}
			index := intOf(ev["partial_image_index"])
			if partial != "" && index >= h.ImagePartialIndex {
				h.ImageBase64 = partial
				h.ImagePartialIndex = index
			}
		case "response.function_call_arguments.delta":
			sawEvent = true
			itemID, _ := ev["item_id"].(string)
			call, _ := ensureCall(itemID)
			if call == nil {
				continue
			}
			rememberOutput(itemID, ev["output_index"])
			if delta, _ := ev["delta"].(string); delta != "" {
				call.Args.WriteString(delta)
				item := ensureOutput(itemID, "function_call")
				item.setString("arguments", call.Args.String())
				onEvent(SseEvent{Type: "tool_input", ID: call.ID, Name: call.Name, PartialJson: delta})
			}
		case "response.function_call_arguments.done":
			sawEvent = true
			itemID, _ := ev["item_id"].(string)
			call, _ := ensureCall(itemID)
			if call == nil {
				continue
			}
			rememberOutput(itemID, ev["output_index"])
			if arguments, ok := ev["arguments"].(string); ok {
				call.setArguments(arguments)
				item := ensureOutput(itemID, "function_call")
				item.setString("arguments", arguments)
			}
		case "response.completed":
			sawEvent = true
			terminal = true
			response, _ := ev["response"].(map[string]any)
			captureTerminalResponse(response, true)
			// response.completed is terminal by protocol. Relays occasionally append
			// a bogus response.failed/error while closing; it must not replay a
			// completed (and potentially billable hosted-tool) request.
			break responseLoop
		case "response.failed":
			r, _ := ev["response"].(map[string]any)
			if r != nil {
				if errObj, ok := r["error"].(map[string]any); ok {
					msg, _ := errObj["message"].(string)
					calls, hosted, outputItems := finalizeOpenAIResponsesStream(callsByItem, order, hostedByItem, hostedOrder, outputByItem, outputOrder, outputIndexByItem, outputDone, completedOutput, true)
					return text.String(), reasoning.String(), calls, hosted, citations, usage, outputItems, fmt.Errorf("openai responses error: %s", msg)
				}
			}
			calls, hosted, outputItems := finalizeOpenAIResponsesStream(callsByItem, order, hostedByItem, hostedOrder, outputByItem, outputOrder, outputIndexByItem, outputDone, completedOutput, true)
			return text.String(), reasoning.String(), calls, hosted, citations, usage, outputItems, fmt.Errorf("openai responses failed")
		case "response.incomplete":
			// Incomplete is a valid terminal response (for example a configured
			// max-output limit), not a channel transport/protocol failure.
			sawEvent = true
			terminal = true
			response, _ := ev["response"].(map[string]any)
			captureTerminalResponse(response, false)
			break responseLoop
		}
	}
	calls, hosted, outputItems := finalizeOpenAIResponsesStream(callsByItem, order, hostedByItem, hostedOrder, outputByItem, outputOrder, outputIndexByItem, outputDone, completedOutput, !terminal)
	if err := scanner.Err(); err != nil && !terminal {
		return text.String(), reasoning.String(), calls, hosted, citations, usage, outputItems, err
	}
	if !sawEvent {
		return text.String(), reasoning.String(), calls, hosted, citations, usage, outputItems, invalidProviderStream("openai responses", "empty response")
	}
	if !terminal {
		return text.String(), reasoning.String(), calls, hosted, citations, usage, outputItems, invalidProviderStream("openai responses", "response ended before a terminal event")
	}
	return text.String(), reasoning.String(), calls, hosted, citations, usage, outputItems, nil
}

func responsesNonnegativeInteger(value any) (int, bool) {
	maxInt := int64(^uint(0) >> 1)
	switch number := value.(type) {
	case int:
		return number, number >= 0
	case int32:
		return int(number), number >= 0
	case int64:
		if number < 0 || number > maxInt {
			return 0, false
		}
		return int(number), true
	case float64:
		if number < 0 || number > float64(maxInt) {
			return 0, false
		}
		integer := int(number)
		return integer, float64(integer) == number
	default:
		return 0, false
	}
}

func orderedResponsesItemIDs(order []string, outputIndexByItem map[string]int) []string {
	type positionedID struct {
		id       string
		first    int
		index    int
		hasIndex bool
	}
	seen := map[string]bool{}
	positioned := make([]positionedID, 0, len(order))
	for first, itemID := range order {
		if itemID == "" || seen[itemID] {
			continue
		}
		seen[itemID] = true
		index, hasIndex := outputIndexByItem[itemID]
		positioned = append(positioned, positionedID{id: itemID, first: first, index: index, hasIndex: hasIndex})
	}
	sort.SliceStable(positioned, func(i, j int) bool {
		left, right := positioned[i], positioned[j]
		if left.hasIndex && right.hasIndex && left.index != right.index {
			return left.index < right.index
		}
		if left.hasIndex != right.hasIndex {
			return left.hasIndex
		}
		return left.first < right.first
	})
	result := make([]string, 0, len(positioned))
	for _, positionedItem := range positioned {
		result = append(result, positionedItem.id)
	}
	return result
}

func responsesPhaseIsCommentary(phase string) bool {
	return strings.EqualFold(strings.TrimSpace(phase), "commentary")
}

func responsesMessageText(item map[string]any) string {
	var text strings.Builder
	parts, _ := jsonArrayItems(item["content"])
	for _, rawPart := range parts {
		part, _ := rawPart.(map[string]any)
		switch partType, _ := part["type"].(string); partType {
		case "output_text":
			value, _ := part["text"].(string)
			text.WriteString(value)
		case "refusal":
			value, _ := part["refusal"].(string)
			text.WriteString(value)
		}
	}
	return text.String()
}

func responsesVisibleText(items []map[string]any) string {
	var text strings.Builder
	for _, item := range items {
		if itemType, _ := item["type"].(string); itemType != "message" {
			continue
		}
		phase, _ := item["phase"].(string)
		if responsesPhaseIsCommentary(phase) {
			continue
		}
		text.WriteString(responsesMessageText(item))
	}
	return text.String()
}

func responsesThinkingText(items []map[string]any) string {
	var text strings.Builder
	for _, item := range items {
		itemType, _ := item["type"].(string)
		switch itemType {
		case "reasoning":
			text.WriteString(responsesReasoningText([]map[string]any{item}))
		case "message":
			phase, _ := item["phase"].(string)
			if responsesPhaseIsCommentary(phase) {
				text.WriteString(responsesMessageText(item))
			}
		}
	}
	return text.String()
}

func responsesReasoningText(items []map[string]any) string {
	var text strings.Builder
	for _, item := range items {
		if itemType, _ := item["type"].(string); itemType != "reasoning" {
			continue
		}
		before := text.Len()
		content, _ := jsonArrayItems(item["content"])
		for _, rawPart := range content {
			part, _ := rawPart.(map[string]any)
			if partType, _ := part["type"].(string); partType == "reasoning_text" {
				value, _ := part["text"].(string)
				text.WriteString(value)
			}
		}
		if text.Len() != before {
			continue
		}
		summary, _ := jsonArrayItems(item["summary"])
		for _, rawPart := range summary {
			part, _ := rawPart.(map[string]any)
			if partType, _ := part["type"].(string); partType == "summary_text" {
				value, _ := part["text"].(string)
				text.WriteString(value)
			}
		}
	}
	return text.String()
}

func finalizeOpenAIResponsesStream(
	callsByItem map[string]*openAIResponseCallBuf,
	order []string,
	hostedByItem map[string]*hostedToolCall,
	hostedOrder []string,
	outputByItem map[string]*responsesOutputItem,
	outputOrder []string,
	outputIndexByItem map[string]int,
	outputDone map[string]bool,
	completedOutput []map[string]any,
	includeIncompleteCalls bool,
) ([]openAIToolCall, []hostedToolCall, []map[string]any) {
	calls := []openAIToolCall{}
	for _, itemID := range orderedResponsesItemIDs(order, outputIndexByItem) {
		call := callsByItem[itemID]
		if call == nil || (!call.Complete && !includeIncompleteCalls) || call.ID == "" || call.Name == "" {
			continue
		}
		arguments := strings.TrimSpace(call.Args.String())
		if arguments == "" {
			arguments = "{}"
		}
		calls = append(calls, openAIToolCall{ID: call.ID, Name: call.Name, Input: json.RawMessage(arguments)})
	}
	hosted := []hostedToolCall{}
	seenHosted := map[string]bool{}
	for _, itemID := range hostedOrder {
		if itemID == "" || seenHosted[itemID] {
			continue
		}
		seenHosted[itemID] = true
		if hostedCall := hostedByItem[itemID]; hostedCall != nil {
			hosted = append(hosted, *hostedCall)
		}
	}

	orderedOutput := orderedResponsesItemIDs(outputOrder, outputIndexByItem)
	outputItems := make([]map[string]any, 0, len(completedOutput)+len(orderedOutput))
	if len(completedOutput) > 0 {
		terminalByID := map[string]map[string]any{}
		for _, item := range completedOutput {
			if itemID, _ := item["id"].(string); itemID != "" {
				terminalByID[itemID] = item
			}
		}
		seenOutput := map[string]bool{}
		for _, itemID := range orderedOutput {
			if terminalItem := terminalByID[itemID]; terminalItem != nil {
				outputItems = append(outputItems, terminalItem)
				seenOutput[itemID] = true
				continue
			}
			if outputDone[itemID] {
				if item := outputByItem[itemID]; item != nil {
					outputItems = append(outputItems, item.snapshot())
					seenOutput[itemID] = true
				}
			}
		}
		for _, item := range completedOutput {
			itemID, _ := item["id"].(string)
			if itemID == "" || !seenOutput[itemID] {
				outputItems = append(outputItems, item)
			}
		}
	} else {
		for _, itemID := range orderedOutput {
			if item := outputByItem[itemID]; item != nil {
				outputItems = append(outputItems, item.snapshot())
			}
		}
	}
	return calls, hosted, prepareResponsesReplayItems(outputItems)
}

// parseResponsesOutput is retained for callers that need a non-streaming JSON
// decode of a /v1/responses payload (e.g. tests, batch jobs). The streaming
// path uses readOpenAIResponsesStream instead.
func parseResponsesOutput(b []byte) (string, []openAIToolCall, Usage) {
	var parsed struct {
		Output []struct {
			Type    string `json:"type"`
			Content []struct {
				Type string `json:"type"`
				Text string `json:"text"`
			} `json:"content"`
			CallID    string          `json:"call_id"`
			ID        string          `json:"id"`
			Name      string          `json:"name"`
			Arguments json.RawMessage `json:"arguments"`
		} `json:"output"`
		Usage map[string]any `json:"usage"`
	}
	if err := json.Unmarshal(b, &parsed); err != nil {
		return "", nil, Usage{}
	}
	text := ""
	calls := []openAIToolCall{}
	for _, item := range parsed.Output {
		switch item.Type {
		case "message":
			for _, c := range item.Content {
				if c.Type == "output_text" {
					text += c.Text
				}
			}
		case "function_call":
			id := item.CallID
			if id == "" {
				id = item.ID
			}
			args := item.Arguments
			if len(args) == 0 {
				args = json.RawMessage("{}")
			}
			calls = append(calls, openAIToolCall{ID: id, Name: item.Name, Input: args})
		}
	}
	usage := Usage{}
	updateOpenAIUsage(&usage, parsed.Usage, true)
	return text, calls, usage
}
