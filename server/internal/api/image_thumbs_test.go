package api

import (
	"bytes"
	"context"
	"encoding/json"
	"image"
	"image/color"
	"image/jpeg"
	"image/png"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"

	"aivory/server/internal/config"
	"aivory/server/internal/store"
)

func TestGalleryListsDimensionsAndServesThumbnails(t *testing.T) {
	root := t.TempDir()
	artifactDir := filepath.Join(root, "artifacts")
	if err := os.MkdirAll(artifactDir, 0o755); err != nil {
		t.Fatal(err)
	}
	db := openMigrated(t, filepath.Join(root, "gallery-thumbs.db"))
	t.Cleanup(func() { _ = db.Close() })
	ctx := context.Background()

	// A 1200x800 picture: the tile thumbnail must come back 512x341, the tiny
	// one 32 wide, and the list must report the real size.
	src := image.NewRGBA(image.Rect(0, 0, 1200, 800))
	for y := 0; y < 800; y++ {
		for x := 0; x < 1200; x++ {
			// Photographic noise, like real generated images; a smooth gradient
			// compresses better as PNG than as JPEG.
			n := uint32(x*7919+y*104729) * 2654435761
			src.Set(x, y, color.RGBA{uint8(n >> 24), uint8(n >> 16), uint8(n >> 8), 255})
		}
	}
	var encoded bytes.Buffer
	if err := png.Encode(&encoded, src); err != nil {
		t.Fatal(err)
	}
	stored := filepath.Join(artifactDir, "wide.png")
	if err := os.WriteFile(stored, encoded.Bytes(), 0o644); err != nil {
		t.Fatal(err)
	}

	mustExec(t, db, `INSERT INTO users(id,email,name,password_hash,role,status) VALUES
		('painter','painter@example.test','Painter','h','user','active'),
		('stranger','stranger@example.test','Stranger','h','user','active')`)
	conversation, err := store.CreateConversation(ctx, db, store.Conversation{ID: "thumb_conversation", UserID: "painter", Title: "Wide"})
	if err != nil {
		t.Fatal(err)
	}
	message, err := store.CreateMessage(ctx, db, store.Message{
		ID: "thumb_message", ConversationID: conversation.ID, Role: "assistant",
		AuthorID: "painter", Blocks: json.RawMessage(`[]`), Status: "complete",
	})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := store.CreateArtifact(ctx, db, store.Artifact{
		ID: "thumb_artifact", MessageID: message.ID, Filename: "wide.png",
		StoragePath: stored, MimeType: "image/png", SizeBytes: int64(encoded.Len()),
		Source: store.ArtifactSourceImageGenerate,
	}); err != nil {
		t.Fatal(err)
	}

	d := Deps{DB: db, Config: config.Config{ArtifactDir: artifactDir}}
	painter := &store.User{ID: "painter", Role: "user", Status: "active"}
	stranger := &store.User{ID: "stranger", Role: "user", Status: "active"}

	list := httptest.NewRecorder()
	listMyImages(d, list, userGroupPermissionRequest(http.MethodGet, "/api/me/images", painter, nil, ""))
	var items []map[string]any
	if err := json.Unmarshal(list.Body.Bytes(), &items); err != nil || len(items) != 1 {
		t.Fatalf("list status=%d body=%s err=%v", list.Code, list.Body.String(), err)
	}
	if items[0]["width"] != float64(1200) || items[0]["height"] != float64(800) ||
		items[0]["thumb_url"] != "/api/artifacts/thumb_artifact/thumb" {
		t.Fatalf("list item = %v", items[0])
	}
	if _, leaked := items[0]["storage_path"]; leaked {
		t.Fatalf("storage path leaked into the list: %v", items[0])
	}

	thumb := func(user *store.User, target string, header map[string]string) *httptest.ResponseRecorder {
		req := userGroupPermissionRequest(http.MethodGet, target, user, map[string]string{"id": "thumb_artifact"}, "")
		for k, v := range header {
			req.Header.Set(k, v)
		}
		rec := httptest.NewRecorder()
		artifactThumbHandler(d, rec, req)
		return rec
	}

	tile := thumb(painter, "/api/artifacts/thumb_artifact/thumb", nil)
	if tile.Code != http.StatusOK || tile.Header().Get("Content-Type") != "image/jpeg" {
		t.Fatalf("tile status=%d type=%q body=%s", tile.Code, tile.Header().Get("Content-Type"), tile.Body.String())
	}
	if cc := tile.Header().Get("Cache-Control"); cc != "private, no-cache" {
		t.Fatalf("tile Cache-Control = %q", cc)
	}
	cfg, err := jpeg.DecodeConfig(bytes.NewReader(tile.Body.Bytes()))
	if err != nil || cfg.Width != 512 || cfg.Height != 341 {
		t.Fatalf("tile size = %dx%d err=%v", cfg.Width, cfg.Height, err)
	}
	if tile.Body.Len() >= encoded.Len() {
		t.Fatalf("thumbnail (%d bytes) is not smaller than the original (%d bytes)", tile.Body.Len(), encoded.Len())
	}

	tiny := thumb(painter, "/api/artifacts/thumb_artifact/thumb?w=32", nil)
	cfg, err = jpeg.DecodeConfig(bytes.NewReader(tiny.Body.Bytes()))
	if tiny.Code != http.StatusOK || err != nil || cfg.Width != 32 {
		t.Fatalf("tiny status=%d size=%dx%d err=%v", tiny.Code, cfg.Width, cfg.Height, err)
	}

	etag := tile.Header().Get("ETag")
	if etag == "" || etag == tiny.Header().Get("ETag") {
		t.Fatalf("ETags must differ per size: tile=%q tiny=%q", etag, tiny.Header().Get("ETag"))
	}
	if again := thumb(painter, "/api/artifacts/thumb_artifact/thumb", map[string]string{"If-None-Match": etag}); again.Code != http.StatusNotModified || again.Body.Len() != 0 {
		t.Fatalf("revalidation status=%d len=%d", again.Code, again.Body.Len())
	}
	// Another account must never get a 304 for bytes its browser may hold.
	if other := thumb(stranger, "/api/artifacts/thumb_artifact/thumb", map[string]string{"If-None-Match": etag}); other.Code != http.StatusNotFound {
		t.Fatalf("stranger status=%d, want 404", other.Code)
	}
	if bad := thumb(painter, "/api/artifacts/thumb_artifact/thumb?w=2000", nil); bad.Code != http.StatusBadRequest {
		t.Fatalf("arbitrary width status=%d, want 400", bad.Code)
	}
}

func TestThumbCacheEvictsOldestAndSharesInflightWork(t *testing.T) {
	c := newThumbCache(10, 1)
	builds := 0
	build := func(n int) func() (thumbSet, error) {
		return func() (thumbSet, error) {
			builds++
			return thumbSet{thumbTileWidth: make([]byte, n)}, nil
		}
	}
	if _, err := c.get("a", build(6)); err != nil {
		t.Fatal(err)
	}
	if _, err := c.get("a", build(6)); err != nil || builds != 1 {
		t.Fatalf("cached entry rebuilt: builds=%d err=%v", builds, err)
	}
	if _, err := c.get("b", build(6)); err != nil {
		t.Fatal(err)
	}
	if _, ok := c.items["a"]; ok {
		t.Fatal("oldest entry was not evicted past the byte limit")
	}
	if c.bytes != 6 {
		t.Fatalf("cache bytes = %d, want 6", c.bytes)
	}
}
