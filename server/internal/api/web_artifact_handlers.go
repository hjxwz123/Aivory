package api

import (
	"encoding/json"
	"errors"
	"io"
	"mime/multipart"
	"net/http"
	"net/url"
	"os"
	"path"
	"strconv"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"aivory/server/internal/envcfg"
	"aivory/server/internal/store"
)

// ===== Artifacts: published multi-file web pages =====
//
// An Artifact is an entry HTML document plus the stylesheets, scripts and
// assets it loads by relative path, published from a chat reply or a
// work-mode task. The bytes are ordinary files in the owner's file space
// (grouped under an "Artifacts" folder, counted in the storage quota) and are
// served at /api/public/web-artifacts/<token>/<path>. Every response carries
// a CSP sandbox, so a page runs in an opaque origin and cannot use the
// visitor's Aivory session.

var (
	maxWebArtifactFiles      = envcfg.Int("AIVORY_API_WEB_ARTIFACT_MAX_FILES", 200)
	maxWebArtifactFileBytes  = envcfg.Int64("AIVORY_API_WEB_ARTIFACT_MAX_FILE_BYTES", 10<<20)
	maxWebArtifactTotalBytes = envcfg.Int64("AIVORY_API_WEB_ARTIFACT_MAX_TOTAL_BYTES", 25<<20)
)

const (
	maxWebArtifactManifestBytes = 256 << 10
	maxWebArtifactTitleRunes    = 120
	maxWebArtifactPathBytes     = 240
	maxWebArtifactPathDepth     = 12
	webArtifactFolder           = "Artifacts"
	webArtifactPublicPrefix     = "/api/public/web-artifacts/"
)

var errWebArtifactSharing = errors.New("artifact publishing is not allowed")

// webArtifactTypes is the allowlist of servable files and the type each is
// served as. Anything else is refused at upload, so the public route never
// has to guess (and never serves an unknown type a browser might sniff).
var webArtifactTypes = map[string]string{
	".html": "text/html; charset=utf-8", ".htm": "text/html; charset=utf-8",
	".css": "text/css; charset=utf-8",
	".js":  "text/javascript; charset=utf-8", ".mjs": "text/javascript; charset=utf-8", ".cjs": "text/javascript; charset=utf-8",
	".json": "application/json", ".map": "application/json", ".webmanifest": "application/manifest+json",
	".txt": "text/plain; charset=utf-8", ".md": "text/markdown; charset=utf-8", ".csv": "text/csv; charset=utf-8",
	".xml": "application/xml", ".svg": "image/svg+xml",
	".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp",
	".avif": "image/avif", ".ico": "image/x-icon", ".bmp": "image/bmp",
	".woff": "font/woff", ".woff2": "font/woff2", ".ttf": "font/ttf", ".otf": "font/otf",
	".mp3": "audio/mpeg", ".wav": "audio/wav", ".ogg": "audio/ogg", ".m4a": "audio/mp4",
	".mp4": "video/mp4", ".webm": "video/webm",
	".wasm": "application/wasm", ".glb": "model/gltf-binary", ".gltf": "model/gltf+json",
	".pdf": "application/pdf",
}

func webArtifactType(name string) (string, bool) {
	value, ok := webArtifactTypes[strings.ToLower(path.Ext(name))]
	return value, ok
}

func isWebArtifactHTML(name string) bool {
	ext := strings.ToLower(path.Ext(name))
	return ext == ".html" || ext == ".htm"
}

// cleanWebArtifactPath accepts a relative, "/"-separated path made of
// visible segments: no "..", no hidden files, no empty segments.
func cleanWebArtifactPath(raw string) (string, bool) {
	value := strings.TrimPrefix(strings.ReplaceAll(strings.TrimSpace(raw), "\\", "/"), "./")
	if value == "" || len(value) > maxWebArtifactPathBytes || !utf8.ValidString(value) || strings.HasPrefix(value, "/") {
		return "", false
	}
	segments := strings.Split(value, "/")
	if len(segments) > maxWebArtifactPathDepth {
		return "", false
	}
	for _, segment := range segments {
		if segment == "" || segment == "." || segment == ".." || strings.HasPrefix(segment, ".") {
			return "", false
		}
		for _, r := range segment {
			if r < 0x20 || r == 0x7f || r == '?' || r == '#' || r == '%' {
				return "", false
			}
		}
	}
	return value, true
}

