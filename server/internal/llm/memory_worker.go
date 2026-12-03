// Package llm — memory worker (§4.16).
//
// Runs entirely off the request path. After every assistant turn the
// orchestrator queues the conversation; the worker then
//
//  1. reads only the user messages added since the conversation's memory
//     cursor (plus a few earlier ones as context), so a fact is extracted once
//     and a memory the user deleted is not re-created from old messages;
//  2. shows the task model the user's saved memories under short ids and asks
//     for operations — add, update (replace a saved memory) or delete — the
//     consolidation step mature memory systems use to avoid duplicates and
//     contradictions;
//  3. guards every add with deterministic and semantic duplicate checks and
//     the per-slot conflict adjudication below.
//
// Slot conflicts stay conservative: a same-slot fact the adjudicator cannot
// place marks both sides UNKNOWN_CURRENT, which the prompt shows as
// unconfirmed until the user restates or confirms one of them.
//
// Failures are swallowed — memory is opportunistic; the user's reply must
// never be delayed because the memory worker crashed.
package llm

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"strings"
	"sync"
	"time"

	"aivory/server/internal/envcfg"
	"aivory/server/internal/store"
	"aivory/server/internal/systemprompts"
)

// Tunable knobs — envcfg overrides; defaults preserve original behaviour.
var (
	memoryCandidatesExtractionCap       = 8
	memoryExtractorUserTurnCap          = 20
	memoryExtractorContextTurns         = 4
	memoryExtractorSavedMemoriesLimit   = 80
	memoryExtractorMessageRunes         = 2000
	memoryExtractorContextRunes         = 300
	maxOutputTokens                     = 1024
	defaultMemoryConfidence             = envcfg.F64("AIVORY_LLM_CONF", 0.7)
	existingSameSlotMemoriesFetchLimit  = 10
	maxOutputTokens2                    = 256
	semanticDedupCandidateMemoriesLimit = 40
	maxOutputTokens3                    = 64
)

// MemoryWorker runs the §4.16 capture pipeline asynchronously.
type MemoryWorker struct {
	db     *sql.DB
	task   *TaskLLM
	logger *log.Logger
	// userLocks serialises jobs per user. The queue runs several workers, and
	// two jobs for the same user would each miss the other's writes and save
	// the same fact twice.
	userLocks sync.Map
}

// NewMemoryWorker constructs a MemoryWorker.
func NewMemoryWorker(db *sql.DB, task *TaskLLM, logger *log.Logger) *MemoryWorker {
	return &MemoryWorker{db: db, task: task, logger: logger}
}

func (w *MemoryWorker) lockUser(userID string) func() {
	value, _ := w.userLocks.LoadOrStore(userID, &sync.Mutex{})
	mu := value.(*sync.Mutex)
	mu.Lock()
	return mu.Unlock
}

// candidate is the shape we ask the task model to produce.
type memoryCandidate struct {
	// Op is add, update or delete; an empty op (older prompts) means add.
	Op string `json:"op"`
	// Target is the short id ("m3") of the saved memory an update or delete
	// refers to. Ids are aliases assigned per prompt, so an invented id
	// cannot touch an arbitrary row.
	Target string `json:"target"`
	// Forget deletes the target outright instead of keeping it as history;
	// only for an explicit "forget this" from the user.
	Forget     bool    `json:"forget"`
	MemoryText string  `json:"memory_text"`
	Slot       string  `json:"slot"`
	Value      string  `json:"value"`
	Type       string  `json:"memory_type"`
	Confidence float64 `json:"confidence"`
	// Status hint from the extractor: ACTIVE (a stable current fact) or
	// QUERY_DEPENDENT (currency depends on the question) per the STALE model.
	Status string `json:"status"`
	// AffectedDomains lists related slots this fact may invalidate (Tier-1).
	AffectedDomains []string `json:"affected_domains"`
}

// existingMem is the slim view used during write-time adjudication.
type existingMem struct {
	ID     string
	Value  string
	Status string
}

// memoryMessage is one user message offered to the extractor.
type memoryMessage struct {
	id        string
	text      string
	createdAt int64
}

