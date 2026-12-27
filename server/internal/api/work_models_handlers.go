package api

import (
	"errors"
	"math"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"

	"aivory/server/internal/requestheaders"
	"aivory/server/internal/store"
)

// Work-mode models and channels: administrator management, the member catalog
// with prices in credits, relay keys for the desktop agent, and usage logs.

var (
	errWorkModelID        = errors.New("work_model_id_invalid")
	errWorkModelLabel     = errors.New("work_model_label_required")
	errWorkModelAPI       = errors.New("work_model_api_invalid")
	errWorkModelContext   = errors.New("work_model_context_invalid")
	errWorkModelPrice     = errors.New("work_model_price_invalid")
	errWorkModelChannels  = errors.New("work_model_channels_invalid")
	errWorkChannelName    = errors.New("work_channel_name_required")
	errWorkChannelURL     = errors.New("work_channel_url_invalid")
	errWorkChannelKey     = errors.New("work_channel_key_required")
	errWorkChannelHeaders = errors.New("work_channel_headers_invalid")
)

// ---- Channels -------------------------------------------------------------------

type workChannelPayload struct {
	Name               string            `json:"name"`
	BaseURL            string            `json:"base_url"`
	APIKey             string            `json:"api_key"`
	Headers            map[string]string `json:"headers"`
	Enabled            *bool             `json:"enabled"`
	AutoDisableErrors  int               `json:"auto_disable_errors"`
	AutoDisableMinutes int               `json:"auto_disable_minutes"`
	TimeoutSec         int               `json:"timeout_sec"`
	SortOrder          int               `json:"sort_order"`
}

func workKeyPreview(key string) string {
	if key == "" {
		return ""
	}
	if len(key) <= 8 {
		return "••••"
	}
	return key[:3] + "••••" + key[len(key)-4:]
}

func workChannelJSON(channel store.WorkChannel, models int) map[string]any {
	headers := channel.Headers
	if headers == nil {
		headers = map[string]string{}
	}
	return map[string]any{
		"id": channel.ID, "name": channel.Name, "base_url": channel.BaseURL, "has_key": channel.APIKey != "",
		"key_preview": workKeyPreview(channel.APIKey), "headers": headers, "enabled": channel.Enabled,
		"auto_disable_errors": channel.AutoDisableErrors, "auto_disable_minutes": channel.AutoDisableMinutes,
		"timeout_sec": channel.TimeoutSec, "sort_order": channel.SortOrder, "models": models,
		"created_at": channel.CreatedAt, "updated_at": channel.UpdatedAt,
	}
}

func (p workChannelPayload) channel(current *store.WorkChannel) (store.WorkChannel, error) {
	channel := store.WorkChannel{Enabled: true}
	if current != nil {
		channel = *current
		channel.APIKey = ""
	}
	channel.Name = strings.TrimSpace(p.Name)
	if channel.Name == "" || len([]rune(channel.Name)) > 80 {
		return channel, errWorkChannelName
	}
	base := strings.TrimRight(strings.TrimSpace(p.BaseURL), "/")
	parsed, err := url.Parse(base)
	if err != nil || (parsed.Scheme != "https" && parsed.Scheme != "http") || parsed.Host == "" || parsed.User != nil ||
		parsed.RawQuery != "" || parsed.Fragment != "" || len(base) > 2048 {
		return channel, errWorkChannelURL
	}
	channel.BaseURL = base
	channel.APIKey = strings.TrimSpace(p.APIKey)
	if current == nil && channel.APIKey == "" {
		return channel, errWorkChannelKey
	}
	if len(channel.APIKey) > 4096 {
		return channel, errWorkChannelKey
	}
	headers, err := requestheaders.Normalize(requestheaders.Headers(p.Headers))
	if err != nil {
		return channel, errWorkChannelHeaders
	}
	channel.Headers = headers
	if p.Enabled != nil {
		channel.Enabled = *p.Enabled
	}
	channel.AutoDisableErrors = min(max(p.AutoDisableErrors, 0), 1000)
	channel.AutoDisableMinutes = min(max(p.AutoDisableMinutes, 0), 7*24*60)
	channel.TimeoutSec = min(max(p.TimeoutSec, 0), 3600)
	channel.SortOrder = p.SortOrder
	return channel, nil
}

func workChannelModelCounts(r *http.Request, d Deps) map[string]int {
	counts := map[string]int{}
	models, err := store.ListWorkModels(r.Context(), d.DB, false)
	if err != nil {
		return counts
	}
	for _, model := range models {
		for _, binding := range model.Channels {
			counts[binding.ChannelID]++
		}
	}
	return counts
}

