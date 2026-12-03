package api

import (
	"errors"
	"net/http"
	"strings"

	"aivory/server/internal/envcfg"
	"aivory/server/internal/store"
)

// defaultMemoryConfidence is the confidence stored for a user-created memory;
// overridable via env, defaults to the original 0.95.
var defaultMemoryConfidence = envcfg.F64("AIVORY_API_CONFIDENCE", 0.95)

// listMemoriesHandler returns the user's memories.
func listMemoriesHandler(d Deps, w http.ResponseWriter, r *http.Request) {
	u := authUser(r)
	status := r.URL.Query().Get("status")
	rows, err := store.ListMemories(r.Context(), d.DB, u.ID, status)
	if err != nil {
		writeError(w, 500, err)
		return
	}
	writeJSON(w, 200, rows)
}

// listUserMemoriesAdmin returns one user's memories for the admin user-detail
// view. The route is read-only and gated by requireAdmin in router.go.
func listUserMemoriesAdmin(d Deps, w http.ResponseWriter, r *http.Request) {
	userID := pathParam(r, "id")
	if _, err := store.FindUserByID(r.Context(), d.DB, userID); err != nil {
		if errors.Is(err, store.ErrNotFound) {
			writeError(w, http.StatusNotFound, errNotFound)
			return
		}
		writeError(w, http.StatusInternalServerError, err)
		return
	}

	rows, err := store.ListMemories(r.Context(), d.DB, userID, r.URL.Query().Get("status"))
	if err != nil {
		writeError(w, http.StatusInternalServerError, err)
		return
	}
	writeJSON(w, http.StatusOK, rows)
}

type createMemoryReq struct {
	MemoryText string `json:"memory_text"`
	Slot       string `json:"slot"`
	Value      string `json:"value"`
}

// createMemoryHandler saves a memory the user typed. Text that matches a
// saved memory refreshes it instead of adding a duplicate.
func createMemoryHandler(d Deps, w http.ResponseWriter, r *http.Request) {
	u := authUser(r)
	var req createMemoryReq
	if err := decodeJSON(r, &req); err != nil {
		writeError(w, 400, errInvalidInput)
		return
	}
	if strings.TrimSpace(req.MemoryText) == "" {
		writeError(w, 400, errors.New("memory_text required"))
		return
	}
	m, existed, err := store.SaveExplicitMemory(r.Context(), d.DB, store.Memory{
		UserID:     u.ID,
		MemoryText: req.MemoryText,
		Slot:       req.Slot,
		Value:      req.Value,
		Status:     store.MemoryStatusActive,
		Confidence: defaultMemoryConfidence,
	})
	if err != nil {
		writeError(w, 500, err)
		return
	}
	status := http.StatusCreated
	if existed {
		status = http.StatusOK
	}
	writeJSON(w, status, savedMemoryResponse{Memory: m, AlreadySaved: existed})
}

// savedMemoryResponse is the memory plus whether it already existed.
type savedMemoryResponse struct {
	*store.Memory
	AlreadySaved bool `json:"already_saved,omitempty"`
}

type updateMemoryReq struct {
	MemoryText *string `json:"memory_text"`
	Slot       *string `json:"slot"`
	Value      *string `json:"value"`
	Status     *string `json:"status"`
	Reason     *string `json:"reason"`
}

// updateMemoryHandler edits the user-visible fields. Omitted fields keep
// their stored value.
func updateMemoryHandler(d Deps, w http.ResponseWriter, r *http.Request) {
	u := authUser(r)
	id := pathParam(r, "id")
	var req updateMemoryReq
	if err := decodeJSON(r, &req); err != nil {
		writeError(w, 400, errInvalidInput)
		return
	}
	m, err := store.UpdateMemory(r.Context(), d.DB, id, u.ID, store.MemoryPatch{
		MemoryText: req.MemoryText,
		Slot:       req.Slot,
		Value:      req.Value,
		Status:     req.Status,
		Reason:     req.Reason,
	})
	if errors.Is(err, store.ErrNotFound) {
		writeError(w, 404, errNotFound)
		return
	}
	if err != nil {
		writeError(w, 400, err)
		return
	}
	writeJSON(w, 200, m)
}

// deleteMemoryHandler removes a memory.
func deleteMemoryHandler(d Deps, w http.ResponseWriter, r *http.Request) {
	u := authUser(r)
	id := pathParam(r, "id")
	if err := store.DeleteMemory(r.Context(), d.DB, id, u.ID); err != nil {
		writeError(w, 404, errNotFound)
		return
	}
	writeJSON(w, 200, map[string]bool{"ok": true})
}
