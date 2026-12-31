package api

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math"
	"mime"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"aivory/server/internal/envcfg"
	"aivory/server/internal/fileguard"
	"aivory/server/internal/store"
)

// errFileTooLarge is returned when an upload exceeds MaxUploadBytes (§C3).
var errFileTooLarge = errors.New("file exceeds the maximum upload size")

var (
	uploadRateLimitMax    = envcfg.Int("AIVORY_API_UPLOAD_RATE_LIMIT_MAX", 20)
	uploadRateLimitWindow = envcfg.Dur("AIVORY_API_UPLOAD_RATE_LIMIT_WINDOW", time.Minute)
)

const multipartOverhead = 1 << 20
const maxUploadSettingMB = (math.MaxInt64 - multipartOverhead) >> 20

// A nonzero chat file setting replaces the built-in default. Preserve explicit
// deployment limits and the existing image limits for inline vision inputs.
func uploadLimitBytes(d Deps, kind string) int64 {
	hard := d.Config.MaxUploadBytes
	key := "max_file_upload_mb"
	def := hard
	if kind == "image" {
		key = "max_image_upload_mb"
		if def = 5 << 20; def > hard {
			def = hard
		}
	}
	mb := settingPositiveInt(d, key)
	if mb <= 0 || int64(mb) > maxUploadSettingMB {
		return def
	}
	lim := int64(mb) << 20
	if kind != "image" && d.Config.UploadLimitDefaulted {
		return lim
	}
	return min(lim, hard)
}

// settingPositiveInt reads an admin setting the number input persists as a JSON
// number (or, defensively, a numeric string) and returns it, or 0 when the key
// is absent, blank, or invalid.
func settingPositiveInt(d Deps, key string) int {
	raw, err := store.GetSetting(d.DB, key)
	if err != nil {
		return 0
	}
	var n int
	if json.Unmarshal(raw, &n) == nil && n != 0 {
		return n
	}
	var s string
	if json.Unmarshal(raw, &s) == nil {
		n, _ = strconv.Atoi(strings.TrimSpace(s))
		return n
	}
	return 0
}

// uploadTooLargeError phrases a per-kind cap breach with the actual limit so the
// client can show "images must be under N MB" even when it skipped its own
// pre-check.
func uploadTooLargeError(kind string, limit int64) error {
	mb := limit / (1 << 20)
	if kind == "image" {
		return fmt.Errorf("image exceeds the maximum size of %d MB", mb)
	}
	return fmt.Errorf("file exceeds the maximum size of %d MB", mb)
}

// isForeignKeyErr matches the SQLite and PostgreSQL FK-violation messages —
// used to translate a conversation deleted mid-upload into a clean 404.
func isForeignKeyErr(err error) bool {
	if err == nil {
		return false
	}
	low := strings.ToLower(err.Error())
	return strings.Contains(low, "foreign key constraint") || strings.Contains(low, "23503")
}

// uploadDestPath returns the per-user destination for a fresh upload. We
// keep one subdirectory per user under UPLOAD_DIR (`uploads/<userID>/…`)
// so the joined path component never has the cross-user collision shape
// the audit flagged ("alice_bob_xyz_file.pdf" vs "alice/bob_xyz_file.pdf"):
// a path traversal segment from user A's content can never resolve into
// user B's namespace because the OS-level boundary IS the subdirectory.
//
// The kind prefix ("d" for documents, "f" for files) keeps the two flows'
// IDs from colliding under the same user dir.
func uploadDestPath(d Deps, userID, kindPrefix, safeName string) (string, error) {
	dir := filepath.Join(d.Config.UploadDir, userID)
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return "", err
	}
	return filepath.Join(dir, store.GenID(kindPrefix)+"_"+safeName), nil
}

// writeUploadCopy makes the filesystem write atomic from the application's
// point of view: callers either receive a complete, closed file or no file at
// all. In particular, a disconnected client or a late disk error must not
// leave bytes behind that have no database row and cannot be managed later.
func writeUploadCopy(path string, source io.Reader, limit int64) (int64, error) {
	out, err := os.OpenFile(path, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o600)
	if err != nil {
		return 0, err
	}
	n, copyErr := io.Copy(out, io.LimitReader(source, limit+1))
	closeErr := out.Close()
	if copyErr != nil {
		_ = os.Remove(path)
		return n, copyErr
	}
	if closeErr != nil {
		_ = os.Remove(path)
		return n, closeErr
	}
	if n > limit {
		_ = os.Remove(path)
		return n, errFileTooLarge
	}
	return n, nil
}