func listWorkChannelsAdmin(d Deps, w http.ResponseWriter, r *http.Request) {
	channels, err := store.ListWorkChannels(r.Context(), d.DB)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err)
		return
	}
	counts := workChannelModelCounts(r, d)
	out := make([]map[string]any, 0, len(channels))
	for _, channel := range channels {
		out = append(out, workChannelJSON(channel, counts[channel.ID]))
	}
	writeJSON(w, http.StatusOK, out)
}

func writeWorkStoreError(w http.ResponseWriter, err error) {
	switch {
	case errors.Is(err, store.ErrNotFound):
		writeError(w, http.StatusNotFound, errNotFound)
	case errors.Is(err, store.ErrWorkChannelExists), errors.Is(err, store.ErrWorkModelExists), errors.Is(err, store.ErrWorkChannelInUse):
		writeError(w, http.StatusConflict, err)
	default:
		writeError(w, http.StatusInternalServerError, err)
	}
}

func createWorkChannelAdmin(d Deps, w http.ResponseWriter, r *http.Request) {
	var payload workChannelPayload
	if err := decodeJSON(r, &payload); err != nil {
		writeError(w, http.StatusBadRequest, errInvalidInput)
		return
	}
	channel, err := payload.channel(nil)
	if err != nil {
		writeError(w, http.StatusBadRequest, err)
		return
	}
	created, err := store.CreateWorkChannel(r.Context(), d.DB, channel)
	if err != nil {
		writeWorkStoreError(w, err)
		return
	}
	writeJSON(w, http.StatusCreated, workChannelJSON(*created, 0))
}

func updateWorkChannelAdmin(d Deps, w http.ResponseWriter, r *http.Request) {
	current, err := store.GetWorkChannel(r.Context(), d.DB, pathParam(r, "id"))
	if err != nil {
		writeWorkStoreError(w, err)
		return
	}
	var payload workChannelPayload
	if err := decodeJSON(r, &payload); err != nil {
		writeError(w, http.StatusBadRequest, errInvalidInput)
		return
	}
	channel, err := payload.channel(current)
	if err != nil {
		writeError(w, http.StatusBadRequest, err)
		return
	}
	updated, err := store.UpdateWorkChannel(r.Context(), d.DB, channel)
	if err != nil {
		writeWorkStoreError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, workChannelJSON(*updated, workChannelModelCounts(r, d)[updated.ID]))
}

