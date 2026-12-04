package api

import (
	"context"
	"errors"
	"net/http"
	"strings"
	"time"
)

func workTitleHandler(d Deps, w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	var body struct {
		Text   string `json:"text"`
		Locale string `json:"locale"`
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
	if d.Orchestrator == nil {
		writeError(w, http.StatusServiceUnavailable, errors.New("title generation is unavailable"))
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 30*time.Second)
	defer cancel()
	title, err := d.Orchestrator.GenerateTitle(ctx, "", authUser(r).ID, source, body.Locale)
	if err != nil {
		writeError(w, http.StatusBadGateway, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{"title": title})
}
