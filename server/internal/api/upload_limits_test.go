package api

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"testing"

	"aivory/server/internal/config"
	"aivory/server/internal/store"
)

// TestUploadLimitBytes locks in §4.6 per-kind upload caps: images default to
// 5 MB (seeded), non-image files fall back to the env ceiling, admin overrides
// apply, and no override can exceed the env ceiling.
func TestUploadLimitBytes(t *testing.T) {
	store.InvalidateConfig()
	t.Cleanup(store.InvalidateConfig)
	db, err := store.Open(filepath.Join(t.TempDir(), "u.db"))
	if err != nil {
		t.Fatalf("open db: %v", err)
	}
	defer db.Close()
	if err := store.Migrate(db); err != nil {
		t.Fatalf("migrate: %v", err)
	}
	if err := store.Seed(db, config.Config{}); err != nil {
		t.Fatalf("seed: %v", err)
	}
	const ceiling = int64(50) << 20
	d := Deps{DB: db, Config: config.Config{MaxUploadBytes: ceiling}}

	// Seeded default: images capped at 5 MB.
	if got := uploadLimitBytes(d, "image"); got != 5<<20 {
		t.Errorf("image default = %d, want %d", got, 5<<20)
	}
	// Non-image with no admin cap → the env ceiling.
	if got := uploadLimitBytes(d, "text"); got != ceiling {
		t.Errorf("file default = %d, want %d", got, ceiling)
	}
	// Admin tightens the image cap to 2 MB.
	if err := store.SetSetting(db, "max_image_upload_mb", 2); err != nil {
		t.Fatalf("set image: %v", err)
	}
	if got := uploadLimitBytes(d, "image"); got != 2<<20 {
		t.Errorf("image after override = %d, want %d", got, 2<<20)
	}
	// An admin value above the env ceiling is clamped down to it (tighten-only).
	if err := store.SetSetting(db, "max_file_upload_mb", 999); err != nil {
		t.Fatalf("set file: %v", err)
	}
	if got := uploadLimitBytes(d, "text"); got != ceiling {
		t.Errorf("file over-ceiling = %d, want clamp %d", got, ceiling)
	}
	// 0 means "use default" → env ceiling for non-image files.
	if err := store.SetSetting(db, "max_file_upload_mb", 0); err != nil {
		t.Fatalf("reset file: %v", err)
	}
	if got := uploadLimitBytes(d, "text"); got != ceiling {
		t.Errorf("file zero = %d, want %d", got, ceiling)
	}
}

func TestUploadPolicyFollowsAdminChanges(t *testing.T) {
	store.InvalidateConfig()
	t.Cleanup(store.InvalidateConfig)
	fx := recordingFixture(t)
	for _, key := range []string{"UPLOAD_DIR", "ARTIFACT_DIR", "BACKUP_DIR", "AIVORY_LOCAL_STORAGE_DIR"} {
		t.Setenv(key, t.TempDir())
	}
	d := fx.deps
	for _, tc := range []struct {
		env                        string
		setMB, fileMB, recordingMB int
	}{
		{"", 0, 50, 50},
		{"", 50, 50, 50},
		{"", 500, 500, 500},
		{"", 800, 800, 512},
		{"52428800", 500, 50, 50},
		{"524288000", 500, 500, 500},
	} {
		t.Setenv("MAX_UPLOAD_BYTES", tc.env)
		d.Config = config.Load()
		body := fmt.Sprintf(`{"max_file_upload_mb":%d}`, tc.setMB)
		if r := doRequest(adminSettingsSet, d, "/", body, fx.user); r.Code != http.StatusOK {
			t.Fatalf("save %s: %d %s", body, r.Code, r.Body)
		}
		r := doRequest(meUploadPolicyHandler, d, "/", "", fx.user)
		var policy struct {
			Upload    int `json:"max_upload_bytes"`
			File      int `json:"max_file_bytes"`
			Recording int `json:"max_recording_bytes"`
			Image     int `json:"max_image_bytes"`
		}
		if r.Code != http.StatusOK || r.Header().Get("Cache-Control") != "private, no-store" ||
			json.Unmarshal(r.Body.Bytes(), &policy) != nil || policy.Upload != tc.fileMB<<20 ||
			policy.File != tc.fileMB<<20 || policy.Recording != tc.recordingMB<<20 || policy.Image != 5<<20 {
			t.Fatalf("policy for %+v: %d %s", tc, r.Code, r.Body)
		}
		r = doRequest(adminSettingsGet, d, "/", "", fx.user)
		var settings struct {
			Default int64 `json:"file_upload_default_bytes"`
			Ceiling int64 `json:"file_upload_ceiling_bytes"`
		}
		if r.Code != http.StatusOK || json.Unmarshal(r.Body.Bytes(), &settings) != nil ||
			settings.Default != d.Config.MaxUploadBytes || (tc.env == "" && settings.Ceiling != 0) ||
			(tc.env != "" && settings.Ceiling != d.Config.MaxUploadBytes) {
			t.Fatalf("admin limits for %+v: %+v", tc, settings)
		}
	}
}

func TestUploadRecordingAboveBuiltInDefault(t *testing.T) {
	store.InvalidateConfig()
	t.Cleanup(store.InvalidateConfig)
	fx := recordingFixture(t)
	// Scale the limits down so a small WAV still exceeds the old multipart
	// body limit, including its 1 MiB allowance for form data.
	fx.deps.Config.MaxUploadBytes = 1 << 20
	fx.deps.Config.UploadLimitDefaulted = true
	data := recordingSample(t, "wav", "40", "2")
	rec := httptest.NewRecorder()
	uploadFileHandler(fx.deps, rec, uploadRequestWithFile(t, "/api/files?conversation_id=c1&draft=1", fx.user, "meeting.wav", data))
	if rec.Code != http.StatusRequestEntityTooLarge {
		t.Fatalf("expected rejection before raising the limit, got %d %s", rec.Code, rec.Body)
	}
	if err := store.SetSetting(fx.deps.DB, "max_file_upload_mb", 4); err != nil {
		t.Fatal(err)
	}
	uploadRecording(t, fx, "wav", data)
}

// TestUploadTooLargeError phrases the breach with the actual limit and kind.
func TestUploadTooLargeError(t *testing.T) {
	if got := uploadTooLargeError("image", 5<<20).Error(); got != "image exceeds the maximum size of 5 MB" {
		t.Errorf("image message = %q", got)
	}
	if got := uploadTooLargeError("text", 50<<20).Error(); got != "file exceeds the maximum size of 50 MB" {
		t.Errorf("file message = %q", got)
	}
}