// receiveDocument handles multipart or JSON-encoded document uploads. When
// the request is JSON, the "filename" and "content" fields are required —
// the server writes content to a real file on disk. Multipart support is
// also wired so a real frontend can upload binaries.
//
// Every code path runs the filename through `uploadPolicy.validateUpload`
// BEFORE allocating a destination, so rejected uploads never write bytes to
// the filesystem (§4.6 upload safety baseline).
//
// Returns the persisted store.Document, ready for RAG ingestion.
func receiveDocument(d Deps, r *http.Request, kbID, convID string) (*store.Document, error) {
	unlock, lockErr := fileguard.LockStorage(r.Context(), false, d.Config.UploadDir)
	if lockErr != nil {
		return nil, lockErr
	}
	defer unlock()
	u := authUser(r)
	// Fail on current group capabilities before resolving billing or checking
	// quota. A user who cannot upload should never receive a misleading quota
	// error, and these checks happen before any request bytes are consumed.
	if err := currentFileUploadPermission(d, r); err != nil {
		return nil, err
	}
	if kbID != "" {
		if err := currentKnowledgeBasePermission(d, r); err != nil {
			return nil, err
		}
	}
	billingUserID, err := store.StorageBillingUserForContainer(r.Context(), d.DB, kbID, convID, u.ID)
	if err != nil {
		return nil, err
	}
	// mime.ParseMediaType handles uppercase, parameters, and whitespace per
	// RFC 7231. We previously hand-rolled a `ct[:16] == "application/json"`
	// check that rejected `APPLICATION/JSON` outright; that was a correctness
	// bug, not a security gap, but it cost us legitimate uppercase clients.
	mediaType, _, _ := mime.ParseMediaType(r.Header.Get("content-type"))
	policy := loadUploadPolicy(d)

	// JSON path — simpler for the frontend that mocks document text.
	if mediaType == "application/json" {
		var body struct {
			Filename string `json:"filename"`
			Content  string `json:"content"`
			MimeType string `json:"mime_type"`
		}
		if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
			return nil, err
		}
		if body.Filename == "" {
			return nil, errors.New("filename required")
		}
		// §C3 size cap on the JSON content path.
		if int64(len(body.Content)) > d.Config.MaxUploadBytes {
			return nil, errFileTooLarge
		}
		safe, _, verr := policy.validateUpload(body.Filename)
		if verr != nil {
			return nil, verr
		}
		// § user files page: documents always count against the storage quota.
		if err := checkStorageQuota(r, d, billingUserID, int64(len(body.Content))); err != nil {
			return nil, err
		}
		if err := currentFileUploadPermission(d, r); err != nil {
			return nil, err
		}
		if kbID != "" {
			if err := currentKnowledgeBasePermission(d, r); err != nil {
				return nil, err
			}
		}
		path, err := uploadDestPath(d, u.ID, "d", safe)
		if err != nil {
			return nil, err
		}
		if _, err := writeUploadCopy(path, strings.NewReader(body.Content), d.Config.MaxUploadBytes); err != nil {
			return nil, err
		}
		doc := store.Document{
			KBID: kbID, ConversationID: convID, Filename: safe,
			MimeType: body.MimeType, SizeBytes: int64(len(body.Content)),
			Status: "pending", StoragePath: path,
		}
		created, err := store.CreateDocumentForUser(r.Context(), d.DB, doc, u.ID)
		if err != nil {
			cleanupFailedStorageWrite(r.Context(), d, path, err)
			return nil, err
		}
		return created, nil
	}

	// Multipart path — for real uploads.
	if err := r.ParseMultipartForm(d.Config.MaxUploadBytes); err != nil {
		return nil, err
	}
	file, header, err := r.FormFile("file")
	if err != nil {
		return nil, err
	}
	defer file.Close()
	safe, _, verr := policy.validateUpload(header.Filename)
	if verr != nil {
		return nil, verr
	}
	// § user files page: documents always count against the storage quota.
	if err := checkStorageQuota(r, d, billingUserID, header.Size); err != nil {
		return nil, err
	}
	path, err := uploadDestPath(d, u.ID, "d", safe)
	if err != nil {
		return nil, err
	}
	// ParseMultipartForm's argument is only the in-memory threshold. Keep the
	// application-owned copy bounded and remove it on every incomplete write.
	n, err := writeUploadCopy(path, file, d.Config.MaxUploadBytes)
	if err != nil {
		return nil, err
	}
	if err := currentFileUploadPermission(d, r); err != nil {
		_ = os.Remove(path)
		return nil, err
	}
	if kbID != "" {
		if err := currentKnowledgeBasePermission(d, r); err != nil {
			_ = os.Remove(path)
			return nil, err
		}
	}
	doc := store.Document{
		KBID: kbID, ConversationID: convID, Filename: safe,
		MimeType: header.Header.Get("Content-Type"), SizeBytes: n,
		Status: "pending", StoragePath: path,
	}
	created, err := store.CreateDocumentForUser(r.Context(), d.DB, doc, u.ID)
	if err != nil {
		cleanupFailedStorageWrite(r.Context(), d, path, err)
		return nil, err
	}
	return created, nil
}

