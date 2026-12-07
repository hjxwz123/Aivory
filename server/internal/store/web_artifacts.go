package store

import (
	"context"
	"database/sql"
	"errors"
	"strings"
	"time"
)

// WebArtifact is a published multi-file web page: an entry document plus the
// stylesheets, scripts and assets it loads by relative path. The id doubles
// as the public capability token. Each served file is a row in the owner's
// file space, so it shows on the Files page and counts toward storage.
type WebArtifact struct {
	ID        string `json:"id"`
	UserID    string `json:"user_id"`
	Title     string `json:"title"`
	Entry     string `json:"entry"`
	Source    string `json:"source"`
	FileCount int    `json:"file_count"`
	SizeBytes int64  `json:"size_bytes"`
	CreatedAt int64  `json:"created_at"`
}

// WebArtifactFile is one served path and the stored bytes behind it.
type WebArtifactFile struct {
	Path        string
	FileID      string
	MimeType    string
	SizeBytes   int64
	StoragePath string
}

// NewWebArtifactFile describes bytes already written to StoragePath.
type NewWebArtifactFile struct {
	Path        string
	RelPath     string
	MimeType    string
	SizeBytes   int64
	StoragePath string
}

// WebArtifactKind tells an Artifact from a legacy single-HTML preview link.
const (
	WebArtifactKindArtifact = "artifact"
	WebArtifactKindLegacy   = "legacy"
	WebArtifactIDPrefix     = "wa_"
)

// PublishedArtifact is the metadata-only projection of both Artifacts and the
// legacy html_preview_shares links they replace, for the member's link list
// and the administrator inventory.
type PublishedArtifact struct {
	ID        string `json:"id"`
	Kind      string `json:"kind"`
	UserID    string `json:"user_id,omitempty"`
	UserEmail string `json:"user_email,omitempty"`
	UserName  string `json:"user_name,omitempty"`
	Title     string `json:"title"`
	Entry     string `json:"entry"`
	Source    string `json:"source"`
	FileCount int    `json:"file_count"`
	SizeBytes int64  `json:"size_bytes"`
	CreatedAt int64  `json:"created_at"`
}

// NewWebArtifactID mints the capability token before the bytes are written,
// so stored files can be named after the Artifact they belong to.
func NewWebArtifactID() string { return WebArtifactIDPrefix + genToken() }

// CreateWebArtifact records the files (in the owner's file space, checked
// against the storage quota) and the Artifact that serves them, atomically.
// It returns ErrNotFound when the owner's group may not publish Artifacts, and
// ErrStorageQuotaExceeded when the files do not fit.
func CreateWebArtifact(ctx context.Context, db *sql.DB, artifact WebArtifact, files []NewWebArtifactFile) (*WebArtifact, error) {
	allowed, err := artifactPublishingAllowedForUser(ctx, db, artifact.UserID)
	if err != nil {
		return nil, err
	}
	if !allowed {
		return nil, ErrNotFound
	}
	if len(files) == 0 {
		return nil, errors.New("an artifact needs at least one file")
	}
	if artifact.ID == "" {
		artifact.ID = NewWebArtifactID()
	}
	artifact.CreatedAt = time.Now().Unix()
	artifact.FileCount = len(files)
	artifact.SizeBytes = 0
	for _, file := range files {
		if file.SizeBytes < 0 {
			return nil, errors.New("file size cannot be negative")
		}
		artifact.SizeBytes += file.SizeBytes
	}

	tx, err := db.BeginTx(ctx, nil)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback() //nolint:errcheck
	if err := enforceStorageQuotaTx(ctx, tx, artifact.UserID, artifact.SizeBytes); err != nil {
		return nil, err
	}
	if _, err := tx.ExecContext(ctx,
		`INSERT INTO web_artifacts(id,user_id,title,entry,source,file_count,size_bytes,created_at) VALUES(?,?,?,?,?,?,?,?)`,
		artifact.ID, artifact.UserID, artifact.Title, artifact.Entry, artifact.Source, artifact.FileCount, artifact.SizeBytes, artifact.CreatedAt,
	); err != nil {
		return nil, err
	}
	for _, file := range files {
		fileID := genID("f")
		name := file.Path
		if slash := strings.LastIndex(name, "/"); slash >= 0 {
			name = name[slash+1:]
		}
		if _, err := tx.ExecContext(ctx,
			`INSERT INTO files(id, user_id, conversation_id, filename, rel_path, mime_type, size_bytes, storage_path, kind, draft, branch_message_id, created_at) VALUES(?, ?, NULL, ?, ?, ?, ?, ?, 'web', 0, '', ?)`,
			fileID, artifact.UserID, name, file.RelPath, file.MimeType, file.SizeBytes, file.StoragePath, artifact.CreatedAt,
		); err != nil {
			return nil, err
		}
		if _, err := tx.ExecContext(ctx,
			`INSERT INTO web_artifact_files(artifact_id,path,file_id) VALUES(?,?,?)`, artifact.ID, file.Path, fileID,
		); err != nil {
			return nil, err
		}
	}
	if err := tx.Commit(); err != nil {
		return nil, err
	}
	return &artifact, nil
}