// webArtifactFolderName is the Files-page folder for one Artifact's files:
// its title plus a short id so two "Landing page"s stay apart.
func webArtifactFolderName(title, id string) string {
	cleaned := strings.Map(func(r rune) rune {
		if r == '/' || r == '\\' || unicode.IsControl(r) {
			return ' '
		}
		return r
	}, title)
	cleaned = strings.Join(strings.Fields(cleaned), " ")
	cleaned = strings.TrimLeft(cleaned, ".")
	if runes := []rune(cleaned); len(runes) > 60 {
		cleaned = strings.TrimSpace(string(runes[:60]))
	}
	if cleaned == "" {
		cleaned = "Artifact"
	}
	short := strings.TrimPrefix(id, store.WebArtifactIDPrefix)
	if len(short) > 6 {
		short = short[:6]
	}
	return cleaned + " (" + short + ")"
}

// storageSafeName keeps a recognizable, filesystem-safe basename on disk.
func storageSafeName(name string) string {
	base := path.Base(name)
	var b strings.Builder
	for _, r := range base {
		switch {
		case r >= 'a' && r <= 'z', r >= 'A' && r <= 'Z', r >= '0' && r <= '9', r == '.', r == '-', r == '_':
			b.WriteRune(r)
		default:
			b.WriteByte('_')
		}
	}
	safe := strings.Trim(b.String(), "._")
	if safe == "" {
		return "file"
	}
	if len(safe) > 80 {
		safe = safe[len(safe)-80:]
	}
	return safe
}

func webArtifactPublicURL(id string) string {
	return webArtifactPublicPrefix + url.PathEscape(id) + "/"
}

type webArtifactManifest struct {
	Title  string   `json:"title"`
	Entry  string   `json:"entry"`
	Source string   `json:"source"`
	Paths  []string `json:"paths"`
}