// uploadFileHandler stores a file in /uploads and returns the metadata. Used
// by composers that want to attach a file to a single user message (without
// turning it into a knowledge-base document).
//
// Bound the multipart envelope before parsing and check the name through
// uploadPolicy before allocating the application-owned file on disk.
func uploadFileHandler(d Deps, w http.ResponseWriter, r *http.Request) {
	unlock, lockErr := fileguard.LockStorage(r.Context(), false, d.Config.UploadDir)
	if lockErr != nil {
		writeError(w, http.StatusInternalServerError, lockErr)
		return
	}
	defer unlock()
	u := authUser(r)
	if !rateLimitUser(d, u.ID, "upload", uploadRateLimitMax, uploadRateLimitWindow) { // §C4
		writeError(w, 429, errUploadRateLimited)
		return
	}
	var conv string
	if v := r.URL.Query().Get("conversation_id"); v != "" {
		conv = v
	}
	uploadID := r.URL.Query().Get("upload_id")
	if uploadID != "" && (conv == "" || !validUploadID(uploadID)) {
		writeError(w, 400, errInvalidInput)
		return
	}
	// Validate the scope BEFORE writing anything. A dangling conversation id
	// used to surface as an opaque 500 (FK violation in store.CreateFile) —
	// and the route never checked ownership, so any authenticated user could
	// attach files (and rag=1 documents) into another user's conversation
	// retrieval scope. GetConversation is workspace-member-aware, so shared-
	// space uploads keep working.
	var scopeConv *store.Conversation
	if conv != "" {
		c, err := store.GetConversation(r.Context(), d.DB, conv, u.ID)
		if errors.Is(err, store.ErrNotFound) {
			writeError(w, 404, errors.New("conversation not found"))
			return
		}
		if err != nil {
			writeError(w, 500, err)
			return
		}
		scopeConv = c
		// §workspace RBAC phase 4: workspace uploads re-check the capability
		// policy at execution time (fail closed).
		if scopeConv.WorkspaceID != "" {
			policy, policyErr := store.GetWorkspacePolicy(r.Context(), d.DB, scopeConv.WorkspaceID)
			if policyErr != nil {
				writeError(w, 500, policyErr)
				return
			}
			if !policy.AllowFileUpload {
				writeError(w, http.StatusForbidden, errWorkspaceFileUploadDisabled)
				return
			}
		}
	}
	// An upload belongs to the branch the conversation shows (its active leaf).
	// Editing a past question opens a new branch beside it instead, so a picture
	// added while editing names the question being edited: the draft is then
	// visible from that question's branch, where the edit sends from, and the
	// send that carries it anchors it to the new question.
	branchMessageID := ""
	if raw := strings.TrimSpace(r.URL.Query().Get("branch_message_id")); raw != "" {
		if scopeConv == nil {
			writeError(w, http.StatusBadRequest, errInvalidInput)
			return
		}
		message, err := store.GetMessage(r.Context(), d.DB, raw)
		if errors.Is(err, store.ErrNotFound) || (err == nil && message.ConversationID != conv) {
			writeError(w, http.StatusNotFound, errors.New("message not found"))
			return
		}
		if err != nil {
			writeError(w, http.StatusInternalServerError, err)
			return
		}
		branchMessageID = message.ID
	}
	// §C3 hard cap: reject the whole request body past the limit (+overhead) so a
	// huge upload can't exhaust memory/disk before the per-file copy check.
	// The file kind isn't known until we read the headers. Use the larger
	// effective limit for the envelope, then enforce the specific kind below.
	fileLimit := uploadLimitBytes(d, "text")
	imageLimit := uploadLimitBytes(d, "image")
	envelope := max(fileLimit, imageLimit)
	r.Body = http.MaxBytesReader(w, r.Body, min(envelope, math.MaxInt64-multipartOverhead)+multipartOverhead)
	if err := r.ParseMultipartForm(min(envelope, 8<<20)); err != nil {
		writeError(w, 413, errFileTooLarge)
		return
	}
	defer r.MultipartForm.RemoveAll()
	if r.FormValue("folder_name") != "" || r.FormValue("rel_path") != "" {
		writeError(w, http.StatusBadRequest, errors.New("folders must be uploaded to the conversation sandbox"))
		return
	}
	file, header, err := r.FormFile("file")
	if err != nil {
		writeError(w, 400, err)
		return
	}
	defer file.Close()
	policy := uploadPolicyForScope(d, scopeConv != nil)
	safe, _, verr := policy.validateUpload(header.Filename)
	if verr != nil {
		writeError(w, 400, verr)
		return
	}
	// Inspect a bounded prefix before creating the application-owned destination.
	// Filename and multipart MIME are both client-controlled; a PNG renamed to
	// notes.txt must still be treated as an image for model-capability gating.
	sample := make([]byte, 4096)
	nSample, readErr := file.Read(sample)
	if readErr != nil && !errors.Is(readErr, io.EOF) {
		writeError(w, http.StatusBadRequest, errors.New("could not inspect upload"))
		return
	}
	if _, seekErr := file.Seek(0, io.SeekStart); seekErr != nil {
		writeError(w, http.StatusBadRequest, errors.New("could not inspect upload"))
		return
	}
	sample = sample[:nSample]
	// §4.6 per-kind size cap (admin-tunable). Images inline to vision models as
	// base64, so they carry a tighter cap than documents; enforce it HERE so an
	// oversize file is rejected at upload instead of being silently dropped at
	// chat time. header.Size is the declared part size — a cheap reject before we
	// write our own copy; the post-copy check on n stays authoritative.
	mimeType := header.Header.Get("Content-Type")
	imageMIME := detectUploadedImageMIME(safe, mimeType, sample)
	kind := kindOf(mimeType, safe)
	if imageMIME != "" {
		kind = "image"
		mimeType = imageMIME
	}
	// Images are conversation-scoped files. They may be useful to Python/sandbox
	// tools even when the selected chat model cannot consume native image input,
	// so capability is enforced at provider serialization time rather than at
	// upload time. model_id / fast are intentionally not used here: rejecting the
	// upload would prevent the file from being persisted and staged for tooling.
	if kind == "image" {
		if scopeConv == nil {
			writeError(w, imageCapabilityErrorStatus(errImageConversationScope), errImageConversationScope)
			return
		}
	}
	limit := fileLimit
	if kind == "image" {
		limit = imageLimit
	}
	var recording *store.RecordingSpec
	var minutes int
	if audio, ok := recordingTypes[recordingExtension(safe)]; ok {
		spec, m, capBytes, enabled := recordingConfig(d, fileLimit)
		if !enabled || scopeConv == nil {
			writeError(w, 400, errors.New("recording_unavailable"))
			return
		}
		if imageMIME != "" {
			writeError(w, 400, errRecordingInvalid)
			return
		}
		permissions, err := requestPermissions(d, r)
		if err != nil || !permissions.AllowVoiceTranscription {
			writeError(w, 403, errors.New("recording_permission"))
			return
		}
		recording, minutes, limit, kind, mimeType = &spec, m, capBytes, "audio", audio
	}
	if header.Size > limit {
		writeError(w, 413, uploadTooLargeError(kind, limit))
		return
	}
	draft := conv != "" && (r.URL.Query().Get("draft") == "1" || r.URL.Query().Get("draft") == "true")
	// Workspace committed content is billed to the canonical owner. Composer
	// drafts remain billed to the uploader, but preflight the owner's prospective
	// charge too so an obviously-full workspace fails before bytes hit disk; the
	// message commit repeats that owner check atomically.
	storageBillingUsers := []string{u.ID}
	if scopeConv != nil && scopeConv.WorkspaceID != "" {
		ownerID, err := store.StorageBillingUserForContainer(r.Context(), d.DB, "", conv, u.ID)
		if err != nil {
			writeError(w, http.StatusNotFound, errors.New("conversation not found"))
			return
		}
		if draft {
			if ownerID != u.ID {
				storageBillingUsers = append(storageBillingUsers, ownerID)
			}
		} else {
			storageBillingUsers = []string{ownerID}
		}
	}
	checkUploadQuota := func(size int64) error {
		for _, billingUserID := range storageBillingUsers {
			if err := checkStorageQuota(r, d, billingUserID, size); err != nil {
				return err
			}
		}
		return nil
	}
	// § user files page: group storage quota — non-image uploads only.
	if kind != "image" {
		if err := checkUploadQuota(header.Size); err != nil {
			writeError(w, http.StatusInsufficientStorage, err)
			return
		}
	}
	path, err := uploadDestPath(d, u.ID, "f", safe)
	if err != nil {
		writeError(w, 500, err)
		return
	}
	n, err := writeUploadCopy(path, file, limit)
	if err != nil {
		if errors.Is(err, errFileTooLarge) {
			writeError(w, 413, uploadTooLargeError(kind, limit))
			return
		}
		writeError(w, 500, err)
		return
	}
	if kind != "image" {
		if err := checkUploadQuota(n); err != nil {
			_ = os.Remove(path)
			writeError(w, http.StatusInsufficientStorage, err)
			return
		}
	}
	if recording != nil {
		if !prepareRecording(d, w, r, path, minutes, recording) {
			return
		}
		priceRecording(d, u, recording)
	}
	if r.Context().Err() != nil {
		_ = os.Remove(path)
		return
	}
	// The route checked this before reading the request body. Re-check after the
	// potentially long copy so a group revocation cannot leave a file behind just
	// because the upload started while the capability was still enabled.
	if err := currentFileUploadPermission(d, r); err != nil {
		_ = os.Remove(path)
		writeError(w, http.StatusForbidden, err)
		return
	}
	f, err := store.CreateChatFile(r.Context(), d.DB, store.File{
		UserID: u.ID, ConversationID: conv, Filename: safe,
		MimeType: mimeType, SizeBytes: n,
		Kind: kind, StoragePath: path,
		Draft: draft,
		BranchMessageID: func() string {
			if scopeConv == nil {
				return ""
			}
			if branchMessageID != "" {
				return branchMessageID
			}
			return scopeConv.ActiveLeafID
		}(),
	}, uploadID, recording)
	if err != nil {
		// Only a confirmed failed write permits removal of these bytes.
		cleanupFailedStorageWrite(r.Context(), d, path, err)
		if errors.Is(err, store.ErrInsufficientCredits) {
			writeRecordingInsufficientCredits(w)
			return
		}
		if errors.Is(err, store.ErrUploadCancelled) {
			writeError(w, 409, err)
			return
		}
		// TOCTOU with the scope check above: an explicit conversation deletion
		// can race a body that is still streaming. Surface that as the same 404
		// rather than an opaque FK 500.
		if isForeignKeyErr(err) {
			writeError(w, 404, errors.New("conversation not found"))
			return
		}
		if errors.Is(err, store.ErrStorageQuotaExceeded) {
			writeError(w, http.StatusInsufficientStorage, err)
			return
		}
		writeError(w, 500, err)
		return
	}

	// §4.14 auto_add_uploads: when the file lands in a project conversation and
	// the project opted in, also register it as a project-KB document + ingest.
	// Best-effort — never fails the upload. Reuses the conversation fetched by
	// the scope check above.
	//
	if scopeConv != nil && recording == nil && isDocKind(f.Kind) {
		if c := scopeConv; c.ProjectID != "" {
			permissions, permissionErr := requestPermissions(d, r)
			if p, err := store.GetProject(r.Context(), d.DB, c.ProjectID, u.ID); permissionErr == nil && permissions.AllowKnowledgeBases && err == nil && p.AutoAddUploads && p.KBID != "" && knowledgeBaseAccessPolicy(d, r, p.KBID, true) == nil {
				if doc, derr := store.CreateDocumentForUser(r.Context(), d.DB, store.Document{SourceFileID: f.ID,
					KBID: p.KBID, Filename: f.Filename, MimeType: f.MimeType,
					SizeBytes: f.SizeBytes, Status: "pending", StoragePath: f.StoragePath,
				}, u.ID); derr == nil && doc != nil {
					d.RAG.Ingest(doc.ID)
				}
			}
		}
	}

	// §4.11.2 session-scoped temp documents (the third scope in "user uploads ∪
	// project KB ∪ session"). When the client passes `rag=1` on a conversation-
	// scoped upload, we also register a conversation-scoped Document and ingest
	// it. The chunks live ONLY for this conversation (cascade-deleted on conv
	// delete via FK), so they don't pollute the project KB.
	wantRAG := r.URL.Query().Get("rag")
	if conv != "" && recording == nil && isDocKind(f.Kind) && (wantRAG == "1" || wantRAG == "true") {
		if doc, derr := store.CreateDocumentForUser(r.Context(), d.DB, store.Document{SourceFileID: f.ID,
			ConversationID: conv, Filename: f.Filename, MimeType: f.MimeType,
			SizeBytes: f.SizeBytes, Status: "pending", StoragePath: f.StoragePath,
		}, u.ID); derr == nil && doc != nil {
			// Surface the doc id so the client can poll its ingest status and
			// block the first send until it's 'ready' (§ chat uploads).
			f.DocumentID = doc.ID
			d.RAG.Ingest(doc.ID)
		}
	}
	// Surface a persistent download URL so the frontend can render thumbnails
	// after the local blob URL is revoked (§ user-bubble image preview).
	f.URL = "/api/files/" + f.ID
	writeJSON(w, 201, f)
}

