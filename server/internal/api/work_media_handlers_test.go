package api

import (
	"bytes"
	"context"
	"encoding/base64"
	"fmt"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"

	"aivory/server/internal/store"
)

func TestWorkGenerateImageValidatesAndReportsUnavailable(t *testing.T) {
	db := openMigrated(t, filepath.Join(t.TempDir(), "work-images.db"))
	defer db.Close()
	mustExec(t, db, `INSERT INTO users(id,email,password_hash,role,status) VALUES('work-image','work-image@example.test','h','admin','active')`)
	request := func(body string) *httptest.ResponseRecorder {
		req := httptest.NewRequest(http.MethodPost, "/api/work/images", bytes.NewReader([]byte(body)))
		req = req.WithContext(context.WithValue(req.Context(), userCtxKey{}, &store.User{ID: "work-image", Role: "admin", Status: "active"}))
		rec := httptest.NewRecorder()
		workGenerateImageHandler(Deps{DB: db}, rec, req)
		return rec
	}
	if rec := request(`{"prompt":"  "}`); rec.Code != http.StatusBadRequest {
		t.Fatalf("empty prompt status=%d", rec.Code)
	}
	if rec := request(`{"prompt":"a fox"}`); rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), `"ok":false`) {
		t.Fatalf("unavailable status=%d body=%s", rec.Code, rec.Body.String())
	}
	features := workFeatures(context.Background(), Deps{DB: db}, "work-image")
	if features["image_generation"] || features["image_inputs"] || !features["artifacts"] {
		t.Fatalf("features=%v", features)
	}

	png := base64.StdEncoding.EncodeToString([]byte("\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR"))
	gif := base64.StdEncoding.EncodeToString([]byte("GIF89a\x01\x00\x01\x00"))
	image := func(data, mime string) string { return fmt.Sprintf(`{"data":%q,"mime_type":%q}`, data, mime) }
	for name, body := range map[string]string{
		"unknown action":     `{"prompt":"x","action":"redraw"}`,
		"edit without image": `{"prompt":"x","action":"edit"}`,
		"gif input":          `{"prompt":"x","images":[` + image(gif, "") + `]}`,
		"wrong declared":     `{"prompt":"x","images":[` + image(png, "image/jpeg") + `]}`,
		"not base64":         `{"prompt":"x","images":[` + image("@@@@", "") + `]}`,
		"unpadded base64":    `{"prompt":"x","images":[` + image(strings.TrimRight(png, "="), "") + `]}`,
		"too many":           `{"prompt":"x","images":[` + strings.Repeat(image(png, "")+",", 4) + image(png, "") + `]}`,
	} {
		if rec := request(body); rec.Code != http.StatusBadRequest {
			t.Fatalf("%s: status=%d body=%s", name, rec.Code, rec.Body.String())
		}
	}
	// Valid inputs pass validation and reach the (absent) image service.
	if rec := request(`{"prompt":"make it blue","action":"edit","images":[` + image(png, "image/png") + `]}`); rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), "not available") {
		t.Fatalf("valid edit status=%d body=%s", rec.Code, rec.Body.String())
	}
	huge := `{"prompt":"x","images":[{"data":"` + strings.Repeat("A", workImageBodyLimit) + `"}]}`
	if rec := request(huge); rec.Code != http.StatusRequestEntityTooLarge {
		t.Fatalf("oversized body status=%d", rec.Code)
	}
}

func TestDecodeWorkImageInputsKeepsOrderAndSniffedTypes(t *testing.T) {
	jpeg := []byte("\xff\xd8\xff\xe0\x00\x10JFIF\x00")
	webp := []byte("RIFF\x24\x00\x00\x00WEBPVP8 \x18\x00\x00\x00")
	inputs, err := decodeWorkImageInputs([]workImageInput{
		{Data: base64.StdEncoding.EncodeToString(jpeg)},
		{Data: base64.StdEncoding.EncodeToString(webp), MimeType: "IMAGE/WEBP"},
	})
	if err != nil {
		t.Fatal(err)
	}
	if len(inputs) != 2 || inputs[0].MimeType != "image/jpeg" || inputs[1].MimeType != "image/webp" || !bytes.Equal(inputs[1].Data, webp) {
		t.Fatalf("inputs=%+v", inputs)
	}
	big := base64.StdEncoding.EncodeToString(append([]byte("\x89PNG\r\n\x1a\n"), make([]byte, maxWorkImageInputBytes)...))
	if _, err := decodeWorkImageInputs([]workImageInput{{Data: big}}); err == nil || !strings.Contains(err.Error(), "larger than 8 MB") {
		t.Fatalf("oversized image err=%v", err)
	}
	half := base64.StdEncoding.EncodeToString(append([]byte("\x89PNG\r\n\x1a\n"), make([]byte, 7<<20)...))
	if _, err := decodeWorkImageInputs([]workImageInput{{Data: half}, {Data: half}}); err == nil || !strings.Contains(err.Error(), "in total") {
		t.Fatalf("oversized total err=%v", err)
	}
}