// createWebArtifactHandler accepts multipart/form-data: a "manifest" JSON
// field first ({title, entry, source, paths}), then one "file" part per path
// in the same order. Parts are streamed to disk one at a time.
func createWebArtifactHandler(d Deps, w http.ResponseWriter, r *http.Request) {
	user := authUser(r)
	r.Body = http.MaxBytesReader(w, r.Body, maxWebArtifactTotalBytes+maxWebArtifactManifestBytes+(1<<20))
	reader, err := r.MultipartReader()
	if err != nil {
		writeError(w, http.StatusBadRequest, errInvalidInput)
		return
	}
	part, err := reader.NextPart()
	if err != nil || part.FormName() != "manifest" {
		writeError(w, http.StatusBadRequest, errors.New("the manifest must come first"))
		return
	}
	var manifest webArtifactManifest
	raw, err := io.ReadAll(io.LimitReader(part, maxWebArtifactManifestBytes+1))
	_ = part.Close()
	if err != nil || len(raw) > maxWebArtifactManifestBytes || json.Unmarshal(raw, &manifest) != nil {
		writeError(w, http.StatusBadRequest, errInvalidInput)
		return
	}
	paths, entry, status, err := validateWebArtifactManifest(&manifest)
	if err != nil {
		writeError(w, status, err)
		return
	}
	allowed, err := store.WebArtifactPublishingAllowed(r.Context(), d.DB, user.ID)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err)
		return
	}
	if !allowed {
		writeError(w, http.StatusForbidden, errWebArtifactSharing)
		return
	}

	id := store.NewWebArtifactID()
	folder := webArtifactFolderName(manifest.Title, id)
	written := make([]store.NewWebArtifactFile, 0, len(paths))
	cleanup := func() {
		for _, file := range written {
			_ = os.Remove(file.StoragePath)
		}
	}
	var total int64
	for index := 0; ; index++ {
		part, err := reader.NextPart()
		if errors.Is(err, io.EOF) {
			break
		}
		if err != nil {
			cleanup()
			writeError(w, http.StatusBadRequest, errInvalidInput)
			return
		}
		if part.FormName() != "file" || index >= len(paths) {
			_ = part.Close()
			cleanup()
			writeError(w, http.StatusBadRequest, errors.New("files must follow the manifest paths"))
			return
		}
		file, status, err := writeWebArtifactPart(d, user.ID, part, paths[index], folder, maxWebArtifactTotalBytes-total)
		_ = part.Close()
		if err != nil {
			cleanup()
			writeError(w, status, err)
			return
		}
		written = append(written, file)
		total += file.SizeBytes
	}
	if len(written) != len(paths) {
		cleanup()
		writeError(w, http.StatusBadRequest, errors.New("a file is missing"))
		return
	}

	artifact, err := store.CreateWebArtifact(r.Context(), d.DB, store.WebArtifact{
		ID: id, UserID: user.ID, Title: manifest.Title, Entry: entry, Source: manifest.Source,
	}, written)
	if err != nil {
		cleanup()
		switch {
		case errors.Is(err, store.ErrNotFound):
			writeError(w, http.StatusForbidden, errWebArtifactSharing)
		case errors.Is(err, store.ErrStorageQuotaExceeded):
			writeError(w, http.StatusInsufficientStorage, err)
		default:
			writeError(w, http.StatusInternalServerError, err)
		}
		return
	}
	writeJSON(w, http.StatusCreated, map[string]any{
		"id": artifact.ID, "url": webArtifactPublicURL(artifact.ID), "title": artifact.Title, "entry": artifact.Entry,
		"source": artifact.Source, "file_count": artifact.FileCount, "size_bytes": artifact.SizeBytes,
		"created_at": artifact.CreatedAt, "paths": paths, "folder": webArtifactFolder + "/" + folder,
	})
}

func validateWebArtifactManifest(manifest *webArtifactManifest) ([]string, string, int, error) {
	if len(manifest.Paths) == 0 {
		return nil, "", http.StatusBadRequest, errors.New("add at least one file")
	}
	if len(manifest.Paths) > maxWebArtifactFiles {
		return nil, "", http.StatusRequestEntityTooLarge, errors.New("too many files (at most " + strconv.Itoa(maxWebArtifactFiles) + ")")
	}
	paths := make([]string, 0, len(manifest.Paths))
	seen := map[string]bool{}
	for _, raw := range manifest.Paths {
		cleaned, ok := cleanWebArtifactPath(raw)
		if !ok {
			return nil, "", http.StatusBadRequest, errors.New("invalid file path: " + truncateForError(raw))
		}
		if _, ok := webArtifactType(cleaned); !ok {
			return nil, "", http.StatusBadRequest, errors.New("unsupported file type: " + cleaned)
		}
		if seen[cleaned] {
			return nil, "", http.StatusBadRequest, errors.New("duplicate file path: " + cleaned)
		}
		seen[cleaned] = true
		paths = append(paths, cleaned)
	}
	entry := strings.TrimSpace(manifest.Entry)
	if entry == "" {
		for _, candidate := range []string{"index.html", "index.htm"} {
			if seen[candidate] {
				entry = candidate
				break
			}
		}
		if entry == "" {
			for _, candidate := range paths {
				if isWebArtifactHTML(candidate) {
					entry = candidate
					break
				}
			}
		}
	} else if cleaned, ok := cleanWebArtifactPath(entry); ok {
		entry = cleaned
	} else {
		entry = ""
	}
	if entry == "" || !seen[entry] || !isWebArtifactHTML(entry) {
		return nil, "", http.StatusBadRequest, errors.New("the entry must be one of the uploaded HTML files")
	}
	title := strings.Join(strings.Fields(manifest.Title), " ")
	if runes := []rune(title); len(runes) > maxWebArtifactTitleRunes {
		title = string(runes[:maxWebArtifactTitleRunes])
	}
	if title == "" {
		title = strings.TrimSuffix(path.Base(entry), path.Ext(entry))
		if title == "index" {
			title = "Artifact"
		}
	}
	manifest.Title = title
	if manifest.Source != "work" {
		manifest.Source = "chat"
	}
	return paths, entry, 0, nil
}