// isDocKind reports whether a file kind should be RAG-ingested as a document.
// Spreadsheets ("sheet") are deliberately excluded: CSV/XLS(X) are data files
// analysed in the code sandbox (python_execute), never parsed or embedded.
// "code" IS ingested so the model can read & explain uploaded source files.
func isDocKind(kind string) bool {
	switch kind {
	case "pdf", "text", "doc", "code", "audio":
		return true
	}
	return false
}

// codeExts is the set of source-code / plain-text extensions we treat as "code"
// — readable text the model can explain. Kept broad so an uploaded .v (Verilog)
// or any common source file is recognized instead of falling through to "other"
// (which is neither ingested nor staged, so the model never sees it).
var codeExts = map[string]bool{
	".v": true, ".sv": true, ".svh": true, ".vh": true, ".vhd": true, ".vhdl": true,
	".c": true, ".h": true, ".cpp": true, ".cxx": true, ".cc": true, ".hpp": true, ".hh": true,
	".cs": true, ".java": true, ".kt": true, ".kts": true, ".swift": true, ".go": true, ".rs": true,
	".rb": true, ".php": true, ".py": true, ".pyw": true, ".js": true, ".jsx": true, ".ts": true,
	".tsx": true, ".mjs": true, ".cjs": true, ".vue": true, ".svelte": true,
	".sh": true, ".bash": true, ".zsh": true, ".ps1": true, ".bat": true, ".sql": true,
	".scala": true, ".r": true, ".jl": true, ".lua": true, ".pl": true, ".pm": true, ".dart": true,
	".ex": true, ".exs": true, ".erl": true, ".hrl": true, ".clj": true, ".hs": true,
	".ml": true, ".mli": true, ".fs": true, ".f90": true, ".asm": true, ".s": true,
	".proto": true, ".graphql": true, ".gql": true, ".tcl": true, ".groovy": true, ".gradle": true,
	".json": true, ".yaml": true, ".yml": true, ".toml": true, ".ini": true, ".cfg": true,
	".conf": true, ".env": true, ".properties": true, ".xml": true, ".html": true, ".htm": true,
	".css": true, ".scss": true, ".sass": true, ".less": true, ".rst": true,
}

