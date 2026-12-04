package api

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"os"
	"strings"
	"sync"
	"time"

	"aivory/server/internal/envcfg"
	"aivory/server/internal/llm"
	"aivory/server/internal/store"
)

// ===== Work mode: image generation =====
//
// The desktop agent's generate_image tool is chat mode's image_generate run
// for the member: the same image model, daily limit, model quota, credits,
// moderation and group/drawing permissions. Only the destination differs —
// there is no chat message, so each image is kept in the member's file space
// ("Generated images" folder) and returned to the desktop, which saves it in
// the task's folder.

var workImageTimeout = envcfg.Dur("AIVORY_API_WORK_IMAGE_TIMEOUT", 5*time.Minute)

const (
	workImageFolder       = "Generated images"
	maxWorkImagePromptLen = 8000
)

// workImageGenerationAvailable mirrors the registry's execution checks so the
// desktop only offers the tool when a call could succeed.
func workImageGenerationAvailable(ctx context.Context, d Deps, userID string) bool {
	if d.Tools == nil || d.DB == nil || !d.Tools.ImageGenerationConfigured() {
		return false
	}
	permissions, err := store.UserGroupPermissionsForUser(ctx, d.DB, userID)
	if err != nil || !permissions.AllowDrawing || !store.ResourcePolicyAllows(permissions.Tools, "builtin:image_generate") {
		return false
	}
	if raw, err := store.GetSetting(d.DB, "disabled_tools"); err == nil && len(raw) > 0 {
		if disabled, _, err := store.ParseBuiltinTools(raw); err == nil {
			for _, name := range disabled {
				if name == "image_generate" {
					return false
				}
			}
		}
	}
	return true
}

// workFeatures tells the desktop which server-backed tools to offer.
func workFeatures(ctx context.Context, d Deps, userID string) map[string]bool {
	artifacts, _ := store.WebArtifactPublishingAllowed(ctx, d.DB, userID)
	return map[string]bool{
		"image_generation": workImageGenerationAvailable(ctx, d, userID),
		"artifacts":        artifacts,
	}
}

type workGeneratedImage struct {
	ID       string `json:"id"`
	Name     string `json:"name"`
	MimeType string `json:"mime_type"`
	Size     int64  `json:"size_bytes"`
	Data     string `json:"data"`
}

func workGenerateImageHandler(d Deps, w http.ResponseWriter, r *http.Request) {
	user := authUser(r)
	var body struct {
		Prompt string `json:"prompt"`
		N      int    `json:"n"`
		Size   string `json:"size"`
	}
	if err := decodeJSON(r, &body); err != nil {
		writeError(w, http.StatusBadRequest, errInvalidInput)
		return
	}
	prompt := strings.TrimSpace(body.Prompt)
	if prompt == "" || len(prompt) > maxWorkImagePromptLen {
		writeError(w, http.StatusBadRequest, errors.New("a prompt of at most 8000 bytes is required"))
		return
	}
	if d.Tools == nil {
		writeJSON(w, http.StatusOK, map[string]any{"ok": false, "error": "image generation is not available"})
		return
	}
	arguments := map[string]any{"prompt": prompt, "action": "generate", "base_image": "none"}
	if body.N > 0 {
		arguments["n"] = body.N
	}
	if size := strings.TrimSpace(body.Size); size != "" {
		arguments["size"] = size
	}
	input, _ := json.Marshal(arguments)

	ctx, cancel := context.WithTimeout(r.Context(), workImageTimeout)
	defer cancel()
	stamp := time.Now().Format("20060102-150405")
	var mu sync.Mutex
	images := []workGeneratedImage{}
	tc := &llm.ToolContext{
		UserID: user.ID, DB: d.DB, BuiltinTools: map[string]bool{"image_generate": true},
		// Billing source ids derive from the message id and must be unique.
		MessageID: workImageMessageID(),
		ImageSink: func(ctx context.Context, name, mime string, data []byte) error {
			mu.Lock()
			index := len(images) + 1
			mu.Unlock()
			file, err := saveWorkImage(ctx, d, user.ID, fmt.Sprintf("image-%s-%d%s", stamp, index, extOf(name)), mime, data)
			if err != nil {
				return err
			}
			mu.Lock()
			images = append(images, workGeneratedImage{
				ID: file.ID, Name: file.Filename, MimeType: mime, Size: file.SizeBytes, Data: base64.StdEncoding.EncodeToString(data),
			})
			mu.Unlock()
			return nil
		},
	}
	if raw, err := store.GetUserSettingKey(ctx, d.DB, user.ID, "image_model_id"); err == nil && len(raw) > 0 {
		_ = json.Unmarshal(raw, &tc.ImageModelID)
	}
	if d.Orchestrator != nil {
		tc.ImageBilling = d.Orchestrator
	}
	output, _, err := d.Tools.Run(ctx, "image_generate", input, tc)
	if err != nil {
		message, _ := truncateRunes(err.Error(), 2000)
		writeJSON(w, http.StatusOK, map[string]any{"ok": false, "error": message})
		return
	}
	if len(images) == 0 {
		// A configuration notice (e.g. no API key) comes back as plain output.
		writeJSON(w, http.StatusOK, map[string]any{"ok": false, "error": output})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"ok": true, "images": images, "credits": tc.ImageCreditsTotal(), "folder": workImageFolder,
	})
}

func workImageMessageID() string {
	token, err := randomHex(12)
	if err != nil {
		token = fmt.Sprintf("%d", time.Now().UnixNano())
	}
	return "work_" + token
}

func extOf(name string) string {
	if dot := strings.LastIndex(name, "."); dot >= 0 {
		return name[dot:]
	}
	return ""
}

// saveWorkImage stores one generated image as a personal file.
func saveWorkImage(ctx context.Context, d Deps, userID, name, mime string, data []byte) (*store.File, error) {
	dest, err := uploadDestPath(d, userID, "gi", storageSafeName(name))
	if err != nil {
		return nil, err
	}
	if err := os.WriteFile(dest, data, 0o600); err != nil {
		_ = os.Remove(dest)
		return nil, err
	}
	file, err := store.CreateFile(ctx, d.DB, store.File{
		UserID: userID, Filename: name, RelPath: workImageFolder + "/" + name, MimeType: mime,
		SizeBytes: int64(len(data)), StoragePath: dest, Kind: "image",
	})
	if err != nil {
		_ = os.Remove(dest)
		return nil, err
	}
	return file, nil
}