// GetWebArtifact resolves a public token. Like the legacy previews, it hides
// Artifacts whose owner's group can no longer publish them.
func GetWebArtifact(ctx context.Context, db *sql.DB, id string) (*WebArtifact, error) {
	var artifact WebArtifact
	err := db.QueryRowContext(ctx,
		`SELECT id,user_id,title,entry,source,file_count,size_bytes,created_at FROM web_artifacts WHERE id=?`, id,
	).Scan(&artifact.ID, &artifact.UserID, &artifact.Title, &artifact.Entry, &artifact.Source, &artifact.FileCount, &artifact.SizeBytes, &artifact.CreatedAt)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, ErrNotFound
	}
	if err != nil {
		return nil, err
	}
	allowed, err := artifactPublishingAllowedForUser(ctx, db, artifact.UserID)
	if err != nil {
		return nil, err
	}
	if !allowed {
		return nil, ErrNotFound
	}
	return &artifact, nil
}

// GetWebArtifactFile returns the stored file served at path. A file the owner
// deleted from their file space is gone from the Artifact too.
func GetWebArtifactFile(ctx context.Context, db *sql.DB, artifactID, path string) (*WebArtifactFile, error) {
	var file WebArtifactFile
	err := db.QueryRowContext(ctx, `
		SELECT m.path, f.id, f.mime_type, f.size_bytes, f.storage_path
		  FROM web_artifact_files m JOIN files f ON f.id=m.file_id
		 WHERE m.artifact_id=? AND m.path=?`, artifactID, path,
	).Scan(&file.Path, &file.FileID, &file.MimeType, &file.SizeBytes, &file.StoragePath)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, ErrNotFound
	}
	if err != nil {
		return nil, err
	}
	return &file, nil
}