// kindOf maps mime + filename to one of the kind buckets the frontend uses.
func kindOf(mime, name string) string {
	// Treat an explicit image MIME conservatively even when the filename carries
	// a document extension. Besides matching the browser-side gate, this keeps a
	// renamed/pasted image out of RAG and sandbox staging. Other MIME values stay
	// secondary because browsers commonly mislabel CSV and Office files.
	if strings.HasPrefix(strings.ToLower(strings.TrimSpace(mime)), "image/") {
		return "image"
	}
	// Prefer the validated filename extension for every supported format. Browser
	// MIME guesses are inconsistent (notably text/csv), and classifying MIME first
	// used to turn CSV into generic text before the sheet branch was reached.
	ext := strings.ToLower(filepath.Ext(name))
	switch ext {
	case ".pdf":
		return "pdf"
	case ".png", ".jpg", ".jpeg", ".jpe", ".jfif", ".gif", ".webp", ".bmp",
		".tif", ".tiff", ".heic", ".heif", ".avif", ".ico":
		return "image"
	case ".csv", ".tsv", ".xlsx", ".xls", ".xlsm":
		return "sheet"
	case ".docx", ".doc", ".pptx", ".ppt":
		return "doc"
	case ".txt", ".md", ".markdown", ".log":
		return "text"
	default:
		if codeExts[ext] {
			return "code"
		}
	}
	// Unknown/missing extensions may still carry a useful MIME supplied by the
	// browser. This is a fallback only; uploadPolicy has already validated names.
	switch {
	case mime == "application/pdf":
		return "pdf"
	case strings.HasPrefix(mime, "text"):
		return "text"
	}
	// Unknown extension → treat as plain text so it's still ingested and the
	// model can read it. Genuinely-binary uploads are caught at parse time
	// (isProbablyText) and degrade to a placeholder rather than garbage.
	return "text"
}

