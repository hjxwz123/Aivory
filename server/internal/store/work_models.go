package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"math/rand/v2"
	"sort"
	"strconv"
	"strings"
	"sync/atomic"
	"time"
)

// Work mode (the desktop agent) has its own models and channels, managed apart
// from chat's. The server only relays the client's standard request to an
// upstream channel and bills the usage the upstream reports, so a work model
// carries display, context and pricing data but none of chat's tools,
// generation settings, tags or group quotas.

// Wire formats a work model can speak. "deepseek" is Chat Completions on the
// wire; it tells the client to use DeepSeek's reasoning fields.
const (
	WorkAPIChat      = "openai-completions"
	WorkAPIResponses = "openai-responses"
	WorkAPIMessages  = "anthropic-messages"
	WorkAPIGemini    = "google-generative-ai"
	WorkAPIDeepSeek  = "deepseek"
)

// WorkUsageSourceType keys work-mode credit reservations in the shared ledger.
const WorkUsageSourceType = "work"

var (
	ErrWorkModelExists   = errors.New("work_model_exists")
	ErrWorkChannelExists = errors.New("work_channel_exists")
	ErrWorkChannelInUse  = errors.New("work_channel_in_use")
)

// WorkAPIValid reports whether api is a supported work wire format.
func WorkAPIValid(api string) bool {
	switch api {
	case WorkAPIChat, WorkAPIResponses, WorkAPIMessages, WorkAPIGemini, WorkAPIDeepSeek:
		return true
	}
	return false
}

// WorkThinkingLevels are the reasoning efforts a work model may offer.
var WorkThinkingLevels = []string{"off", "minimal", "low", "medium", "high", "xhigh", "max"}

// WorkPrice is a price in USD per million tokens, the unit chat models use.
// Credits follow from the global credits_per_usd rate.
type WorkPrice struct {
	Input      float64 `json:"input"`
	Output     float64 `json:"output"`
	CacheRead  float64 `json:"cache_read"`
	CacheWrite float64 `json:"cache_write"`
}

// WorkPricePeriod replaces the base price between Start and End ("HH:MM" in
// the system time zone, End exclusive). A period may wrap past midnight.
type WorkPricePeriod struct {
	Label string `json:"label,omitempty"`
	Start string `json:"start"`
	End   string `json:"end"`
	WorkPrice
}

// WorkChannel is an upstream endpoint for work models. BaseURL includes the API
// version (for example, https://api.openai.com/v1 or
// https://generativelanguage.googleapis.com/v1beta).
type WorkChannel struct {
	ID                 string            `json:"id"`
	Name               string            `json:"name"`
	BaseURL            string            `json:"base_url"`
	APIKey             string            `json:"-"`
	Headers            map[string]string `json:"-"`
	Enabled            bool              `json:"enabled"`
	AutoDisableErrors  int               `json:"auto_disable_errors"`
	AutoDisableMinutes int               `json:"auto_disable_minutes"`
	TimeoutSec         int               `json:"timeout_sec"`
	SortOrder          int               `json:"sort_order"`
	CreatedAt          int64             `json:"created_at"`
	UpdatedAt          int64             `json:"updated_at"`
}

// WorkModelChannel binds a model to a channel. Lower Priority is tried first;
// among equal priorities Weight shares the traffic. UpstreamModel is the id
// sent upstream ("" = the model's own id).
type WorkModelChannel struct {
	ChannelID         string `json:"channel_id"`
	UpstreamModel     string `json:"upstream_model"`
	Priority          int    `json:"priority"`
	Weight            int    `json:"weight"`
	ConsecutiveErrors int    `json:"consecutive_errors"`
	DisabledUntil     int64  `json:"disabled_until"`
}

// WorkModel is what members pick in work mode. Model is the id clients send.
type WorkModel struct {
	ID              string            `json:"id"`
	Model           string            `json:"model"`
	Label           string            `json:"label"`
	Description     string            `json:"description"`
	Icon            string            `json:"icon"`
	API             string            `json:"api"`
	Reasoning       bool              `json:"reasoning"`
	ThinkingLevels  []string          `json:"thinking_levels"`
	Vision          bool              `json:"vision"`
	ContextWindow   int               `json:"context_window"`
	MaxOutputTokens int               `json:"max_output_tokens"`
	Price           WorkPrice         `json:"price"`
	PricePeriods    []WorkPricePeriod `json:"price_periods"`
	// ChannelAffinity keeps a conversation on the channel that last answered it
	// (so its prompt cache stays warm) until it has been idle for
	// ChannelAffinityMinutes; then routing follows priority and weight again.
	ChannelAffinity        bool               `json:"channel_affinity"`
	ChannelAffinityMinutes int                `json:"channel_affinity_minutes"`
	Enabled                bool               `json:"enabled"`
	SortOrder              int                `json:"sort_order"`
	Channels               []WorkModelChannel `json:"channels"`
	CreatedAt              int64              `json:"created_at"`
	UpdatedAt              int64              `json:"updated_at"`
}