// WebArtifactPaths lists the served paths, for the publisher's summary.
func WebArtifactPaths(ctx context.Context, db *sql.DB, artifactID string) ([]string, error) {
	rows, err := db.QueryContext(ctx, `SELECT path FROM web_artifact_files WHERE artifact_id=? ORDER BY path`, artifactID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	paths := []string{}
	for rows.Next() {
		var path string
		if err := rows.Scan(&path); err != nil {
			return nil, err
		}
		paths = append(paths, path)
	}
	return paths, rows.Err()
}

// webArtifactLive holds while an Artifact's entry page still exists. Its files
// are ordinary rows in the owner's file space, so deleting them there (one by
// one or as the folder) must not leave a dead link listed with stale counts.
const webArtifactLive = `EXISTS (SELECT 1 FROM web_artifact_files e WHERE e.artifact_id=a.id AND e.path=a.entry)`

// publishedArtifactsQuery unions Artifacts with the legacy preview links so
// both lists keep showing (and revoking) links made before Artifacts existed.
// Counts are read live from the files that remain.
const publishedArtifactsQuery = `
	SELECT t.id, t.kind, t.user_id, COALESCE(u.email,''), COALESCE(u.name,''), t.title, t.entry, t.source, t.file_count, t.size_bytes, t.created_at
	  FROM (
	    SELECT a.id AS id, 'artifact' AS kind, a.user_id AS user_id, a.title AS title, a.entry AS entry, a.source AS source,
	           (SELECT COUNT(*) FROM web_artifact_files m WHERE m.artifact_id=a.id) AS file_count,
	           (SELECT COALESCE(SUM(f.size_bytes),0) FROM web_artifact_files m JOIN files f ON f.id=m.file_id WHERE m.artifact_id=a.id) AS size_bytes,
	           a.created_at AS created_at
	      FROM web_artifacts a
	     WHERE `+webArtifactLive+`
	    UNION ALL
	    SELECT s.id, 'legacy', s.user_id, '', 'index.html', 'chat', 1, LENGTH(s.html), s.created_at
	      FROM html_preview_shares s
	  ) t
	  LEFT JOIN users u ON u.id=t.user_id`

func publishedArtifactFilter(userID, search string) (string, []any) {
	conds := []string{}
	args := []any{}
	if userID != "" {
		conds = append(conds, "t.user_id=?")
		args = append(args, userID)
	}
	if search = strings.TrimSpace(search); search != "" {
		like := "%" + strings.ToLower(search) + "%"
		conds = append(conds, "(LOWER(t.id) LIKE ? OR LOWER(t.title) LIKE ? OR LOWER(COALESCE(u.email,'')) LIKE ? OR LOWER(COALESCE(u.name,'')) LIKE ?)")
		args = append(args, like, like, like, like)
	}
	if len(conds) == 0 {
		return "", args
	}
	return " WHERE " + strings.Join(conds, " AND "), args
}

// ListPublishedArtifacts lists newest first; userID "" lists every owner (admin).
func ListPublishedArtifacts(ctx context.Context, db *sql.DB, userID, search string, limit, offset int) ([]PublishedArtifact, error) {
	where, args := publishedArtifactFilter(userID, search)
	args = append(args, limit, offset)
	rows, err := db.QueryContext(ctx, publishedArtifactsQuery+where+` ORDER BY t.created_at DESC, t.id DESC LIMIT ? OFFSET ?`, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	items := []PublishedArtifact{}
	for rows.Next() {
		var item PublishedArtifact
		if err := rows.Scan(&item.ID, &item.Kind, &item.UserID, &item.UserEmail, &item.UserName, &item.Title, &item.Entry, &item.Source, &item.FileCount, &item.SizeBytes, &item.CreatedAt); err != nil {
			return nil, err
		}
		items = append(items, item)
	}
	return items, rows.Err()
}

func CountPublishedArtifacts(ctx context.Context, db *sql.DB, userID, search string) (int, error) {
	where, args := publishedArtifactFilter(userID, search)
	var total int
	err := db.QueryRowContext(ctx, `SELECT COUNT(*) FROM (`+publishedArtifactsQuery+where+`) counted`, args...).Scan(&total)
	return total, err
}

// PruneDeadWebArtifacts removes Artifacts whose entry page was deleted from
// the file space (userID "" = every owner). The public route already stops
// serving them; this drops the link record too.
func PruneDeadWebArtifacts(ctx context.Context, db *sql.DB, userID string) error {
	query := `DELETE FROM web_artifacts WHERE NOT EXISTS (SELECT 1 FROM web_artifact_files e WHERE e.artifact_id=web_artifacts.id AND e.path=web_artifacts.entry)`
	args := []any{}
	if userID != "" {
		query += ` AND user_id=?`
		args = append(args, userID)
	}
	_, err := db.ExecContext(ctx, query, args...)
	return err
}

// WebArtifactStoredFile is one file an Artifact published, as stored in the
// owner's file space.
type WebArtifactStoredFile struct {
	ID          string
	StoragePath string
}

// WebArtifactStoredFiles lists an Artifact's files that are still standalone
// rows of its owner (userID "" = administrator, any owner). It returns the
// owner so the caller can delete through the owner's file space.
func WebArtifactStoredFiles(ctx context.Context, db *sql.DB, id, userID string) (string, []WebArtifactStoredFile, error) {
	var owner string
	query := `SELECT user_id FROM web_artifacts WHERE id=?`
	args := []any{strings.TrimSpace(id)}
	if userID != "" {
		query += ` AND user_id=?`
		args = append(args, userID)
	}
	if err := db.QueryRowContext(ctx, query, args...).Scan(&owner); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return "", nil, ErrNotFound
		}
		return "", nil, err
	}
	rows, err := db.QueryContext(ctx, `
		SELECT DISTINCT f.id, f.storage_path
		  FROM web_artifact_files m
		  JOIN files f ON f.id=m.file_id
		 WHERE m.artifact_id=? AND f.user_id=? AND f.conversation_id IS NULL
		 ORDER BY f.id`, strings.TrimSpace(id), owner)
	if err != nil {
		return "", nil, err
	}
	defer rows.Close()
	files := []WebArtifactStoredFile{}
	for rows.Next() {
		var file WebArtifactStoredFile
		if err := rows.Scan(&file.ID, &file.StoragePath); err != nil {
			return "", nil, err
		}
		files = append(files, file)
	}
	return owner, files, rows.Err()
}

// DeletePublishedArtifact revokes a link (userID "" = administrator). The
// files stay in the owner's file space; only the public link goes away.
func DeletePublishedArtifact(ctx context.Context, db *sql.DB, id, userID string) error {
	id = strings.TrimSpace(id)
	table := "html_preview_shares"
	if strings.HasPrefix(id, WebArtifactIDPrefix) {
		table = "web_artifacts"
	}
	query := `DELETE FROM ` + table + ` WHERE id=?`
	args := []any{id}
	if userID != "" {
		query += ` AND user_id=?`
		args = append(args, userID)
	}
	result, err := db.ExecContext(ctx, query, args...)
	return userLinkDeleteResult(result, err)
}

// WebArtifactPublishingAllowed reports whether the member's group may publish
// Artifacts (and the legacy HTML previews). It is its own group permission,
// apart from conversation sharing.
func WebArtifactPublishingAllowed(ctx context.Context, db *sql.DB, userID string) (bool, error) {
	return artifactPublishingAllowedForUser(ctx, db, userID)
}

// artifactPublishingAllowedForUser re-resolves the publisher's current group,
// so turning the permission off also hides links published earlier.
func artifactPublishingAllowedForUser(ctx context.Context, db *sql.DB, userID string) (bool, error) {
	permissions, err := UserGroupPermissionsForUser(ctx, db, userID)
	if errors.Is(err, ErrNotFound) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	return permissions.AllowArtifacts, nil
}