// detectUploadedImageMIME combines declared metadata, extension and a bounded
// byte signature. It is deliberately conservative: a conflicting image signal
// classifies the upload as an image, which keeps it out of RAG and the sandbox.
func detectUploadedImageMIME(name, declared string, sample []byte) string {
	declared = strings.ToLower(strings.TrimSpace(strings.SplitN(declared, ";", 2)[0]))
	if strings.HasPrefix(declared, "image/") {
		return declared
	}
	if detected := detectImageMIMEFromBytes(sample); detected != "" {
		return detected
	}

	switch strings.ToLower(filepath.Ext(name)) {
	case ".png", ".apng":
		return "image/png"
	case ".jpg", ".jpeg", ".jpe", ".jfif":
		return "image/jpeg"
	case ".gif":
		return "image/gif"
	case ".webp":
		return "image/webp"
	case ".bmp":
		return "image/bmp"
	case ".tif", ".tiff":
		return "image/tiff"
	case ".heic":
		return "image/heic"
	case ".heif":
		return "image/heif"
	case ".avif":
		return "image/avif"
	case ".ico", ".cur":
		return "image/x-icon"
	case ".svg":
		return "image/svg+xml"
	case ".jxl":
		return "image/jxl"
	case ".psd":
		return "image/vnd.adobe.photoshop"
	}
	return ""
}

// detectImageMIMEFromBytes uses only a bounded byte sample. Unlike
// detectUploadedImageMIME it never trusts a filename or declared MIME, which is
// required when validating legacy rows before provider inlining.
func detectImageMIMEFromBytes(sample []byte) string {
	if len(sample) > 0 {
		if detected := strings.ToLower(http.DetectContentType(sample)); strings.HasPrefix(detected, "image/") {
			return detected
		}
		if len(sample) >= 12 && bytes.Equal(sample[4:8], []byte("ftyp")) {
			brands := sample[8:]
			if len(brands) > 64 {
				brands = brands[:64]
			}
			for _, brand := range []string{"avif", "avis"} {
				if bytes.Contains(brands, []byte(brand)) {
					return "image/avif"
				}
			}
			for _, brand := range []string{"heic", "heix", "hevc", "hevx", "heim", "heis", "mif1", "msf1"} {
				if bytes.Contains(brands, []byte(brand)) {
					return "image/heif"
				}
			}
		}
		if bytes.HasPrefix(sample, []byte("8BPS")) {
			return "image/vnd.adobe.photoshop"
		}
		if bytes.HasPrefix(sample, []byte{0xff, 0x0a}) || bytes.HasPrefix(sample, []byte("\x00\x00\x00\x0cJXL \r\n\x87\n")) {
			return "image/jxl"
		}
		trimmed := bytes.TrimSpace(bytes.TrimPrefix(sample, []byte{0xef, 0xbb, 0xbf}))
		if bytes.Contains(bytes.ToLower(trimmed), []byte("<svg")) {
			return "image/svg+xml"
		}
	}
	return ""
}