func deleteWorkChannelAdmin(d Deps, w http.ResponseWriter, r *http.Request) {
	if err := store.DeleteWorkChannel(r.Context(), d.DB, pathParam(r, "id")); err != nil {
		writeWorkStoreError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

// ---- Models ---------------------------------------------------------------------

type workModelPayload struct {
	Model           string                   `json:"model"`
	Label           string                   `json:"label"`
	Description     string                   `json:"description"`
	Icon            string                   `json:"icon"`
	API             string                   `json:"api"`
	Reasoning       bool                     `json:"reasoning"`
	ThinkingLevels  []string                 `json:"thinking_levels"`
	Vision          bool                     `json:"vision"`
	ContextWindow   int                      `json:"context_window"`
	MaxOutputTokens int                      `json:"max_output_tokens"`
	Price           store.WorkPrice          `json:"price"`
	PricePeriods    []store.WorkPricePeriod  `json:"price_periods"`
	ChannelAffinity bool                     `json:"channel_affinity"`
	AffinityMinutes int                      `json:"channel_affinity_minutes"`
	Enabled         *bool                    `json:"enabled"`
	SortOrder       int                      `json:"sort_order"`
	Channels        []store.WorkModelChannel `json:"channels"`
}

func validWorkModelID(id string) bool {
	if id == "" || len(id) > 128 {
		return false
	}
	for _, c := range id {
		if !(c >= 'a' && c <= 'z' || c >= 'A' && c <= 'Z' || c >= '0' && c <= '9' || strings.ContainsRune("._-:/@+", c)) {
			return false
		}
	}
	return true
}

func (p workModelPayload) model(r *http.Request, d Deps, current *store.WorkModel) (store.WorkModel, error) {
	model := store.WorkModel{Enabled: true}
	if current != nil {
		model = *current
	}
	model.Model = strings.TrimSpace(p.Model)
	if !validWorkModelID(model.Model) {
		return model, errWorkModelID
	}
	model.Label = strings.TrimSpace(p.Label)
	if model.Label == "" || len([]rune(model.Label)) > 80 {
		return model, errWorkModelLabel
	}
	model.Description = strings.TrimSpace(p.Description)
	if len([]rune(model.Description)) > 300 {
		model.Description = string([]rune(model.Description)[:300])
	}
	// An emoji, short text, or an uploaded/remote image URL (as chat models use).
	model.Icon = strings.TrimSpace(p.Icon)
	if len(model.Icon) > 2048 || strings.ContainsAny(model.Icon, "\r\n") {
		model.Icon = ""
	}
	if !store.WorkAPIValid(p.API) {
		return model, errWorkModelAPI
	}
	model.API = p.API
	if model.API == store.WorkAPIGemini && !validWorkGeminiID(model.Model, 128) {
		return model, errWorkModelID
	}
	model.Reasoning = p.Reasoning
	model.ThinkingLevels = []string{}
	if p.Reasoning {
		for _, level := range store.WorkThinkingLevels {
			for _, wanted := range p.ThinkingLevels {
				if wanted == level {
					model.ThinkingLevels = append(model.ThinkingLevels, level)
					break
				}
			}
		}
	}
	model.Vision = p.Vision
	if p.ContextWindow < 1_000 || p.ContextWindow > 100_000_000 || p.MaxOutputTokens < 0 || p.MaxOutputTokens > 10_000_000 {
		return model, errWorkModelContext
	}
	model.ContextWindow, model.MaxOutputTokens = p.ContextWindow, p.MaxOutputTokens
	if !store.ValidWorkPrice(p.Price) {
		return model, errWorkModelPrice
	}
	model.Price = p.Price
	if p.PricePeriods == nil {
		p.PricePeriods = []store.WorkPricePeriod{}
	}
	if err := store.ValidateWorkPricePeriods(p.PricePeriods); err != nil {
		return model, err
	}
	for i := range p.PricePeriods {
		p.PricePeriods[i].Label = strings.TrimSpace(p.PricePeriods[i].Label)
		if len([]rune(p.PricePeriods[i].Label)) > 40 {
			p.PricePeriods[i].Label = string([]rune(p.PricePeriods[i].Label)[:40])
		}
	}
	model.PricePeriods = p.PricePeriods
	model.ChannelAffinity, model.ChannelAffinityMinutes = p.ChannelAffinity, store.WorkAffinityMinutes(p.AffinityMinutes)
	if p.Enabled != nil {
		model.Enabled = *p.Enabled
	}
	model.SortOrder = p.SortOrder

	channels, err := store.ListWorkChannels(r.Context(), d.DB)
	if err != nil {
		return model, err
	}
	known := map[string]bool{}
	for _, channel := range channels {
		known[channel.ID] = true
	}
	if len(p.Channels) > 32 {
		return model, errWorkModelChannels
	}
	seen := map[string]bool{}
	model.Channels = []store.WorkModelChannel{}
	for _, binding := range p.Channels {
		if !known[binding.ChannelID] || seen[binding.ChannelID] {
			return model, errWorkModelChannels
		}
		seen[binding.ChannelID] = true
		upstream := strings.TrimSpace(binding.UpstreamModel)
		if len(upstream) > 200 || (model.API == store.WorkAPIGemini && upstream != "" && !validWorkGeminiID(upstream, 200)) {
			return model, errWorkModelChannels
		}
		model.Channels = append(model.Channels, store.WorkModelChannel{
			ChannelID: binding.ChannelID, UpstreamModel: upstream,
			Priority: min(max(binding.Priority, 0), 1000), Weight: min(max(binding.Weight, 0), 10_000),
		})
	}
	return model, nil
}

func listWorkModelsAdmin(d Deps, w http.ResponseWriter, r *http.Request) {
	models, err := store.ListWorkModels(r.Context(), d.DB, false)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"models": models, "credits_per_usd": workCreditsPerUSD(d), "time_zone": store.SystemLocation(d.DB).String()})
}

func createWorkModelAdmin(d Deps, w http.ResponseWriter, r *http.Request) {
	var payload workModelPayload
	if err := decodeJSON(r, &payload); err != nil {
		writeError(w, http.StatusBadRequest, errInvalidInput)
		return
	}
	model, err := payload.model(r, d, nil)
	if err != nil {
		writeError(w, http.StatusBadRequest, err)
		return
	}
	created, err := store.CreateWorkModel(r.Context(), d.DB, model)
	if err != nil {
		writeWorkStoreError(w, err)
		return
	}
	writeJSON(w, http.StatusCreated, created)
}

