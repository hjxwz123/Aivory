package api

import (
	"encoding/json"
	"errors"
	"net/http"
	"strings"

	"aivory/server/internal/store"
)

func workShareHandler(d Deps, w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	userID := authUser(r).ID
	sessionID := pathParam(r, "id")
	if sessionID == "" || len(sessionID) > 128 || strings.TrimSpace(sessionID) != sessionID {
		writeError(w, http.StatusBadRequest, errInvalidInput)
		return
	}

	switch r.Method {
	case http.MethodGet:
		share, err := store.GetWorkShareInfo(r.Context(), d.DB, userID, sessionID)
		if errors.Is(err, store.ErrNotFound) {
			writeJSON(w, http.StatusOK, map[string]any{"share": nil})
			return
		}
		if err != nil {
			writeError(w, http.StatusInternalServerError, err)
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"share": shareInfo{ID: share.ID, CreatedAt: share.CreatedAt}})
	case http.MethodPost:
		createWorkShare(d, w, r, userID, sessionID)
	case http.MethodDelete:
		if err := store.DeleteWorkShare(r.Context(), d.DB, userID, sessionID); err != nil {
			writeError(w, http.StatusInternalServerError, err)
			return
		}
		writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
	}
}

func createWorkShare(d Deps, w http.ResponseWriter, r *http.Request, userID, sessionID string) {
	// Work conversations can live only on the local device. Accept an explicit
	// text projection from that device and construct the public schema here.
	var input struct {
		Title    string `json:"title"`
		Messages []struct {
			Role      string `json:"role"`
			Text      string `json:"text"`
			CreatedAt int64  `json:"created_at"`
		} `json:"messages"`
	}
	if err := decodeJSON(r, &input); err != nil || len(input.Messages) == 0 {
		writeError(w, http.StatusBadRequest, errInvalidInput)
		return
	}
	identities, err := store.UserIdentities(r.Context(), d.DB, []string{userID})
	if err != nil {
		writeError(w, http.StatusInternalServerError, err)
		return
	}
	author := identities[userID]
	snapshot := make([]publicShareMessage, 0, len(input.Messages))
	for _, message := range input.Messages {
		if (message.Role != "user" && message.Role != "assistant") || strings.TrimSpace(message.Text) == "" {
			writeError(w, http.StatusBadRequest, errInvalidInput)
			return
		}
		blocks, _ := json.Marshal([]map[string]string{{"kind": "text", "text": message.Text}})
		row := publicShareMessage{
			Role: message.Role, Blocks: blocks, Citations: json.RawMessage("[]"),
			Attachments: json.RawMessage("[]"), CreatedAt: message.CreatedAt,
		}
		if row.Role == "user" {
			row.AuthorName, row.AuthorAvatar = author.Name, author.AvatarURL
		}
		snapshot = append(snapshot, row)
	}
	data, err := json.Marshal(snapshot)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err)
		return
	}
	title, _ := truncateRunes(strings.TrimSpace(input.Title), 256)
	share, err := store.CreateWorkShare(r.Context(), d.DB, userID, sessionID, title, data)
	if errors.Is(err, store.ErrNotFound) {
		writeError(w, http.StatusForbidden, errSharingGroupPermission)
		return
	}
	if err != nil {
		writeError(w, http.StatusInternalServerError, err)
		return
	}
	writeJSON(w, http.StatusCreated, shareInfo{ID: share.ID, CreatedAt: share.CreatedAt})
}