func truncateForError(value string) string {
	if len(value) > 80 {
		return value[:80] + "…"
	}
	return value
}

func writeWebArtifactPart(d Deps, userID string, part *multipart.Part, filePath, folder string, remaining int64) (store.NewWebArtifactFile, int, error) {
	mimeType, _ := webArtifactType(filePath)
	dest, err := uploadDestPath(d, userID, "wa", storageSafeName(filePath))
	if err != nil {
		return store.NewWebArtifactFile{}, http.StatusInternalServerError, err
	}
	limit := maxWebArtifactFileBytes
	if remaining < limit {
		limit = remaining
	}
	n, err := writeUploadCopy(dest, part, limit)
	if err != nil {
		return store.NewWebArtifactFile{}, http.StatusBadRequest, errInvalidInput
	}
	if n > limit {
		_ = os.Remove(dest)
		return store.NewWebArtifactFile{}, http.StatusRequestEntityTooLarge, errors.New("the artifact is too large: " + filePath)
	}
	return store.NewWebArtifactFile{
		Path: filePath, RelPath: webArtifactFolder + "/" + folder + "/" + filePath,
		MimeType: mimeType, SizeBytes: n, StoragePath: dest,
	}, 0, nil
}

// ---- Public serving ---------------------------------------------------------------

// Requests a page makes for its own files come from its sandboxed, opaque
// origin and are cross-site. A same-origin script, worker or stylesheet load
// would mean an Aivory page is trying to run published content as its own.
var webArtifactBlockedSameOriginDest = map[string]bool{
	"script": true, "worker": true, "sharedworker": true, "serviceworker": true,
	"audioworklet": true, "paintworklet": true, "style": true, "xslt": true,
}

func setWebArtifactHeaders(w http.ResponseWriter, r *http.Request) {
	csp := "sandbox allow-scripts allow-popups allow-popups-to-escape-sandbox allow-forms allow-modals allow-downloads"
	if secureCookie(r) {
		csp += "; upgrade-insecure-requests"
	}
	h := w.Header()
	h.Set("Content-Security-Policy", csp)
	h.Set("Referrer-Policy", "no-referrer")
	h.Set("X-Content-Type-Options", "nosniff")
	h.Set("Cross-Origin-Resource-Policy", "cross-origin")
}

func publicWebArtifactRootHandler(d Deps, w http.ResponseWriter, r *http.Request) {
	serveWebArtifact(d, w, r, "")
}

func publicWebArtifactFileHandler(d Deps, w http.ResponseWriter, r *http.Request) {
	serveWebArtifact(d, w, r, pathParam(r, "path"))
}