func updateWorkModelAdmin(d Deps, w http.ResponseWriter, r *http.Request) {
	current, err := store.GetWorkModel(r.Context(), d.DB, pathParam(r, "id"))
	if err != nil {
		writeWorkStoreError(w, err)
		return
	}
	var payload workModelPayload
	if err := decodeJSON(r, &payload); err != nil {
		writeError(w, http.StatusBadRequest, errInvalidInput)
		return
	}
	model, err := payload.model(r, d, current)
	if err != nil {
		writeError(w, http.StatusBadRequest, err)
		return
	}
	updated, err := store.UpdateWorkModel(r.Context(), d.DB, model)
	if err != nil {
		writeWorkStoreError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, updated)
}

func deleteWorkModelAdmin(d Deps, w http.ResponseWriter, r *http.Request) {
	if err := store.DeleteWorkModel(r.Context(), d.DB, pathParam(r, "id")); err != nil {
		writeWorkStoreError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

// ---- Member catalog -------------------------------------------------------------

// workCreditPrice converts a USD-per-million price into credits per million.
func workCreditPrice(price store.WorkPrice, ratio float64) store.WorkPrice {
	round := func(value float64) float64 { return math.Round(value*ratio*10_000) / 10_000 }
	return store.WorkPrice{Input: round(price.Input), Output: round(price.Output), CacheRead: round(price.CacheRead), CacheWrite: round(price.CacheWrite)}
}

type workCatalogPeriod struct {
	Label string          `json:"label,omitempty"`
	Start string          `json:"start"`
	End   string          `json:"end"`
	Price store.WorkPrice `json:"price"`
}

type workCatalogModel struct {
	ID              string              `json:"id"`
	Label           string              `json:"label"`
	Description     string              `json:"description"`
	Icon            string              `json:"icon"`
	API             string              `json:"api"`
	GeminiModel     string              `json:"gemini_model,omitempty"`
	Reasoning       bool                `json:"reasoning"`
	ThinkingLevels  []string            `json:"thinking_levels"`
	Vision          bool                `json:"vision"`
	ContextWindow   int                 `json:"context_window"`
	MaxOutputTokens int                 `json:"max_output_tokens"`
	Price           store.WorkPrice     `json:"price"`
	BasePrice       store.WorkPrice     `json:"base_price"`
	Periods         []workCatalogPeriod `json:"periods"`
	CurrentPeriod   string              `json:"current_period,omitempty"`
	NextChangeAt    int64               `json:"next_change_at,omitempty"`
	Free            bool                `json:"free"`
}

// listWorkModelsHandler is the member catalog: enabled models that have a
// channel, priced in credits per million tokens. Price is what applies now.
func listWorkModelsHandler(d Deps, w http.ResponseWriter, r *http.Request) {
	models, err := store.ListWorkModels(r.Context(), d.DB, true)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err)
		return
	}
	ratio := workCreditsPerUSD(d)
	loc := store.SystemLocation(d.DB)
	now := time.Now()
	billable := store.CreditBillingApplies(d.DB, authUser(r).Role)
	out := []workCatalogModel{}
	for _, model := range models {
		if len(model.Channels) == 0 {
			continue
		}
		current, period := model.PriceAt(now, loc)
		item := workCatalogModel{
			ID: model.Model, Label: model.Label, Description: model.Description, Icon: model.Icon, API: model.API,
			GeminiModel: workGeminiModel(model),
			Reasoning:   model.Reasoning, ThinkingLevels: model.ThinkingLevels, Vision: model.Vision,
			ContextWindow: model.ContextWindow, MaxOutputTokens: model.MaxOutputTokens,
			Price: workCreditPrice(current, ratio), BasePrice: workCreditPrice(model.Price, ratio), Periods: []workCatalogPeriod{},
			Free: !billable || workPriceZero(current),
		}
		for _, p := range model.PricePeriods {
			item.Periods = append(item.Periods, workCatalogPeriod{Label: p.Label, Start: p.Start, End: p.End, Price: workCreditPrice(p.WorkPrice, ratio)})
		}
		if period != nil {
			item.CurrentPeriod = period.Start + "-" + period.End
		}
		if next := model.NextPriceChange(now, loc); !next.IsZero() {
			item.NextChangeAt = next.Unix()
		}
		out = append(out, item)
	}
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, http.StatusOK, map[string]any{"models": out, "time_zone": loc.String(), "credits_enabled": ratio > 0})
}

