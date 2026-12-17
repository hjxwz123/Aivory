package api

import (
	"errors"
	"net/http"
	"strconv"
	"strings"
	"time"

	"aivory/server/internal/store"
)

func meDailyUsageHandler(d Deps, w http.ResponseWriter, r *http.Request) {
	ctx, userID := r.Context(), authUser(r).ID
	now, zone := time.Now(), store.SystemLocation(d.DB)
	start, end := store.CalendarDay(now, zone)
	permissions, err := requestPermissions(d, r)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err)
		return
	}
	config, err := store.GetDailyCheckinConfig(d.DB)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err)
		return
	}
	claim, err := store.GetDailyCheckin(ctx, d.DB, userID, start, end)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err)
		return
	}
	var firstClaim string
	if err := d.DB.QueryRowContext(ctx, `SELECT COALESCE(MIN(day), '') FROM daily_checkins WHERE user_id=?`, userID).Scan(&firstClaim); err != nil {
		writeError(w, http.StatusInternalServerError, err)
		return
	}
	// A group without check-in gets no calendar at all, past claims included.
	// Credits already claimed stay in the balance.
	if !permissions.AllowCheckin {
		config.Enabled, claim, firstClaim = false, nil, ""
	}
	balance, err := store.GetCreditBalance(ctx, d.DB, userID)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err)
		return
	}
	days, err := store.ListDailyUsage(ctx, d.DB, userID, now, zone)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err)
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, http.StatusOK, map[string]any{
		"credits": creditsSnapshot(d, balance), "days": days, "time_zone": zone.String(), "next_day_at": end.Unix(),
		"checkin_enabled": config.Enabled, "checkin": claim, "first_checkin_date": firstClaim,
	})
}

// meUsageRecordsHandler lists the caller's own calls from usage_logs. It reuses
// the admin diagnostic log instead of keeping a second record, so rows vanish
// when an administrator prunes that log.
func meUsageRecordsHandler(d Deps, w http.ResponseWriter, r *http.Request) {
	query := r.URL.Query()
	limit, _ := strconv.Atoi(query.Get("limit"))
	offset, _ := strconv.Atoi(query.Get("offset"))
	records, total, err := store.ListPersonalUsageRecords(r.Context(), d.DB, authUser(r).ID, limit, offset)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err)
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, http.StatusOK, map[string]any{"records": records, "total": total})
}

func meCheckinHistoryHandler(d Deps, w http.ResponseWriter, r *http.Request) {
	value := r.URL.Query().Get("month")
	month, err := time.Parse("2006-01", value)
	if err != nil || month.Year() < 1 || month.Year() >= 9999 {
		writeError(w, http.StatusBadRequest, errInvalidInput)
		return
	}
	claims, err := store.ListDailyCheckins(r.Context(), d.DB, authUser(r).ID, month)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err)
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, http.StatusOK, claims)
}

func claimDailyCheckinHandler(d Deps, w http.ResponseWriter, r *http.Request) {
	ctx, userID := r.Context(), authUser(r).ID
	now, zone := time.Now(), store.SystemLocation(d.DB)
	if expected := strings.TrimSpace(r.URL.Query().Get("date")); expected != "" && expected != now.In(zone).Format("2006-01-02") {
		writeError(w, http.StatusConflict, errors.New("daily_checkin_day_changed"))
		return
	}
	permissions, err := requestPermissions(d, r)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err)
		return
	}
	if !permissions.AllowCheckin {
		// Same answer as a site-wide switch-off, so an open page refreshes.
		writeError(w, http.StatusConflict, store.ErrDailyCheckinDisabled)
		return
	}
	claim, awarded, err := store.ClaimDailyCheckin(ctx, d.DB, userID, now, zone)
	if errors.Is(err, store.ErrDailyCheckinDisabled) {
		writeError(w, http.StatusConflict, err)
		return
	}
	if err != nil {
		writeError(w, http.StatusInternalServerError, err)
		return
	}
	balance, err := store.GetCreditBalance(ctx, d.DB, userID)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err)
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, http.StatusOK, map[string]any{"checkin": claim, "awarded": awarded, "credits": creditsSnapshot(d, balance)})
}