// ParseClock reads "HH:MM" (00:00–24:00) as minutes after midnight.
func ParseClock(value string) (int, bool) {
	hours, minutes, ok := strings.Cut(strings.TrimSpace(value), ":")
	if !ok || len(hours) != 2 || len(minutes) != 2 {
		return 0, false
	}
	h, errH := strconv.Atoi(hours)
	m, errM := strconv.Atoi(minutes)
	if errH != nil || errM != nil || h < 0 || m < 0 || m > 59 || h > 24 || (h == 24 && m != 0) {
		return 0, false
	}
	return h*60 + m, true
}

func periodContains(period WorkPricePeriod, minute int) bool {
	start, okStart := ParseClock(period.Start)
	end, okEnd := ParseClock(period.End)
	if !okStart || !okEnd || start == end {
		return false
	}
	if start < end {
		return minute >= start && minute < end
	}
	return minute >= start || minute < end
}

// PriceAt is the price in force at t (in loc) and the period that set it
// (nil for the base price). The first matching period wins.
func (m WorkModel) PriceAt(t time.Time, loc *time.Location) (WorkPrice, *WorkPricePeriod) {
	if loc == nil {
		loc = time.UTC
	}
	local := t.In(loc)
	minute := local.Hour()*60 + local.Minute()
	for i := range m.PricePeriods {
		if periodContains(m.PricePeriods[i], minute) {
			period := m.PricePeriods[i]
			return period.WorkPrice, &period
		}
	}
	return m.Price, nil
}

// NextPriceChange is the next instant after t at which PriceAt may change, or
// zero when the model has no periods.
func (m WorkModel) NextPriceChange(t time.Time, loc *time.Location) time.Time {
	if loc == nil {
		loc = time.UTC
	}
	local := t.In(loc)
	var next time.Time
	for _, period := range m.PricePeriods {
		for _, clock := range []string{period.Start, period.End} {
			minute, ok := ParseClock(clock)
			if !ok {
				continue
			}
			candidate := time.Date(local.Year(), local.Month(), local.Day(), 0, 0, 0, 0, loc).Add(time.Duration(minute) * time.Minute)
			if !candidate.After(local) {
				candidate = candidate.AddDate(0, 0, 1)
			}
			if next.IsZero() || candidate.Before(next) {
				next = candidate
			}
		}
	}
	return next
}

// ValidateWorkPricePeriods rejects malformed or overlapping periods.
func ValidateWorkPricePeriods(periods []WorkPricePeriod) error {
	if len(periods) > 12 {
		return errors.New("work_price_periods_too_many")
	}
	covered := make([]bool, 24*60)
	for _, period := range periods {
		start, okStart := ParseClock(period.Start)
		end, okEnd := ParseClock(period.End)
		if !okStart || !okEnd || start == end {
			return errors.New("work_price_period_invalid")
		}
		if !workPriceValid(period.WorkPrice) {
			return errors.New("work_model_price_invalid")
		}
		for minute := 0; minute < 24*60; minute++ {
			if periodContains(period, minute) {
				if covered[minute] {
					return errors.New("work_price_period_overlap")
				}
				covered[minute] = true
			}
		}
	}
	return nil
}

func workPriceValid(price WorkPrice) bool {
	for _, value := range []float64{price.Input, price.Output, price.CacheRead, price.CacheWrite} {
		if value < 0 || value > 1_000_000 || value != value {
			return false
		}
	}
	return true
}

// ValidWorkPrice reports whether every component is a finite, non-negative price.
func ValidWorkPrice(price WorkPrice) bool { return workPriceValid(price) }

// ---- Channels -------------------------------------------------------------------

const workChannelColumns = `id, name, base_url, api_key, headers, enabled, auto_disable_errors, auto_disable_minutes, timeout_sec, sort_order, created_at, updated_at`

func scanWorkChannel(row scanner) (*WorkChannel, error) {
	var channel WorkChannel
	var headers string
	var enabled int
	if err := row.Scan(&channel.ID, &channel.Name, &channel.BaseURL, &channel.APIKey, &headers, &enabled,
		&channel.AutoDisableErrors, &channel.AutoDisableMinutes, &channel.TimeoutSec, &channel.SortOrder, &channel.CreatedAt, &channel.UpdatedAt); err != nil {
		return nil, err
	}
	channel.Enabled = enabled == 1
	channel.Headers = map[string]string{}
	_ = json.Unmarshal([]byte(headers), &channel.Headers)
	return &channel, nil
}