// issueWorkKeyHandler gives the desktop agent a relay key bound to this login
// session.
func issueWorkKeyHandler(d Deps, w http.ResponseWriter, r *http.Request) {
	token := readAccessToken(r)
	claims, err := d.Auth.ParseAccess(token)
	if err != nil {
		writeError(w, http.StatusUnauthorized, errAuthRequired)
		return
	}
	user := authUser(r)
	r.Body = http.MaxBytesReader(w, r.Body, 1024)
	// Minting a relay credential always requires the session's browser proof,
	// even on installations that allow ordinary bearer-only API requests.
	if !d.Config.RequestSignaturesRequired {
		requestKey, err := d.Auth.RequestSigningKey(claims.SessionID)
		if err != nil || verifyRequestSignature(d, token, requestKey, user.ID, claims.SessionID, r) != nil {
			writeError(w, http.StatusForbidden, errAuthRequired)
			return
		}
	}
	var body struct {
		PublicKey string `json:"public_key"`
	}
	if decodeJSON(r, &body) != nil {
		writeError(w, http.StatusBadRequest, errInvalidInput)
		return
	}
	key, expires, err := d.Auth.IssueWorkKey(user.ID, user.TokenVer, claims.SessionID, body.PublicKey, workKeyTTL)
	if err != nil {
		writeError(w, http.StatusBadRequest, errInvalidInput)
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, http.StatusOK, map[string]any{"key": key, "expires_at": expires.Unix(), "server_time": time.Now().UnixMilli()})
}

// ---- Usage ----------------------------------------------------------------------

func workUsageFilter(r *http.Request) store.WorkUsageFilter {
	query := r.URL.Query()
	page, _ := strconv.Atoi(query.Get("page"))
	size, _ := strconv.Atoi(query.Get("page_size"))
	if size <= 0 || size > 100 {
		size = 20
	}
	page = max(page, 1)
	from, _ := strconv.ParseInt(query.Get("from"), 10, 64)
	to, _ := strconv.ParseInt(query.Get("to"), 10, 64)
	status := query.Get("status")
	if status != "ok" && status != "error" && status != "aborted" {
		status = ""
	}
	return store.WorkUsageFilter{
		ModelID: strings.TrimSpace(query.Get("model_id")), Model: strings.TrimSpace(query.Get("model")), Status: status, Query: strings.TrimSpace(query.Get("q")),
		From: from, To: to, Limit: size, Offset: (page - 1) * size,
	}
}

func workUsageAdmin(d Deps, w http.ResponseWriter, r *http.Request) {
	filter := workUsageFilter(r)
	filter.UserID = strings.TrimSpace(r.URL.Query().Get("user_id"))
	rows, totals, err := store.ListWorkUsage(r.Context(), d.DB, filter)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"records": rows, "totals": totals, "total": totals.Requests})
}

// workUsageDeleteOneAdmin deletes one Work call log row.
func workUsageDeleteOneAdmin(d Deps, w http.ResponseWriter, r *http.Request) {
	if err := store.DeleteWorkUsage(r.Context(), d.DB, pathParam(r, "id")); err != nil {
		if errors.Is(err, store.ErrNotFound) {
			writeError(w, http.StatusNotFound, errNotFound)
			return
		}
		writeError(w, http.StatusInternalServerError, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

// workUsageDeleteFilteredAdmin deletes every Work call log row matching the
// filter the administrator is viewing (the listing's own query parameters).
func workUsageDeleteFilteredAdmin(d Deps, w http.ResponseWriter, r *http.Request) {
	filter := workUsageFilter(r)
	filter.UserID = strings.TrimSpace(r.URL.Query().Get("user_id"))
	n, err := store.DeleteWorkUsageByFilter(r.Context(), d.DB, filter)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"deleted": n})
}

// myWorkUsageHandler is the member's own work-mode usage. Upstream error
// details and channels stay administrator-only.
func myWorkUsageHandler(d Deps, w http.ResponseWriter, r *http.Request) {
	filter := workUsageFilter(r)
	filter.UserID, filter.Query = authUser(r).ID, ""
	rows, totals, err := store.ListWorkUsage(r.Context(), d.DB, filter)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err)
		return
	}
	for i := range rows {
		rows[i].Error, rows[i].ChannelID, rows[i].ChannelName, rows[i].UserEmail, rows[i].UserName = "", "", "", "", ""
		rows[i].Cost = 0
	}
	totals.Cost = 0
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, http.StatusOK, map[string]any{"records": rows, "totals": totals, "total": totals.Requests})
}

func reorderWorkModelsAdmin(d Deps, w http.ResponseWriter, r *http.Request) {
	var body struct {
		IDs []string `json:"ids"`
	}
	if err := decodeJSON(r, &body); err != nil {
		writeError(w, http.StatusBadRequest, errInvalidInput)
		return
	}
	if err := store.ReorderWorkModels(r.Context(), d.DB, body.IDs); err != nil {
		writeWorkStoreError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}