// safeMIMEType derives a server-controlled content type for a filename.
// It never returns a type from client-supplied data — this prevents stored XSS
// via uploaded HTML/SVG/JS served with an attacker-controlled Content-Type.
// Dangerous types (HTML, SVG, XML, JS) are forced to application/octet-stream
// so the browser downloads them rather than rendering/executing them inline.
func safeMIMEType(filename string) string {
	if m, ok := recordingTypes[recordingExtension(filename)]; ok {
		return m
	}
	ct := mime.TypeByExtension(filepath.Ext(filename))
	if ct == "" {
		return "application/octet-stream"
	}
	dangerousTypes := []string{
		"text/html", "image/svg+xml", "text/xml", "application/xml",
		"text/javascript", "application/javascript",
	}
	for _, dt := range dangerousTypes {
		if strings.HasPrefix(ct, dt) {
			return "application/octet-stream"
		}
	}
	return ct
}

// previewableInline reports whether a content type is safe to render inline in
// the browser (image preview, PDF viewer, plain text) so a preview pane / iframe
// shows it instead of triggering a download. safeMIMEType has ALREADY forced the
// dangerous types (HTML/SVG/XML/JS) to application/octet-stream, and we send
// X-Content-Type-Options: nosniff, so inline here stays XSS-safe.
func previewableInline(contentType string) bool {
	return strings.HasPrefix(contentType, "image/") ||
		contentType == "application/pdf" ||
		strings.HasPrefix(contentType, "text/")
}

// contentDispositionHeader builds an RFC 6266 header with BOTH an ASCII fallback
// (`filename=`) and an RFC 5987 UTF-8 form (`filename*=`), so non-ASCII names
// (e.g. Chinese) label/download correctly instead of as mojibake. The old code
// put raw UTF-8 bytes inside `filename="…"`, which browsers garble.
func contentDispositionHeader(disp, filename string) string {
	return fmt.Sprintf("%s; filename=%q; filename*=UTF-8''%s", disp, asciiFilenameFallback(filename), url.PathEscape(filename))
}

// asciiFilenameFallback replaces control/quote/non-ASCII runes with '_' for the
// legacy `filename=` parameter (modern browsers use the UTF-8 `filename*=`).
func asciiFilenameFallback(s string) string {
	var b strings.Builder
	for _, r := range s {
		if r < 0x20 || r > 0x7e || r == '"' || r == '\\' {
			b.WriteByte('_')
		} else {
			b.WriteRune(r)
		}
	}
	if b.Len() == 0 {
		return "file"
	}
	return b.String()
}

// downloadArtifactHandler streams an artifact to the user with ownership
// check + correct content type. Artifacts are written into the artifact
// directory by tools (image_generate, python_execute via sandbox); the route
// is wired so real generated files can be served once the tools are
// integrated. Returns 404 when the row is missing or the file is gone.
func downloadArtifactHandler(d Deps, w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "private, no-store")
	u := authUser(r)
	id := pathParam(r, "id")
	owner := u.ID
	if u.Role == "admin" {
		owner = "" // admins may view any user's artifacts (§ triage)
	}
	a, err := store.GetArtifact(r.Context(), d.DB, id, owner)
	if err != nil || a == nil {
		writeError(w, 404, errNotFound)
		return
	}
	serveStoredArtifact(d, w, a)
}