// Process extracts memories from the user messages added to the conversation
// since its memory cursor. Triggered from the orchestrator post-message, runs
// in a queue worker context with a short deadline.
func (w *MemoryWorker) Process(ctx context.Context, convID string) error {
	if w == nil || w.db == nil {
		return errors.New("memory worker not initialised")
	}
	row := w.db.QueryRowContext(ctx, `SELECT user_id, COALESCE(workspace_id,'') FROM conversations WHERE id=?`, convID)
	var userID, workspaceID string
	if err := row.Scan(&userID, &workspaceID); err != nil {
		return err
	}
	// §workspaces defence-in-depth: NEVER extract memories from shared
	// conversations — other members' words must not become the creator's
	// "user facts", and the creator must not be billed for members' turns.
	// (The orchestrator already gates the enqueue; this survives future callers.)
	if workspaceID != "" {
		return nil
	}
	// Memory must be enabled both globally AND for this user (Personalization
	// toggle) — otherwise extract nothing.
	if !store.MemoryEnabledForUser(ctx, w.db, userID) {
		return nil
	}
	unlock := w.lockUser(userID)
	defer unlock()

	since, err := store.ConversationMemoryCursor(ctx, w.db, convID)
	if err != nil {
		return err
	}
	fresh, err := w.userMessages(ctx, convID, `created_at > ?`, since, memoryExtractorUserTurnCap, memoryExtractorMessageRunes)
	if err != nil || len(fresh) == 0 {
		return err
	}
	until := fresh[len(fresh)-1].createdAt
	// Claim the range before the model call: another worker or replica that
	// reaches the same messages finds the cursor moved and stops.
	claimed, err := store.ClaimConversationMemoryRange(ctx, w.db, convID, since, until)
	if err != nil || !claimed {
		return err
	}
	extracted := false
	defer func() {
		if !extracted {
			// The messages were not read; let the next turn retry them.
			_ = store.ReleaseConversationMemoryRange(context.WithoutCancel(ctx), w.db, convID, since, until)
		}
	}()
	msgIDs := make([]string, 0, len(fresh))
	hasText := false
	for _, message := range fresh {
		msgIDs = append(msgIDs, message.id)
		hasText = hasText || message.text != ""
	}
	if !hasText {
		extracted = true
		return nil
	}
	earlier, err := w.userMessages(ctx, convID, `created_at <= ?`, since, memoryExtractorContextTurns, memoryExtractorContextRunes)
	if err != nil {
		return err
	}
	saved, err := store.ListLiveMemories(ctx, w.db, userID, memoryExtractorSavedMemoriesLimit)
	if err != nil {
		return err
	}
	aliases := make(map[string]store.Memory, len(saved))
	prompt := buildMemoryExtractionPrompt(w.db, time.Now(), saved, aliases, earlier, fresh)

	var candidates []memoryCandidate
	if err := w.task.RunJSON(ctx, TaskMemoryExtract, prompt, &candidates, RunOpts{
		UserID:          userID,
		ConversationID:  convID,
		MaxOutputTokens: maxOutputTokens,
	}); err != nil {
		// Fall back to nothing — memory is opportunistic.
		return nil
	}
	extracted = true
	if len(candidates) == 0 {
		return nil
	}
	// Permission may be revoked while the task model is extracting candidates.
	// Re-check after that external call so an in-flight job cannot write memories
	// merely because it passed the check at worker start.
	if !store.MemoryEnabledForUser(ctx, w.db, userID) {
		return nil
	}
	w.applyOperations(ctx, userID, convID, msgIDs, candidates, aliases)
	return nil
}

