package api

import (
	"context"
	"errors"
	"net/http"
	"strings"
	"time"

	"aivory/server/internal/store"
)

func workTitleHandler(d Deps, w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	var body struct {
		Text         string `json:"text"`
		Locale       string `json:"locale"`
		SessionID    string `json:"session_id"`
		SessionTitle string `json:"session_title"`
	}
	if err := decodeJSON(r, &body); err != nil {
		writeError(w, http.StatusBadRequest, errInvalidInput)
		return
	}
	source := strings.TrimSpace(body.Text)
	if source == "" || len(source) > 4800 || len(body.Locale) > 32 {
		writeError(w, http.StatusBadRequest, errInvalidInput)
		return
	}
	if body.SessionID != "" && !store.ValidWorkSessionKey(body.SessionID) {
		writeError(w, http.StatusBadRequest, errInvalidInput)
		return
	}
	if len([]rune(body.SessionTitle)) > 120 {
		writeError(w, http.StatusBadRequest, errInvalidInput)
		return
	}
	if d.Orchestrator == nil {
		writeError(w, http.StatusServiceUnavailable, errors.New("title generation is unavailable"))
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 30*time.Second)
	defer cancel()
	ctx = store.WithWorkSession(ctx, body.SessionID, strings.TrimSpace(body.SessionTitle))
	title, err := d.Orchestrator.GenerateTitle(ctx, "", authUser(r).ID, source, body.Locale)
	if err != nil {
		writeError(w, http.StatusBadGateway, err)
		return
	}
	if title != "" {
		if err := store.UpdateWorkSessionTitle(ctx, d.DB, authUser(r).ID, body.SessionID, title); err != nil {
			writeError(w, http.StatusInternalServerError, err)
			return
		}
	}
	writeJSON(w, http.StatusOK, map[string]string{"title": title})
}
