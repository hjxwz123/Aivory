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
	// Input images (references, or the image to edit) come from the member's
	// computer as base64. The total stays under Gemini's 20 MB inline request.
	maxWorkImageInputs     = 4
	maxWorkImageInputBytes = 8 << 20
	maxWorkImageInputTotal = 12 << 20
	// Base64 of the largest allowed inputs, plus the prompt and field names.
	workImageBodyLimit = maxWorkImageInputTotal/3*4 + 1<<20
)

// workImageInputTypes are the formats every supported image provider accepts.
var workImageInputTypes = map[string]bool{"image/png": true, "image/jpeg": true, "image/webp": true}

type workImageInput struct {
	Data     string `json:"data"`
	MimeType string `json:"mime_type"`
}

// decodeWorkImageInputs checks the input images strictly: standard padded
// base64, a size cap per image and in total, and a PNG, JPEG or WebP type read
// from the bytes. A declared mime_type must agree with what the bytes show.
func decodeWorkImageInputs(items []workImageInput) ([]llm.ImageInput, error) {
	if len(items) > maxWorkImageInputs {
		return nil, fmt.Errorf("at most %d input images are allowed", maxWorkImageInputs)
	}
	inputs := make([]llm.ImageInput, 0, len(items))
	total := 0
	for i, item := range items {
		position := i + 1
		if len(item.Data) > base64.StdEncoding.EncodedLen(maxWorkImageInputBytes) {
			return nil, fmt.Errorf("input image %d is larger than %d MB", position, maxWorkImageInputBytes>>20)
		}
		data, err := base64.StdEncoding.Strict().DecodeString(item.Data)
		if err != nil || len(data) == 0 || base64.StdEncoding.EncodeToString(data) != item.Data {
			return nil, fmt.Errorf("input image %d is not valid base64", position)
		}
		if len(data) > maxWorkImageInputBytes {
			return nil, fmt.Errorf("input image %d is larger than %d MB", position, maxWorkImageInputBytes>>20)
		}
		if total += len(data); total > maxWorkImageInputTotal {
			return nil, fmt.Errorf("the input images are larger than %d MB in total", maxWorkImageInputTotal>>20)
		}
		mime := http.DetectContentType(data)
		if !workImageInputTypes[mime] {
			return nil, fmt.Errorf("input image %d must be PNG, JPEG or WebP", position)
		}
		if declared := strings.ToLower(strings.TrimSpace(item.MimeType)); declared != "" && declared != mime {
			return nil, fmt.Errorf("input image %d is %s, not %s", position, mime, declared)
		}
		inputs = append(inputs, llm.ImageInput{Data: data, MimeType: mime})
	}
	return inputs, nil
}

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

// listWorkToolsHandler tells desktop work mode which server-backed built-ins
// (artifacts, image generation) the member's group offers. MCP services and
// skills stay in chat mode: work mode installs its own on the computer and
// receives none of the account's, administrator or personal.
func listWorkToolsHandler(d Deps, w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{"features": workFeatures(r.Context(), d, authUser(r).ID)})
}

// workFeatures tells the desktop which server-backed tools to offer.
func workFeatures(ctx context.Context, d Deps, userID string) map[string]bool {
	artifacts, _ := store.WebArtifactPublishingAllowed(ctx, d.DB, userID)
	images := workImageGenerationAvailable(ctx, d, userID)
	return map[string]bool{
		"image_generation": images,
		// This server takes input images (references, or the image to edit).
		"image_inputs": images,
		"artifacts":    artifacts,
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
		Prompt string           `json:"prompt"`
		N      int              `json:"n"`
		Size   string           `json:"size"`
		Action string           `json:"action"`
		Images []workImageInput `json:"images"`
	}
	if err := decodeJSONLimit(r, &body, workImageBodyLimit); err != nil {
		var tooLarge *http.MaxBytesError
		if errors.As(err, &tooLarge) {
			writeError(w, http.StatusRequestEntityTooLarge, fmt.Errorf("the input images are larger than %d MB in total", maxWorkImageInputTotal>>20))
			return
		}
		writeError(w, http.StatusBadRequest, errInvalidInput)
		return
	}
	prompt := strings.TrimSpace(body.Prompt)
	if prompt == "" || len(prompt) > maxWorkImagePromptLen {
		writeError(w, http.StatusBadRequest, errors.New("a prompt of at most 8000 bytes is required"))
		return
	}
	action := strings.ToLower(strings.TrimSpace(body.Action))
	if action == "" {
		action = "generate"
	}
	if action != "generate" && action != "edit" {
		writeError(w, http.StatusBadRequest, errors.New("action must be generate or edit"))
		return
	}
	inputs, err := decodeWorkImageInputs(body.Images)
	if err != nil {
		writeError(w, http.StatusBadRequest, err)
		return
	}
	if action == "edit" && len(inputs) == 0 {
		writeError(w, http.StatusBadRequest, errors.New("an edit needs the image to change as the first input image"))
		return
	}
	if d.Tools == nil {
		writeJSON(w, http.StatusOK, map[string]any{"ok": false, "error": "image generation is not available"})
		return
	}
	// The first input image is the canvas for an edit; any others, and all of
	// them for a generation, are visual references.
	arguments := map[string]any{"prompt": prompt, "action": action, "base_image": "none"}
	if action == "edit" {
		arguments["base_image"] = "current_attachment"
		arguments["base_image_index"] = 1
	}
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
		ImageInputData: inputs,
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
		// Echoed so the desktop can tell this server used its input images.
		"action": action, "inputs": len(inputs),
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