func serveWebArtifact(d Deps, w http.ResponseWriter, r *http.Request, requested string) {
	setWebArtifactHeaders(w, r)
	if r.Header.Get("Sec-Fetch-Site") == "same-origin" && webArtifactBlockedSameOriginDest[strings.ToLower(r.Header.Get("Sec-Fetch-Dest"))] {
		w.Header().Set("Cache-Control", "no-store")
		writeError(w, http.StatusForbidden, errors.New("artifacts cannot be loaded by this site"))
		return
	}
	token := pathParam(r, "token")
	artifact, err := store.GetWebArtifact(r.Context(), d.DB, token)
	if err != nil {
		w.Header().Set("Cache-Control", "no-store")
		writeError(w, http.StatusNotFound, errNotFound)
		return
	}
	base := webArtifactPublicURL(artifact.ID)
	trailingSlash := strings.HasSuffix(r.URL.Path, "/")
	if requested == "" {
		// Relative URLs resolve against the folder, so the root needs its slash,
		// and an entry inside a sub-folder is served from its own address.
		if !trailingSlash || strings.Contains(artifact.Entry, "/") {
			target := base
			if strings.Contains(artifact.Entry, "/") {
				target += escapeWebArtifactPath(artifact.Entry)
			}
			redirectWebArtifact(w, r, target)
			return
		}
		requested = artifact.Entry
	}
	cleaned, ok := cleanWebArtifactPath(requested)
	if !ok {
		w.Header().Set("Cache-Control", "no-store")
		writeError(w, http.StatusNotFound, errNotFound)
		return
	}
	file, err := store.GetWebArtifactFile(r.Context(), d.DB, artifact.ID, cleaned)
	if errors.Is(err, store.ErrNotFound) {
		// "docs/" serves docs/index.html (and "docs" first gains its slash).
		if index, indexErr := store.GetWebArtifactFile(r.Context(), d.DB, artifact.ID, cleaned+"/index.html"); indexErr == nil {
			if !trailingSlash {
				redirectWebArtifact(w, r, base+escapeWebArtifactPath(cleaned)+"/")
				return
			}
			file, err = index, nil
		}
	}
	if err != nil {
		w.Header().Set("Cache-Control", "no-store")
		if errors.Is(err, store.ErrNotFound) {
			writeError(w, http.StatusNotFound, errNotFound)
		} else {
			writeError(w, http.StatusInternalServerError, err)
		}
		return
	}
	content, err := os.Open(file.StoragePath)
	if err != nil {
		w.Header().Set("Cache-Control", "no-store")
		writeError(w, http.StatusNotFound, errNotFound)
		return
	}
	defer content.Close()
	contentType, ok := webArtifactType(file.Path)
	if !ok {
		contentType = "application/octet-stream"
	}
	// Stored bytes never change, so the file id is a strong validator; no-cache
	// still revalidates every load, so a revoked link stops working at once.
	w.Header().Set("Content-Type", contentType)
	w.Header().Set("Cache-Control", "no-cache")
	w.Header().Set("ETag", `"`+file.FileID+`"`)
	http.ServeContent(w, r, "", time.Time{}, content)
}

func escapeWebArtifactPath(value string) string {
	segments := strings.Split(value, "/")
	for i, segment := range segments {
		segments[i] = url.PathEscape(segment)
	}
	return strings.Join(segments, "/")
}

func redirectWebArtifact(w http.ResponseWriter, r *http.Request, target string) {
	if r.URL.RawQuery != "" {
		target += "?" + r.URL.RawQuery
	}
	w.Header().Set("Cache-Control", "no-store")
	http.Redirect(w, r, target, http.StatusFound)
}

// ---- Link management ---------------------------------------------------------------

func webArtifactPage(r *http.Request, defaultLimit, maxLimit int) (int, int) {
	limit, _ := strconv.Atoi(r.URL.Query().Get("limit"))
	offset, _ := strconv.Atoi(r.URL.Query().Get("offset"))
	if limit <= 0 {
		limit = defaultLimit
	}
	if limit > maxLimit {
		limit = maxLimit
	}
	if offset < 0 {
		offset = 0
	}
	return limit, offset
}

type publishedArtifactResponse struct {
	store.PublishedArtifact
	URL string `json:"url"`
}

func publishedArtifactResponses(items []store.PublishedArtifact, admin bool) []publishedArtifactResponse {
	out := make([]publishedArtifactResponse, 0, len(items))
	for _, item := range items {
		if !admin {
			item.UserID, item.UserEmail, item.UserName = "", "", ""
		}
		link := webArtifactPublicURL(item.ID)
		if item.Kind == store.WebArtifactKindLegacy {
			link = "/api/public/html-previews/" + url.PathEscape(item.ID)
		}
		out = append(out, publishedArtifactResponse{PublishedArtifact: item, URL: link})
	}
	return out
}

