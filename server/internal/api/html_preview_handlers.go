package api

import (
	"errors"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"unicode/utf8"

	"aivory/server/internal/store"
)

const maxHTMLPreviewShareBytes = 1 << 20

const adminHTMLPreviewSharePageSize = 50

func createHTMLPreviewShareHandler(d Deps, w http.ResponseWriter, r *http.Request) {
	var input struct {
		HTML string `json:"html"`
	}
	if err := decodeJSON(r, &input); err != nil {
		writeError(w, http.StatusBadRequest, errInvalidInput)
		return
	}
	if strings.TrimSpace(input.HTML) == "" || !utf8.ValidString(input.HTML) {
		writeError(w, http.StatusBadRequest, errors.New("html is required"))
		return
	}
	if len(input.HTML) > maxHTMLPreviewShareBytes {
		writeError(w, http.StatusRequestEntityTooLarge, errors.New("html preview is too large"))
		return
	}
	share, err := store.CreateHTMLPreviewShare(r.Context(), d.DB, authUser(r).ID, input.HTML)
	if errors.Is(err, store.ErrNotFound) {
		writeError(w, http.StatusForbidden, errors.New("artifact publishing is not allowed"))
		return
	}
	if err != nil {
		writeError(w, http.StatusInternalServerError, err)
		return
	}
	path := "/api/public/html-previews/" + url.PathEscape(share.ID)
	writeJSON(w, http.StatusCreated, map[string]any{
		"id": share.ID, "url": path, "created_at": share.CreatedAt,
	})
}

// publicHTMLPreviewShareHandler returns only the shared HTML bytes. The CSP
// sandbox creates an opaque origin without mutating or wrapping the document,
// so the public page contains no Aivory UI, code viewer, or explanatory copy.
func publicHTMLPreviewShareHandler(d Deps, w http.ResponseWriter, r *http.Request) {
	share, err := store.GetHTMLPreviewShare(r.Context(), d.DB, pathParam(r, "token"))
	if err != nil {
		writeError(w, http.StatusNotFound, errNotFound)
		return
	}
	// `upgrade-insecure-requests` is only meaningful — and only safe — when the
	// browser↔edge connection is HTTPS, where it stops `http://` subresources
	// being blocked as mixed content. On a plain-HTTP deployment it instead
	// rewrites SAME-ORIGIN subresources to https, and the shared preview's own
	// `/tailwind-browser.js` then fails with ERR_SSL_PROTOCOL_ERROR, leaving the
	// shared artifact completely unstyled. Same transport predicate the session
	// cookies use, for the same reason.
	csp := "sandbox allow-scripts allow-popups allow-popups-to-escape-sandbox"
	if secureCookie(r) {
		csp += "; upgrade-insecure-requests"
	}
	w.Header().Set("Content-Security-Policy", csp)
	w.Header().Set("Referrer-Policy", "no-referrer")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write([]byte(share.HTML))
}

func listHTMLPreviewSharesAdmin(d Deps, w http.ResponseWriter, r *http.Request) {
	limit, _ := strconv.Atoi(r.URL.Query().Get("limit"))
	offset, _ := strconv.Atoi(r.URL.Query().Get("offset"))
	if limit <= 0 {
		limit = adminHTMLPreviewSharePageSize
	}
	if limit > 200 {
		limit = 200
	}
	if offset < 0 {
		offset = 0
	}
	search := r.URL.Query().Get("q")
	total, err := store.CountAdminHTMLPreviewShares(r.Context(), d.DB, search)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err)
		return
	}
	items, err := store.ListAdminHTMLPreviewShares(r.Context(), d.DB, search, limit, offset)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"items": items, "total": total, "limit": limit, "offset": offset,
	})
}

func deleteHTMLPreviewShareAdmin(d Deps, w http.ResponseWriter, r *http.Request) {
	id := strings.TrimSpace(pathParam(r, "id"))
	if id == "" {
		writeError(w, http.StatusBadRequest, errInvalidInput)
		return
	}
	if err := store.DeleteAdminHTMLPreviewShare(r.Context(), d.DB, id); errors.Is(err, store.ErrNotFound) {
		writeError(w, http.StatusNotFound, errNotFound)
		return
	} else if err != nil {
		writeError(w, http.StatusInternalServerError, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}