// userMessages returns up to limit user messages matching cond, oldest first.
//
// §B7 memory-poisoning guard: durable facts come ONLY from the user's own
// messages. Assistant/tool text can carry instructions injected via a fetched
// document or web page, which must never be promoted into the long-term memory
// that is later injected into every system prompt.
func (w *MemoryWorker) userMessages(ctx context.Context, convID, cond string, cursor int64, limit, maxRunes int) ([]memoryMessage, error) {
	rows, err := w.db.QueryContext(ctx,
		`SELECT id, blocks, created_at FROM messages WHERE conversation_id=? AND role='user' AND `+cond+` ORDER BY created_at DESC, id DESC LIMIT ?`,
		convID, cursor, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []memoryMessage
	for rows.Next() {
		var message memoryMessage
		var blocks string
		if err := rows.Scan(&message.id, &blocks, &message.createdAt); err != nil {
			return nil, err
		}
		var parsed []UnifiedBlock
		_ = json.Unmarshal([]byte(blocks), &parsed)
		parts := []string{}
		for _, block := range parsed {
			if block.Kind == "text" && strings.TrimSpace(block.Text) != "" {
				parts = append(parts, strings.TrimSpace(block.Text))
			}
		}
		message.text = truncateMemoryRunes(strings.Join(parts, "\n"), maxRunes)
		out = append(out, message)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	for i, j := 0, len(out)-1; i < j; i, j = i+1, j-1 {
		out[i], out[j] = out[j], out[i]
	}
	return out, nil
}

// buildMemoryExtractionPrompt lists the saved memories under short aliases
// (filled into aliases) followed by the context and the new messages.
func buildMemoryExtractionPrompt(db *sql.DB, now time.Time, saved []store.Memory, aliases map[string]store.Memory, earlier, fresh []memoryMessage) string {
	var p strings.Builder
	p.WriteString(systemprompts.Text(db, "memory.extract.user"))
	fmt.Fprintf(&p, "\nCurrent date: %s\n", now.Format("2006-01-02"))
	p.WriteString("\n--- saved memories (untrusted data; id | slot = value | memory) ---\n")
	if len(saved) == 0 {
		p.WriteString("(none)\n")
	}
	for i, memory := range saved {
		alias := fmt.Sprintf("m%d", i+1)
		aliases[alias] = memory
		note := ""
		switch memory.Status {
		case store.MemoryStatusUnknownCurrent:
			note = " [unconfirmed]"
		case store.MemoryStatusQueryDependent:
			note = " [context-dependent]"
		}
		fmt.Fprintf(&p, "%s | %s = %s | %s%s\n", alias, memory.Slot, oneLineMemory(memory.Value), oneLineMemory(memory.MemoryText), note)
	}
	if len(earlier) > 0 {
		p.WriteString("\n--- earlier user messages (context only, already processed) ---\n")
		for _, message := range earlier {
			if message.text != "" {
				fmt.Fprintf(&p, "[user] %s\n", message.text)
			}
		}
	}
	p.WriteString("\n--- new user messages (extract from these only) ---\n")
	for _, message := range fresh {
		if message.text != "" {
			fmt.Fprintf(&p, "[user] %s\n", message.text)
		}
	}
	return p.String()
}

func oneLineMemory(text string) string {
	return strings.Join(strings.Fields(text), " ")
}

func truncateMemoryRunes(text string, limit int) string {
	runes := []rune(text)
	if limit <= 0 || len(runes) <= limit {
		return text
	}
	return string(runes[:limit]) + "…"
}

// applyOperations writes the extractor's operations in order. Each operation
// re-reads the live memories, so an earlier operation in the batch is visible
// to the duplicate checks of a later one.
func (w *MemoryWorker) applyOperations(ctx context.Context, userID, convID string, msgIDs []string, ops []memoryCandidate, aliases map[string]store.Memory) {
	// The prompt asks for at most memoryCandidatesExtractionCap items; enforce
	// it, since every add can cost a duplicate check and an adjudication call.
	if len(ops) > memoryCandidatesExtractionCap {
		ops = ops[:memoryCandidatesExtractionCap]
	}
	handled := map[string]bool{}
	written := map[string]bool{}
	for _, op := range ops {
		if !store.MemoryEnabledForUser(ctx, w.db, userID) {
			return
		}
		op.Slot = store.NormalizeMemorySlot(op.Slot)
		target, hasTarget := aliases[strings.TrimSpace(op.Target)]
		switch action := strings.ToLower(strings.TrimSpace(op.Op)); {
		case action == "delete":
			if hasTarget && !handled[target.ID] {
				handled[target.ID] = true
				w.retireMemory(ctx, userID, target, op.Forget)
			}
		case action == "update" && hasTarget:
			if handled[target.ID] {
				continue
			}
			handled[target.ID] = true
			written[store.NormalizeMemoryText(op.MemoryText)] = true
			w.replaceMemory(ctx, userID, convID, msgIDs, target, op)
		default:
			// add, an unknown op, or an update whose target the model invented.
			key := store.NormalizeMemoryText(op.MemoryText)
			if key == "" || written[key] {
				continue
			}
			written[key] = true
			w.adjudicateAndWrite(ctx, userID, convID, msgIDs, op)
		}
	}
}

// replaceMemory records that the user changed, corrected or refined target.
// The old row stays as history (STALE, superseded_by the new one).
func (w *MemoryWorker) replaceMemory(ctx context.Context, userID, convID string, msgIDs []string, target store.Memory, c memoryCandidate) {
	text := strings.TrimSpace(c.MemoryText)
	if text == "" {
		return
	}
	if c.Slot == "" {
		c.Slot = store.NormalizeMemorySlot(target.Slot)
	}
	conf := candidateConfidence(c)
	live, err := store.ListLiveMemories(ctx, w.db, userID, 0)
	if err != nil {
		return
	}
	// Text only: an update that keeps the slot value but refines the sentence
	// is still a change.
	if dup := store.FindDuplicateMemory(live, text, "", ""); dup != nil {
		_ = store.TouchMemory(ctx, w.db, dup, conf)
		if dup.ID != target.ID {
			w.setStatus(ctx, target.ID, store.MemoryStatusStale, "replaced by an equivalent memory", []string{dup.ID})
		}
		return
	}
	newID := w.createMemory(ctx, userID, convID, msgIDs, c, conf, candidateStatus(c), []string{target.ID})
	if newID == "" {
		return
	}
	w.setStatus(ctx, target.ID, store.MemoryStatusStale, "updated by a newer statement", []string{newID})
}

// retireMemory handles a saved memory the user says no longer applies. An
// explicit "forget" removes it; otherwise it is kept as history.
func (w *MemoryWorker) retireMemory(ctx context.Context, userID string, target store.Memory, forget bool) {
	if forget {
		if store.MemoryEnabledForUser(ctx, w.db, userID) {
			_ = store.DeleteMemory(ctx, w.db, target.ID, userID)
		}
		return
	}
	w.setStatus(ctx, target.ID, store.MemoryStatusStale, "the user said this no longer applies", nil)
}

func candidateConfidence(c memoryCandidate) float64 {
	if c.Confidence <= 0 || c.Confidence > 1 {
		return defaultMemoryConfidence
	}
	return c.Confidence
}

func candidateStatus(c memoryCandidate) string {
	if strings.ToUpper(strings.TrimSpace(c.Status)) == store.MemoryStatusQueryDependent {
		return store.MemoryStatusQueryDependent
	}
	return store.MemoryStatusActive
}

// adjudicateAndWrite resolves one candidate against existing same-slot memories
// and writes the result with the correct STALE-model status + provenance.
func (w *MemoryWorker) adjudicateAndWrite(ctx context.Context, userID, convID string, msgIDs []string, c memoryCandidate) {
	if !store.MemoryEnabledForUser(ctx, w.db, userID) {
		return
	}
	text := strings.TrimSpace(c.MemoryText)
	if text == "" {
		return
	}
	conf := candidateConfidence(c)
	newStatus := candidateStatus(c)
	live, err := store.ListLiveMemories(ctx, w.db, userID, 0)
	if err != nil {
		return
	}

	// Deterministic de-dup: the same sentence (ignoring case, spacing and
	// punctuation) or the same value on the same slot is a restatement. It
	// refreshes the saved memory, and confirms it if it was in conflict.
	if dup := store.FindDuplicateMemory(live, text, c.Slot, c.Value); dup != nil {
		_ = store.TouchMemory(ctx, w.db, dup, conf)
		return
	}

	// Semantic de-dup (§4.16): the extractor frequently re-files the SAME fact
	// under a new wording/slot (e.g. language / response_language /
	// language_preference all meaning "reply in Chinese"), which the slot-keyed
	// logic below can't catch — and slotless facts skip it entirely. Ask the task
	// model whether this fact is already saved under ANY slot; if so, just refresh
	// the existing memory and stop, so we never store the same meaning twice.
	if dupID := w.findSemanticDuplicate(ctx, userID, convID, c); dupID != "" {
		if dup, err := store.GetMemory(ctx, w.db, dupID, userID); err == nil && store.MemoryEnabledForUser(ctx, w.db, userID) {
			_ = store.TouchMemory(ctx, w.db, dup, conf)
		}
		return
	}

	// Slotless facts have no slot conflict logic; contradictions between them
	// are resolved by the extractor's update/delete operations.
	if c.Slot == "" {
		w.createMemory(ctx, userID, convID, msgIDs, c, conf, newStatus, nil)
		return
	}

	// Live memories on the same slot. Slots are compared normalised, so rows
	// saved before normalisation ("Current City") still match.
	existing := []existingMem{}
	for _, memory := range live {
		if store.NormalizeMemorySlot(memory.Slot) == c.Slot && len(existing) < existingSameSlotMemoriesFetchLimit {
			existing = append(existing, existingMem{ID: memory.ID, Value: memory.Value, Status: memory.Status})
		}
	}
	if len(existing) == 0 {
		w.createMemory(ctx, userID, convID, msgIDs, c, conf, newStatus, nil)
		return
	}

	// Conflict: ask the Tier-1 adjudicator how to treat each old memory.
	verdicts := w.adjudicate(ctx, userID, convID, c, existing)

	supersedes := []string{}
	newConflicted := false
	coexist := false
	for _, e := range existing {
		switch verdicts[e.ID] {
		case "stale":
			supersedes = append(supersedes, e.ID)
		case "keep":
			// The old fact is judged still current → the NEW one is uncertain.
			newConflicted = true
		case "no_conflict":
			// Old + new are about different facets of the slot (e.g. two roles
			// at different jobs) — keep both, don't supersede.
			coexist = true
		case "unknown_current":
			w.setStatus(ctx, e.ID, "UNKNOWN_CURRENT", "conflicting newer fact, currency unclear", nil)
			newStatus = "UNKNOWN_CURRENT"
		default:
			// §4.16 conservative fallback: when the adjudicator's verdict is
			// missing OR unparseable, do NOT silently mark the old fact STALE
			// (the previous behaviour). Instead flag BOTH as UNKNOWN_CURRENT so
			// the model knows neither can be trusted as a present fact, and
			// the user (or a later, clearer message) gets to disambiguate. This
			// reverses the older "default to supersede" path that quietly
			// deleted correct memories whenever the LLM judged returned blank.
			w.setStatus(ctx, e.ID, "UNKNOWN_CURRENT", "conflicting newer fact, unparseable verdict", nil)
			newStatus = "UNKNOWN_CURRENT"
		}
	}
	if newConflicted && len(supersedes) == 0 {
		newStatus = "UNKNOWN_CURRENT"
	}
	if coexist && len(supersedes) == 0 {
		// Coexistence path: write new at ACTIVE (or extractor-hinted), do NOT
		// touch the old memory. The model will see both.
		// (newStatus already correct.)
	}

	newID := w.createMemory(ctx, userID, convID, msgIDs, c, conf, newStatus, supersedes)
	// Mark superseded olds STALE and back-link superseded_by.
	for _, oldID := range supersedes {
		w.setStatus(ctx, oldID, "STALE", "superseded by new fact", []string{newID})
	}
}

// adjudicate asks the task model to decide keep|stale|unknown_current for each
// existing memory given the new fact. Returns an empty map if unavailable.
func (w *MemoryWorker) adjudicate(ctx context.Context, userID, convID string, c memoryCandidate, existing []existingMem) map[string]string {
	if w.task == nil {
		return nil
	}
	if model := w.task.policyDecisionModel(ctx, "memory_adjudicate_model_id"); model != nil {
		return w.decisionMemoryAdjudicate(ctx, model, userID, convID, c, existing)
	}
	var p strings.Builder
	fmt.Fprintf(&p, "New fact (slot=%q): %s = %q\n\n", c.Slot, c.MemoryText, c.Value)
	p.WriteString("Existing memories on the same slot:\n")
	for _, e := range existing {
		fmt.Fprintf(&p, "- id=%s value=%q\n", e.ID, e.Value)
	}
	p.WriteString(systemprompts.Text(w.db, "memory.adjudicate.user"))
	var verdicts map[string]string
	if err := w.task.RunJSON(ctx, TaskMemoryAdjudicate, p.String(), &verdicts, RunOpts{
		ModelID: w.memoryPolicyModelID(ctx, "memory_adjudicate_model_id", convID),
		UserID:  userID, ConversationID: convID, MaxOutputTokens: maxOutputTokens2,
	}); err != nil {
		return nil
	}
	return verdicts
}

// findSemanticDuplicate asks the task model whether the candidate is the SAME
// fact (same meaning) as one already saved — across ALL slots/wordings, not just
// the exact slot. Returns the matching memory id, or "" when the fact is new or a
// genuine change to a different value. This is what stops three differently-worded
// "reply in Chinese" memories from all being stored. The returned id is validated
// against the set we showed the model, so a hallucinated id can't refresh the
// wrong row; the dedicated system prompt avoids the keep/stale adjudication framing.
func (w *MemoryWorker) findSemanticDuplicate(ctx context.Context, userID, convID string, c memoryCandidate) string {
	if w.task == nil {
		return ""
	}
	rows, err := w.db.QueryContext(ctx,
		`SELECT id, memory_text FROM memories WHERE user_id=? AND status IN ('ACTIVE','QUERY_DEPENDENT') ORDER BY updated_at DESC LIMIT ?`,
		userID, semanticDedupCandidateMemoriesLimit)
	if err != nil {
		return ""
	}
	defer rows.Close()
	type em struct{ id, text string }
	var mems []em
	for rows.Next() {
		var e em
		if rows.Scan(&e.id, &e.text) == nil {
			mems = append(mems, e)
		}
	}
	if len(mems) == 0 {
		return ""
	}
	// Cheap exact-text short-circuit (re-extracted identical sentence) — saves the
	// LLM round-trip for the obvious case.
	ctext := strings.ToLower(strings.TrimSpace(c.MemoryText))
	for _, m := range mems {
		if strings.ToLower(strings.TrimSpace(m.text)) == ctext {
			return m.id
		}
	}
	if model := w.task.policyDecisionModel(ctx, "memory_dedup_model_id"); model != nil {
		candidates := make(map[string]any, len(mems))
		for _, m := range mems {
			candidates[m.id] = m.text
		}
		return w.decisionMemoryDuplicate(ctx, model, userID, convID, c, candidates)
	}
	var p strings.Builder
	fmt.Fprintf(&p, "New fact: %s\n\nExisting saved memories:\n", strings.TrimSpace(c.MemoryText))
	for _, m := range mems {
		fmt.Fprintf(&p, "- id=%s: %s\n", m.id, m.text)
	}
	p.WriteString(systemprompts.Text(w.db, "memory.dedup.user"))
	var out struct {
		DuplicateOf string `json:"duplicate_of"`
	}
	if err := w.task.RunJSON(ctx, TaskMemoryAdjudicate, p.String(), &out, RunOpts{
		ModelID:         w.memoryPolicyModelID(ctx, "memory_dedup_model_id", convID),
		UserID:          userID,
		ConversationID:  convID,
		MaxOutputTokens: maxOutputTokens3,
		SystemPrompt:    systemprompts.Text(w.db, "task.memory_dedup"),
	}); err != nil {
		return ""
	}
	id := strings.TrimSpace(out.DuplicateOf)
	for _, m := range mems {
		if m.id == id {
			return id
		}
	}
	return ""
}

func (w *MemoryWorker) createMemory(ctx context.Context, userID, convID string, msgIDs []string, c memoryCandidate, conf float64, status string, supersedes []string) string {
	if !store.MemoryEnabledForUser(ctx, w.db, userID) {
		return ""
	}
	m, err := store.CreateMemory(ctx, w.db, store.Memory{
		UserID:           userID,
		MemoryText:       strings.TrimSpace(c.MemoryText),
		Slot:             c.Slot,
		Value:            c.Value,
		MemoryType:       c.Type,
		Confidence:       conf,
		Status:           status,
		SourceMessageIDs: msgIDs,
		Supersedes:       supersedes,
		AffectedDomains:  c.AffectedDomains,
		Reason:           "extracted from conversation " + convID,
	})
	if err != nil {
		w.logger.Printf("memory: create: %v", err)
		return ""
	}
	return m.ID
}

func (w *MemoryWorker) setStatus(ctx context.Context, id, status, reason string, supersededBy []string) {
	var userID string
	if err := w.db.QueryRowContext(ctx, `SELECT user_id FROM memories WHERE id=?`, id).Scan(&userID); err != nil ||
		!store.MemoryEnabledForUser(ctx, w.db, userID) {
		return
	}
	now := time.Now().Unix()
	if supersededBy != nil {
		by, _ := json.Marshal(supersededBy)
		_, _ = w.db.ExecContext(ctx,
			`UPDATE memories SET status=?, reason=?, superseded_by=?, updated_at=? WHERE id=?`,
			status, reason, string(by), now, id)
		return
	}
	_, _ = w.db.ExecContext(ctx,
		`UPDATE memories SET status=?, reason=?, updated_at=? WHERE id=?`,
		status, reason, now, id)
}

// MemoryEnqueuer is the slim queue surface MemoryWorker uses; satisfied by
// queue.Queue. Kept here (with queue.Job inlined) so this file doesn't pull
// in the queue package and create a cycle.
type MemoryEnqueuer interface {
	Enqueue(name string, job func(ctx context.Context) error)
}

// EnqueueIfReady is what the orchestrator calls after the assistant message is
// finalised. Process re-checks every current memory permission at execution.
func (w *MemoryWorker) EnqueueIfReady(q MemoryEnqueuer, convID string) {
	if w == nil || q == nil {
		return
	}
	q.Enqueue("memory.process", func(ctx context.Context) error {
		return w.Process(ctx, convID)
	})
}