// listMyWebArtifactsHandler lists the member's Artifacts with the legacy
// preview links they replaced, newest first.
func listMyWebArtifactsHandler(d Deps, w http.ResponseWriter, r *http.Request) {
	limit, offset := webArtifactPage(r, 20, 100)
	items, err := store.ListPublishedArtifacts(r.Context(), d.DB, authUser(r).ID, "", limit+1, offset)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err)
		return
	}
	hasMore := len(items) > limit
	if hasMore {
		items = items[:limit]
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"items": publishedArtifactResponses(items, false), "limit": limit, "offset": offset, "has_more": hasMore,
	})
}

// deleteMyWebArtifactHandler revokes a link. Its files stay in the file space
// unless ?delete_files=1 asks to remove them too.
func deleteMyWebArtifactHandler(d Deps, w http.ResponseWriter, r *http.Request) {
	deleted, err := deletePublishedArtifact(d, r, pathParam(r, "id"), authUser(r).ID, r.URL.Query().Get("delete_files") == "1")
	if errors.Is(err, store.ErrNotFound) {
		writeError(w, http.StatusNotFound, errNotFound)
		return
	}
	if err != nil {
		writeError(w, http.StatusInternalServerError, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "deleted_files": deleted})
}

// deletePublishedArtifact revokes a link (userID "" = administrator) and, with
// deleteFiles, removes the files it published from the owner's file space.
// Files the owner has since deleted or moved into a conversation are skipped.
func deletePublishedArtifact(d Deps, r *http.Request, id, userID string, deleteFiles bool) (int, error) {
	id = strings.TrimSpace(id)
	if id == "" {
		return 0, store.ErrNotFound
	}
	var owner string
	var files []store.WebArtifactStoredFile
	if deleteFiles && strings.HasPrefix(id, store.WebArtifactIDPrefix) {
		var err error
		if owner, files, err = store.WebArtifactStoredFiles(r.Context(), d.DB, id, userID); err != nil {
			return 0, err
		}
	}
	if err := store.DeletePublishedArtifact(r.Context(), d.DB, id, userID); err != nil {
		return 0, err
	}
	deleted := 0
	paths := make([]string, 0, len(files))
	for _, file := range files {
		if err := store.DeleteStandaloneFileForUser(r.Context(), d.DB, file.ID, owner); err != nil {
			if errors.Is(err, store.ErrNotFound) {
				continue
			}
			cleanupStoragePaths(r.Context(), d, paths, "delete artifact "+id)
			return deleted, err
		}
		paths = append(paths, file.StoragePath)
		deleted++
	}
	cleanupStoragePaths(r.Context(), d, paths, "delete artifact "+id)
	return deleted, nil
}

func listWebArtifactsAdmin(d Deps, w http.ResponseWriter, r *http.Request) {
	limit, offset := webArtifactPage(r, adminHTMLPreviewSharePageSize, 200)
	search := r.URL.Query().Get("q")
	total, err := store.CountPublishedArtifacts(r.Context(), d.DB, "", search)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err)
		return
	}
	items, err := store.ListPublishedArtifacts(r.Context(), d.DB, "", search, limit, offset)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"items": publishedArtifactResponses(items, true), "total": total, "limit": limit, "offset": offset,
	})
}

func deleteWebArtifactAdmin(d Deps, w http.ResponseWriter, r *http.Request) {
	id := strings.TrimSpace(pathParam(r, "id"))
	if id == "" {
		writeError(w, http.StatusBadRequest, errInvalidInput)
		return
	}
	deleted, err := deletePublishedArtifact(d, r, id, "", r.URL.Query().Get("delete_files") == "1")
	if errors.Is(err, store.ErrNotFound) {
		writeError(w, http.StatusNotFound, errNotFound)
		return
	} else if err != nil {
		writeError(w, http.StatusInternalServerError, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "deleted_files": deleted})
}