// serveStoredArtifact streams an artifact row's bytes with the standard safety
// headers. ACCESS CONTROL IS THE CALLER'S JOB — owner/admin auth on the private
// route, share-snapshot membership on the public share route (§ sharing).
func serveStoredArtifact(d Deps, w http.ResponseWriter, a *store.Artifact) {
	cleanName := filepath.Base(a.Filename)
	full, err := fileguard.ResolveExisting(a.StoragePath, d.Config.ArtifactDir)
	if err != nil {
		writeError(w, 404, errNotFound)
		return
	}
	f, err := os.Open(full)
	if err != nil {
		writeError(w, 404, errNotFound)
		return
	}
	defer f.Close()
	info, err := f.Stat()
	if err != nil {
		writeError(w, 500, err)
		return
	}
	// Derive a server-side MIME type — never trust the client-supplied value
	// stored in DB, which enables stored XSS via HTML/SVG uploads (§ FIX-1).
	contentType := safeMIMEType(cleanName)
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("content-type", contentType)
	w.Header().Set("content-length", strconv.FormatInt(info.Size(), 10))
	// Private access can change without changing the URL. Require authorization
	// on every read; immutable browser caches otherwise survive an account switch.
	w.Header().Set("cache-control", "private, no-store")
	// Disposition: inline for browser-previewable, XSS-safe types (images, PDF,
	// plain text); attachment for everything else. RFC 6266 encoding keeps
	// non-ASCII names intact.
	disp := "attachment"
	if previewableInline(contentType) {
		disp = "inline"
	}
	w.Header().Set("content-disposition", contentDispositionHeader(disp, cleanName))
	_, _ = io.Copy(w, f)
}

// downloadFileHandler streams an uploaded file (multipart attachment) to its
// owner. Symmetric with downloadArtifactHandler but reads from `files` rather
// than `artifacts`. The user-bubble image preview + lightbox call this URL —
// the previous behaviour leaned on the local blob URL, which was revoked once
// the composer cleared its draft, leaving the gallery broken.
func downloadFileHandler(d Deps, w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "private, no-store")
	u := authUser(r)
	id := pathParam(r, "id")
	// Admins may view any user's files (§ admin conversation triage); regular
	// users stay scoped to their own.
	owner := u.ID
	if u.Role == "admin" {
		owner = ""
	}
	f, err := store.GetFile(r.Context(), d.DB, id, owner)
	if err != nil || f == nil {
		writeError(w, 404, errNotFound)
		return
	}
	serveStoredFile(d, w, f)
}

// documentContentHandler streams the original file behind an authorized RAG
// document. Knowledge-base citations use this route so their document IDs never
// become an authorization shortcut: personal/workspace scope and draft
// visibility are all enforced by GetDocumentForUser before bytes are served.
func documentContentHandler(d Deps, w http.ResponseWriter, r *http.Request) {
	u := authUser(r)
	doc, err := store.GetDocumentForUser(r.Context(), d.DB, pathParam(r, "id"), u.ID)
	if err != nil || doc == nil {
		writeError(w, http.StatusNotFound, errNotFound)
		return
	}
	if doc.KBID != "" && !requireKnowledgeBaseAccess(d, w, r, doc.KBID, false) {
		return
	}
	if store.IsRecordingDocument(doc.ID) {
		text, err := store.RecordingText(r.Context(), d.DB, doc.ID)
		if err != nil {
			writeError(w, 404, errNotFound)
			return
		}
		w.Header().Set("Content-Type", "text/plain; charset=utf-8")
		w.Header().Set("Cache-Control", "private, no-store")
		w.Header().Set("X-Content-Type-Options", "nosniff")
		w.Header().Set("Content-Disposition", contentDispositionHeader("attachment", doc.Filename))
		_, _ = io.WriteString(w, text)
		return
	}
	// Knowledge-base access can be revoked independently of the document. Do
	// not let a browser reuse an authorized response after a share, workspace
	// membership, or user-group permission has been removed.
	serveStoredFileWithCacheControl(d, w, &store.File{
		Filename:    doc.Filename,
		StoragePath: doc.StoragePath,
	}, "private, no-store")
}

// serveStoredFile streams an uploaded file row's bytes with the standard safety
// headers. ACCESS CONTROL IS THE CALLER'S JOB — owner/admin auth on the private
// route, share-snapshot membership on the public share route (§ sharing).
func serveStoredFile(d Deps, w http.ResponseWriter, f *store.File) {
	serveStoredFileWithCacheControl(d, w, f, "private, no-store")
}

func serveStoredFileWithCacheControl(d Deps, w http.ResponseWriter, f *store.File, cacheControl string) {
	cleanName := filepath.Base(f.Filename)
	full, err := fileguard.ResolveExisting(f.StoragePath, d.Config.UploadDir)
	if err != nil {
		writeError(w, 404, errNotFound)
		return
	}
	fp, err := os.Open(full)
	if err != nil {
		writeError(w, 404, errNotFound)
		return
	}
	defer fp.Close()
	info, err := fp.Stat()
	if err != nil {
		writeError(w, 500, err)
		return
	}
	// Derive a server-side MIME type — never trust the client-supplied value
	// stored in DB, which enables stored XSS via HTML/SVG uploads (§ FIX-1).
	contentType := safeMIMEType(cleanName)
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("content-type", contentType)
	w.Header().Set("content-length", strconv.FormatInt(info.Size(), 10))
	// Private reads must reach authorization again after a logout or revocation.
	w.Header().Set("cache-control", cacheControl)
	disp := "attachment"
	if previewableInline(contentType) {
		disp = "inline"
	}
	w.Header().Set("content-disposition", contentDispositionHeader(disp, cleanName))
	_, _ = io.Copy(w, fp)
}