func ListWorkChannels(ctx context.Context, db *sql.DB) ([]WorkChannel, error) {
	rows, err := db.QueryContext(ctx, `SELECT `+workChannelColumns+` FROM work_channels ORDER BY sort_order, created_at, id`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []WorkChannel{}
	for rows.Next() {
		channel, err := scanWorkChannel(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, *channel)
	}
	return out, rows.Err()
}

func GetWorkChannel(ctx context.Context, db *sql.DB, id string) (*WorkChannel, error) {
	channel, err := scanWorkChannel(db.QueryRowContext(ctx, `SELECT `+workChannelColumns+` FROM work_channels WHERE id=?`, id))
	if errors.Is(err, sql.ErrNoRows) {
		return nil, ErrNotFound
	}
	return channel, err
}

func workChannelNameTaken(ctx context.Context, db *sql.DB, name, exceptID string) (bool, error) {
	var id string
	err := db.QueryRowContext(ctx, `SELECT id FROM work_channels WHERE lower(trim(name))=lower(trim(?)) AND id<>?`, name, exceptID).Scan(&id)
	if errors.Is(err, sql.ErrNoRows) {
		return false, nil
	}
	return err == nil, err
}

func encodeHeaders(headers map[string]string) string {
	if headers == nil {
		headers = map[string]string{}
	}
	raw, _ := json.Marshal(headers)
	return string(raw)
}

func CreateWorkChannel(ctx context.Context, db *sql.DB, channel WorkChannel) (*WorkChannel, error) {
	if taken, err := workChannelNameTaken(ctx, db, channel.Name, ""); err != nil {
		return nil, err
	} else if taken {
		return nil, ErrWorkChannelExists
	}
	channel.ID = genID("wch")
	now := time.Now().Unix()
	if _, err := db.ExecContext(ctx, `INSERT INTO work_channels(`+workChannelColumns+`) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`,
		channel.ID, channel.Name, channel.BaseURL, channel.APIKey, encodeHeaders(channel.Headers), boolInt(channel.Enabled),
		channel.AutoDisableErrors, channel.AutoDisableMinutes, channel.TimeoutSec, channel.SortOrder, now, now); err != nil {
		return nil, err
	}
	return GetWorkChannel(ctx, db, channel.ID)
}

// UpdateWorkChannel saves every field; an empty APIKey keeps the stored key.
func UpdateWorkChannel(ctx context.Context, db *sql.DB, channel WorkChannel) (*WorkChannel, error) {
	if taken, err := workChannelNameTaken(ctx, db, channel.Name, channel.ID); err != nil {
		return nil, err
	} else if taken {
		return nil, ErrWorkChannelExists
	}
	result, err := db.ExecContext(ctx, `UPDATE work_channels SET name=?, base_url=?, api_key=CASE WHEN ?='' THEN api_key ELSE ? END, headers=?, enabled=?,
		auto_disable_errors=?, auto_disable_minutes=?, timeout_sec=?, sort_order=?, updated_at=? WHERE id=?`,
		channel.Name, channel.BaseURL, channel.APIKey, channel.APIKey, encodeHeaders(channel.Headers), boolInt(channel.Enabled),
		channel.AutoDisableErrors, channel.AutoDisableMinutes, channel.TimeoutSec, channel.SortOrder, time.Now().Unix(), channel.ID)
	if err != nil {
		return nil, err
	}
	if n, _ := result.RowsAffected(); n == 0 {
		return nil, ErrNotFound
	}
	if channel.Enabled {
		// Re-enabling a channel clears its circuit breaker on every model.
		_, _ = db.ExecContext(ctx, `UPDATE work_model_channels SET consecutive_errors=0, disabled_until=0 WHERE channel_id=?`, channel.ID)
	}
	return GetWorkChannel(ctx, db, channel.ID)
}

// DeleteWorkChannel refuses while a model still routes through the channel.
func DeleteWorkChannel(ctx context.Context, db *sql.DB, id string) error {
	var count int
	if err := db.QueryRowContext(ctx, `SELECT COUNT(*) FROM work_model_channels WHERE channel_id=?`, id).Scan(&count); err != nil {
		return err
	}
	if count > 0 {
		return ErrWorkChannelInUse
	}
	result, err := db.ExecContext(ctx, `DELETE FROM work_channels WHERE id=?`, id)
	if err != nil {
		return err
	}
	if n, _ := result.RowsAffected(); n == 0 {
		return ErrNotFound
	}
	return nil
}

// ---- Models ---------------------------------------------------------------------

const workModelColumns = `id, model, label, description, icon, api, reasoning, thinking_levels, vision, context_window, max_output_tokens,
	price_input, price_output, price_cache_read, price_cache_write, price_periods, channel_affinity, channel_affinity_minutes, enabled, sort_order, created_at, updated_at`

func scanWorkModel(row scanner) (*WorkModel, error) {
	var model WorkModel
	var levels, periods string
	var reasoning, vision, affinity, enabled int
	if err := row.Scan(&model.ID, &model.Model, &model.Label, &model.Description, &model.Icon, &model.API, &reasoning, &levels, &vision,
		&model.ContextWindow, &model.MaxOutputTokens, &model.Price.Input, &model.Price.Output, &model.Price.CacheRead, &model.Price.CacheWrite,
		&periods, &affinity, &model.ChannelAffinityMinutes, &enabled, &model.SortOrder, &model.CreatedAt, &model.UpdatedAt); err != nil {
		return nil, err
	}
	model.Reasoning, model.Vision, model.ChannelAffinity, model.Enabled = reasoning == 1, vision == 1, affinity == 1, enabled == 1
	model.ChannelAffinityMinutes = WorkAffinityMinutes(model.ChannelAffinityMinutes)
	model.ThinkingLevels, model.PricePeriods, model.Channels = []string{}, []WorkPricePeriod{}, []WorkModelChannel{}
	_ = json.Unmarshal([]byte(levels), &model.ThinkingLevels)
	_ = json.Unmarshal([]byte(periods), &model.PricePeriods)
	return &model, nil
}

func loadWorkModelChannels(ctx context.Context, db *sql.DB, models []*WorkModel) error {
	if len(models) == 0 {
		return nil
	}
	byID := map[string]*WorkModel{}
	for _, model := range models {
		byID[model.ID] = model
	}
	rows, err := db.QueryContext(ctx, `SELECT model_id, channel_id, upstream_model, priority, weight, consecutive_errors, disabled_until
		FROM work_model_channels ORDER BY priority, weight DESC, channel_id`)
	if err != nil {
		return err
	}
	defer rows.Close()
	for rows.Next() {
		var modelID string
		var binding WorkModelChannel
		if err := rows.Scan(&modelID, &binding.ChannelID, &binding.UpstreamModel, &binding.Priority, &binding.Weight, &binding.ConsecutiveErrors, &binding.DisabledUntil); err != nil {
			return err
		}
		if model := byID[modelID]; model != nil {
			model.Channels = append(model.Channels, binding)
		}
	}
	return rows.Err()
}

func ListWorkModels(ctx context.Context, db *sql.DB, onlyEnabled bool) ([]WorkModel, error) {
	query := `SELECT ` + workModelColumns + ` FROM work_models`
	if onlyEnabled {
		query += ` WHERE enabled=1`
	}
	rows, err := db.QueryContext(ctx, query+` ORDER BY sort_order, created_at, id`)
	if err != nil {
		return nil, err
	}
	pointers := []*WorkModel{}
	for rows.Next() {
		model, err := scanWorkModel(rows)
		if err != nil {
			rows.Close()
			return nil, err
		}
		pointers = append(pointers, model)
	}
	if err := rows.Close(); err != nil {
		return nil, err
	}
	if err := loadWorkModelChannels(ctx, db, pointers); err != nil {
		return nil, err
	}
	out := make([]WorkModel, 0, len(pointers))
	for _, model := range pointers {
		out = append(out, *model)
	}
	return out, nil
}

func getWorkModelWhere(ctx context.Context, db *sql.DB, where string, arg string) (*WorkModel, error) {
	model, err := scanWorkModel(db.QueryRowContext(ctx, `SELECT `+workModelColumns+` FROM work_models WHERE `+where, arg))
	if errors.Is(err, sql.ErrNoRows) {
		return nil, ErrNotFound
	}
	if err != nil {
		return nil, err
	}
	if err := loadWorkModelChannels(ctx, db, []*WorkModel{model}); err != nil {
		return nil, err
	}
	return model, nil
}

func GetWorkModel(ctx context.Context, db *sql.DB, id string) (*WorkModel, error) {
	return getWorkModelWhere(ctx, db, `id=?`, id)
}

// GetWorkModelByName finds a model by the id clients send (case-insensitive).
func GetWorkModelByName(ctx context.Context, db *sql.DB, name string) (*WorkModel, error) {
	return getWorkModelWhere(ctx, db, `lower(trim(model))=lower(trim(?))`, name)
}

func workModelNameTaken(ctx context.Context, db *sql.DB, name, exceptID string) (bool, error) {
	var id string
	err := db.QueryRowContext(ctx, `SELECT id FROM work_models WHERE lower(trim(model))=lower(trim(?)) AND id<>?`, name, exceptID).Scan(&id)
	if errors.Is(err, sql.ErrNoRows) {
		return false, nil
	}
	return err == nil, err
}

func encodeJSONList[T any](values []T) string {
	if values == nil {
		values = []T{}
	}
	raw, _ := json.Marshal(values)
	return string(raw)
}

func replaceWorkModelChannels(ctx context.Context, tx *sql.Tx, modelID string, channels []WorkModelChannel) error {
	previous := map[string]WorkModelChannel{}
	rows, err := tx.QueryContext(ctx, `SELECT channel_id, consecutive_errors, disabled_until FROM work_model_channels WHERE model_id=?`, modelID)
	if err != nil {
		return err
	}
	for rows.Next() {
		var binding WorkModelChannel
		if err := rows.Scan(&binding.ChannelID, &binding.ConsecutiveErrors, &binding.DisabledUntil); err != nil {
			rows.Close()
			return err
		}
		previous[binding.ChannelID] = binding
	}
	if err := rows.Close(); err != nil {
		return err
	}
	if _, err := tx.ExecContext(ctx, `DELETE FROM work_model_channels WHERE model_id=?`, modelID); err != nil {
		return err
	}
	for _, binding := range channels {
		kept := previous[binding.ChannelID]
		if _, err := tx.ExecContext(ctx, `INSERT INTO work_model_channels(model_id, channel_id, upstream_model, priority, weight, consecutive_errors, disabled_until)
			VALUES(?,?,?,?,?,?,?)`, modelID, binding.ChannelID, binding.UpstreamModel, binding.Priority, binding.Weight, kept.ConsecutiveErrors, kept.DisabledUntil); err != nil {
			return err
		}
	}
	return nil
}

func saveWorkModel(ctx context.Context, db *sql.DB, model WorkModel, create bool) (*WorkModel, error) {
	if taken, err := workModelNameTaken(ctx, db, model.Model, model.ID); err != nil {
		return nil, err
	} else if taken {
		return nil, ErrWorkModelExists
	}
	tx, err := db.BeginTx(ctx, nil)
	if err != nil {
		return nil, err
	}
	defer func() { _ = tx.Rollback() }()
	now := time.Now().Unix()
	args := []any{model.Model, model.Label, model.Description, model.Icon, model.API, boolInt(model.Reasoning), encodeJSONList(model.ThinkingLevels),
		boolInt(model.Vision), model.ContextWindow, model.MaxOutputTokens, model.Price.Input, model.Price.Output, model.Price.CacheRead, model.Price.CacheWrite,
		encodeJSONList(model.PricePeriods), boolInt(model.ChannelAffinity), WorkAffinityMinutes(model.ChannelAffinityMinutes), boolInt(model.Enabled), model.SortOrder}
	if create {
		model.ID = genID("wm")
		_, err = tx.ExecContext(ctx, `INSERT INTO work_models(`+workModelColumns+`) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
			append(append([]any{model.ID}, args...), now, now)...)
	} else {
		var result sql.Result
		result, err = tx.ExecContext(ctx, `UPDATE work_models SET model=?, label=?, description=?, icon=?, api=?, reasoning=?, thinking_levels=?, vision=?,
			context_window=?, max_output_tokens=?, price_input=?, price_output=?, price_cache_read=?, price_cache_write=?, price_periods=?, channel_affinity=?, channel_affinity_minutes=?, enabled=?, sort_order=?,
			updated_at=? WHERE id=?`, append(args, now, model.ID)...)
		if err == nil {
			if n, _ := result.RowsAffected(); n == 0 {
				return nil, ErrNotFound
			}
		}
	}
	if err != nil {
		return nil, err
	}
	if err := replaceWorkModelChannels(ctx, tx, model.ID, model.Channels); err != nil {
		return nil, err
	}
	if err := tx.Commit(); err != nil {
		return nil, err
	}
	return GetWorkModel(ctx, db, model.ID)
}

func CreateWorkModel(ctx context.Context, db *sql.DB, model WorkModel) (*WorkModel, error) {
	return saveWorkModel(ctx, db, model, true)
}

func UpdateWorkModel(ctx context.Context, db *sql.DB, model WorkModel) (*WorkModel, error) {
	return saveWorkModel(ctx, db, model, false)
}

// ReorderWorkModels persists the complete catalog order atomically.
func ReorderWorkModels(ctx context.Context, db *sql.DB, ids []string) error {
	tx, err := db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	now := time.Now().Unix()
	for i, id := range ids {
		if _, err := tx.ExecContext(ctx, `UPDATE work_models SET sort_order=?, updated_at=? WHERE id=?`, i, now, id); err != nil {
			return err
		}
	}
	return tx.Commit()
}

func DeleteWorkModel(ctx context.Context, db *sql.DB, id string) error {
	result, err := db.ExecContext(ctx, `DELETE FROM work_models WHERE id=?`, id)
	if err != nil {
		return err
	}
	if n, _ := result.RowsAffected(); n == 0 {
		return ErrNotFound
	}
	_, err = db.ExecContext(ctx, `DELETE FROM work_model_channels WHERE model_id=?`, id)
	return err
}

// ---- Routing --------------------------------------------------------------------

// WorkRoute is one channel a request may try.
type WorkRoute struct {
	Channel       WorkChannel
	UpstreamModel string
	Priority      int
	Weight        int
}

// WorkRoutes orders a model's usable channels: enabled channels whose circuit
// breaker is closed, by priority, and within a priority by a weighted shuffle.
// When every binding is tripped, the tripped ones are offered instead so a
// recovered upstream is found without waiting out the timer.
func WorkRoutes(ctx context.Context, db *sql.DB, model WorkModel, now int64, random *rand.Rand) ([]WorkRoute, error) {
	channels, err := ListWorkChannels(ctx, db)
	if err != nil {
		return nil, err
	}
	byID := map[string]WorkChannel{}
	for _, channel := range channels {
		byID[channel.ID] = channel
	}
	var open, tripped []WorkRoute
	for _, binding := range model.Channels {
		channel, ok := byID[binding.ChannelID]
		if !ok || !channel.Enabled {
			continue
		}
		upstream := strings.TrimSpace(binding.UpstreamModel)
		if upstream == "" {
			upstream = model.Model
		}
		route := WorkRoute{Channel: channel, UpstreamModel: upstream, Priority: binding.Priority, Weight: max(binding.Weight, 0)}
		if binding.DisabledUntil > now {
			tripped = append(tripped, route)
		} else {
			open = append(open, route)
		}
	}
	if len(open) == 0 {
		open = tripped
	}
	sort.SliceStable(open, func(i, j int) bool { return open[i].Priority < open[j].Priority })
	out := make([]WorkRoute, 0, len(open))
	for start := 0; start < len(open); {
		end := start
		for end < len(open) && open[end].Priority == open[start].Priority {
			end++
		}
		out = append(out, weightedOrder(open[start:end], random)...)
		start = end
	}
	return out, nil
}

func weightedOrder(routes []WorkRoute, random *rand.Rand) []WorkRoute {
	pool := append([]WorkRoute(nil), routes...)
	out := make([]WorkRoute, 0, len(pool))
	for len(pool) > 0 {
		total := 0
		for _, route := range pool {
			total += max(route.Weight, 1)
		}
		pick := 0
		if random != nil {
			pick = random.IntN(total)
		} else {
			pick = rand.IntN(total)
		}
		index := 0
		for i, route := range pool {
			pick -= max(route.Weight, 1)
			if pick < 0 {
				index = i
				break
			}
		}
		out = append(out, pool[index])
		pool = append(pool[:index], pool[index+1:]...)
	}
	return out
}

// ---- Channel affinity -----------------------------------------------------------

// Affinity durations, in minutes since the conversation's last request.
const (
	WorkAffinityDefaultMinutes = 60
	WorkAffinityMaxMinutes     = 1440
)

// WorkAffinityMinutes clamps a stored or submitted duration (0 means the default).
func WorkAffinityMinutes(minutes int) int {
	if minutes <= 0 {
		return WorkAffinityDefaultMinutes
	}
	return min(minutes, WorkAffinityMaxMinutes)
}

// ValidWorkSessionKey reports whether a client's conversation key may be stored:
// 1–128 characters of letters, digits and ._:-
func ValidWorkSessionKey(key string) bool {
	if key == "" || len(key) > 128 {
		return false
	}
	for _, c := range key {
		if !(c >= 'a' && c <= 'z' || c >= 'A' && c <= 'Z' || c >= '0' && c <= '9' || c == '.' || c == '_' || c == ':' || c == '-') {
			return false
		}
	}
	return true
}

// WorkAffinityChannel is the channel a conversation is bound to, or "" when it
// has none or has been idle for longer than ttl.
func WorkAffinityChannel(ctx context.Context, db *sql.DB, userID, modelID, session string, ttl time.Duration, now time.Time) string {
	var channelID string
	var updated int64
	if err := db.QueryRowContext(ctx, `SELECT channel_id, updated_at FROM work_channel_affinity WHERE user_id=? AND model_id=? AND session_key=?`,
		userID, modelID, session).Scan(&channelID, &updated); err != nil {
		return ""
	}
	if now.Unix()-updated > int64(ttl/time.Second) {
		return ""
	}
	return channelID
}

// TouchWorkAffinity binds a conversation to the channel that just answered it
// and restarts its idle time. A repeat on the same channel is written at most
// every ttl/10 (up to a minute) to spare the database.
func TouchWorkAffinity(ctx context.Context, db *sql.DB, userID, modelID, session, channelID string, ttl time.Duration, now time.Time) {
	slack := min(ttl/10, time.Minute)
	_, _ = db.ExecContext(ctx, `INSERT INTO work_channel_affinity(user_id, model_id, session_key, channel_id, updated_at) VALUES(?,?,?,?,?)
		ON CONFLICT(user_id, model_id, session_key) DO UPDATE SET channel_id=excluded.channel_id, updated_at=excluded.updated_at
		WHERE work_channel_affinity.channel_id<>excluded.channel_id OR work_channel_affinity.updated_at<?`,
		userID, modelID, session, channelID, now.Unix(), now.Add(-slack).Unix())
	pruneWorkAffinity(ctx, db, now)
}

var workAffinityPrunedAt atomic.Int64

// pruneWorkAffinity drops bindings idle past the longest allowed duration, at
// most once an hour per process.
func pruneWorkAffinity(ctx context.Context, db *sql.DB, now time.Time) {
	last := workAffinityPrunedAt.Load()
	if now.Unix()-last < 3600 || !workAffinityPrunedAt.CompareAndSwap(last, now.Unix()) {
		return
	}
	_, _ = db.ExecContext(ctx, `DELETE FROM work_channel_affinity WHERE updated_at<?`, now.Add(-WorkAffinityMaxMinutes*time.Minute-time.Hour).Unix())
}

// PreferWorkRoute moves the route on channelID to the front and keeps the rest
// in order, so a failure there still falls over by priority and weight. A
// channel that is no longer offered (disabled, unbound, or tripped while others
// are healthy) leaves the order unchanged.
func PreferWorkRoute(routes []WorkRoute, channelID string) []WorkRoute {
	for i, route := range routes {
		if route.Channel.ID == channelID {
			if i == 0 {
				return routes
			}
			out := make([]WorkRoute, 0, len(routes))
			out = append(out, route)
			out = append(out, routes[:i]...)
			return append(out, routes[i+1:]...)
		}
	}
	return routes
}

// RecordWorkRouteResult maintains the binding's circuit breaker: failures count
// up and trip it for the channel's auto-disable minutes; a success resets it.
func RecordWorkRouteResult(ctx context.Context, db *sql.DB, modelID string, channel WorkChannel, ok bool) {
	if ok {
		_, _ = db.ExecContext(ctx, `UPDATE work_model_channels SET consecutive_errors=0, disabled_until=0
			WHERE model_id=? AND channel_id=? AND (consecutive_errors<>0 OR disabled_until<>0)`, modelID, channel.ID)
		return
	}
	_, _ = db.ExecContext(ctx, `UPDATE work_model_channels SET consecutive_errors=consecutive_errors+1 WHERE model_id=? AND channel_id=?`, modelID, channel.ID)
	if channel.AutoDisableErrors <= 0 || channel.AutoDisableMinutes <= 0 {
		return
	}
	until := time.Now().Add(time.Duration(channel.AutoDisableMinutes) * time.Minute).Unix()
	_, _ = db.ExecContext(ctx, `UPDATE work_model_channels SET disabled_until=?, consecutive_errors=0
		WHERE model_id=? AND channel_id=? AND consecutive_errors>=?`, until, modelID, channel.ID, channel.AutoDisableErrors)
}

// ---- Usage ----------------------------------------------------------------------

// WorkUsage is one relayed request. Cost is in USD; Credits is what was charged.
type WorkUsage struct {
	WorkSessionID    string  `json:"work_session_id,omitempty"`
	WorkSessionTitle string  `json:"work_session_title,omitempty"`
	ID               string  `json:"id"`
	UserID           string  `json:"user_id"`
	UserEmail        string  `json:"user_email,omitempty"`
	UserName         string  `json:"user_name,omitempty"`
	ModelID          string  `json:"model_id"`
	Model            string  `json:"model"`
	ModelLabel       string  `json:"model_label"`
	ChannelID        string  `json:"channel_id,omitempty"`
	ChannelName      string  `json:"channel_name,omitempty"`
	API              string  `json:"api"`
	InputTokens      int     `json:"input_tokens"`
	OutputTokens     int     `json:"output_tokens"`
	CacheReadTokens  int     `json:"cache_read_tokens"`
	CacheWriteTokens int     `json:"cache_write_tokens"`
	Cost             float64 `json:"cost"`
	Credits          float64 `json:"credits"`
	Status           string  `json:"status"`
	Error            string  `json:"error,omitempty"`
	HTTPStatus       int     `json:"http_status"`
	FirstByteMS      int64   `json:"first_byte_ms"`
	DurationMS       int64   `json:"duration_ms"`
	Period           string  `json:"period"`
	Stream           bool    `json:"stream"`
	Estimated        bool    `json:"estimated"`
	CreatedAt        int64   `json:"created_at"`
}

// NewWorkUsageID returns a usage id that sorts by creation time, so logs
// written within the same second keep their order.
func NewWorkUsageID() string {
	return fmt.Sprintf("wu_%016x%s", time.Now().UnixNano(), strings.TrimPrefix(genID(""), "_"))
}

func InsertWorkUsage(ctx context.Context, db *sql.DB, usage WorkUsage) error {
	if usage.ID == "" {
		usage.ID = NewWorkUsageID()
	}
	if usage.CreatedAt == 0 {
		usage.CreatedAt = time.Now().Unix()
	}
	_, err := db.ExecContext(ctx, `INSERT INTO work_usage_logs(id, user_id, model_id, model, model_label, channel_id, api, input_tokens, output_tokens,
		cache_read_tokens, cache_write_tokens, cost, credits, status, error, http_status, first_byte_ms, duration_ms, period, stream, estimated, created_at, work_session_id, work_session_title)
		VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
		usage.ID, usage.UserID, usage.ModelID, usage.Model, usage.ModelLabel, usage.ChannelID, usage.API, usage.InputTokens, usage.OutputTokens,
		usage.CacheReadTokens, usage.CacheWriteTokens, usage.Cost, usage.Credits, usage.Status, usage.Error, usage.HTTPStatus, usage.FirstByteMS,
		usage.DurationMS, usage.Period, boolInt(usage.Stream), boolInt(usage.Estimated), usage.CreatedAt, usage.WorkSessionID, usage.WorkSessionTitle)
	return err
}

// WorkUsageFilter narrows a usage listing. Query matches the user's email or name.
type WorkUsageFilter struct {
	Model   string
	UserID  string
	ModelID string
	Status  string
	Query   string
	From    int64
	To      int64
	Limit   int
	Offset  int
}

// WorkUsageTotals sums the filtered rows.
type WorkUsageTotals struct {
	Requests         int     `json:"requests"`
	Errors           int     `json:"errors"`
	InputTokens      int64   `json:"input_tokens"`
	OutputTokens     int64   `json:"output_tokens"`
	CacheReadTokens  int64   `json:"cache_read_tokens"`
	CacheWriteTokens int64   `json:"cache_write_tokens"`
	Credits          float64 `json:"credits"`
	Cost             float64 `json:"cost"`
}

// clause is the FROM and WHERE shared by the listing and filtered deletion,
// so "delete filtered" removes exactly the rows the administrator sees.
func (filter WorkUsageFilter) clause() (string, []any) {
	where := []string{"1=1"}
	args := []any{}
	if filter.UserID != "" {
		where, args = append(where, "l.user_id=?"), append(args, filter.UserID)
	}
	if filter.ModelID != "" {
		where, args = append(where, "l.model_id=?"), append(args, filter.ModelID)
	}
	if filter.Model != "" {
		where, args = append(where, "l.model=?"), append(args, filter.Model)
	}
	if filter.Status != "" {
		where, args = append(where, "l.status=?"), append(args, filter.Status)
	}
	if query := strings.TrimSpace(filter.Query); query != "" {
		like := "%" + strings.ToLower(query) + "%"
		where, args = append(where, "(lower(u.email) LIKE ? OR lower(u.name) LIKE ? OR lower(l.model) LIKE ? OR lower(l.work_session_title) LIKE ? OR lower(l.work_session_id) LIKE ?)"), append(args, like, like, like, like, like)
	}
	if filter.From > 0 {
		where, args = append(where, "l.created_at>=?"), append(args, filter.From)
	}
	if filter.To > 0 {
		where, args = append(where, "l.created_at<?"), append(args, filter.To)
	}
	return ` FROM work_usage_logs l LEFT JOIN users u ON u.id=l.user_id LEFT JOIN work_channels c ON c.id=l.channel_id WHERE ` + strings.Join(where, " AND "), args
}

func ListWorkUsage(ctx context.Context, db *sql.DB, filter WorkUsageFilter) ([]WorkUsage, WorkUsageTotals, error) {
	clause, args := filter.clause()
	var totals WorkUsageTotals
	if err := db.QueryRowContext(ctx, `SELECT COUNT(*), COALESCE(SUM(CASE WHEN l.status='error' THEN 1 ELSE 0 END),0),
		COALESCE(SUM(l.input_tokens),0), COALESCE(SUM(l.output_tokens),0), COALESCE(SUM(l.cache_read_tokens),0), COALESCE(SUM(l.cache_write_tokens),0),
		COALESCE(SUM(l.credits),0), COALESCE(SUM(l.cost),0)`+clause, args...).Scan(
		&totals.Requests, &totals.Errors, &totals.InputTokens, &totals.OutputTokens, &totals.CacheReadTokens, &totals.CacheWriteTokens, &totals.Credits, &totals.Cost); err != nil {
		return nil, totals, err
	}
	limit := filter.Limit
	if limit <= 0 || limit > 200 {
		limit = 50
	}
	rows, err := db.QueryContext(ctx, `SELECT l.id, l.user_id, COALESCE(u.email,''), COALESCE(u.name,''), l.model_id, l.model, l.model_label, l.channel_id, COALESCE(c.name,''),
		l.api, l.input_tokens, l.output_tokens, l.cache_read_tokens, l.cache_write_tokens, l.cost, l.credits, l.status, l.error, l.http_status,
		l.first_byte_ms, l.duration_ms, l.period, l.stream, l.estimated, l.created_at, l.work_session_id, l.work_session_title`+clause+` ORDER BY l.created_at DESC, l.id DESC LIMIT ? OFFSET ?`,
		append(args, limit, max(filter.Offset, 0))...)
	if err != nil {
		return nil, totals, err
	}
	defer rows.Close()
	out := []WorkUsage{}
	for rows.Next() {
		var usage WorkUsage
		var stream, estimated int
		if err := rows.Scan(&usage.ID, &usage.UserID, &usage.UserEmail, &usage.UserName, &usage.ModelID, &usage.Model, &usage.ModelLabel, &usage.ChannelID,
			&usage.ChannelName, &usage.API, &usage.InputTokens, &usage.OutputTokens, &usage.CacheReadTokens, &usage.CacheWriteTokens, &usage.Cost,
			&usage.Credits, &usage.Status, &usage.Error, &usage.HTTPStatus, &usage.FirstByteMS, &usage.DurationMS, &usage.Period, &stream, &estimated,
			&usage.CreatedAt, &usage.WorkSessionID, &usage.WorkSessionTitle); err != nil {
			return nil, totals, err
		}
		usage.Stream, usage.Estimated = stream == 1, estimated == 1
		out = append(out, usage)
	}
	return out, totals, rows.Err()
}

// DeleteWorkUsage removes one Work call log row.
func DeleteWorkUsage(ctx context.Context, db *sql.DB, id string) error {
	res, err := db.ExecContext(ctx, `DELETE FROM work_usage_logs WHERE id=?`, id)
	if err != nil {
		return err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return ErrNotFound
	}
	return nil
}

// DeleteWorkUsageByFilter removes every Work call log row the filter lists and
// returns how many went. Limit and Offset are ignored. Like the chat log, it
// resolves ids first (the search needs the users join) and deletes in batches.
func DeleteWorkUsageByFilter(ctx context.Context, db *sql.DB, filter WorkUsageFilter) (int64, error) {
	clause, args := filter.clause()
	rows, err := db.QueryContext(ctx, `SELECT l.id`+clause, args...)
	if err != nil {
		return 0, err
	}
	var ids []string
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			rows.Close()
			return 0, err
		}
		ids = append(ids, id)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return 0, err
	}
	var deleted int64
	for start := 0; start < len(ids); start += usageDeleteBatch {
		chunk := ids[start:min(start+usageDeleteBatch, len(ids))]
		batch := make([]any, len(chunk))
		for i, id := range chunk {
			batch[i] = id
		}
		placeholders := strings.TrimSuffix(strings.Repeat("?,", len(chunk)), ",")
		res, err := db.ExecContext(ctx, "DELETE FROM work_usage_logs WHERE id IN ("+placeholders+")", batch...)
		if err != nil {
			return deleted, err
		}
		n, _ := res.RowsAffected()
		deleted += n
	}
	return deleted, nil
}
