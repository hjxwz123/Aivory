package api

import (
	"bytes"
	"context"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"mime/multipart"
	"net/http"
	"strings"
)

// DeepSeek speech recognition (非流式语音识别). Documented limits:
// POST {base}/v1/tools/asr, multipart field "file" only, Bearer auth, 16-bit PCM
// WAV or Ogg Opus, at most 8 MiB and 120 seconds. Stereo is read from the left
// channel. Language is detected automatically; there is no model parameter.
// Streaming is not offered by this provider.
const (
	deepseekDefaultBaseURL = "https://api.deepseek.com"
	deepseekASRPath        = "/v1/tools/asr"
	deepseekASRMaxBytes    = 8 << 20
	deepseekASRMaxSeconds  = 120
)

// validateDeepSeekAudio checks the upload against the documented format and size
// limits before any credit is reserved, so an unsupported file is rejected
// without charging the user.
func validateDeepSeekAudio(audio []byte) error {
	if len(audio) > deepseekASRMaxBytes {
		return errors.New("DeepSeek speech recognition accepts files up to 8 MiB")
	}
	if isPCM16WAV(audio) || isOggOpus(audio) {
		return nil
	}
	return errors.New("DeepSeek speech recognition accepts 16-bit PCM WAV or Ogg Opus audio")
}

// isPCM16WAV walks the RIFF chunks to find fmt and reads the format tag and bit
// depth. Extensible WAV (0xFFFE) is accepted when it carries 16-bit samples.
func isPCM16WAV(audio []byte) bool {
	if len(audio) < 12 || string(audio[0:4]) != "RIFF" || string(audio[8:12]) != "WAVE" {
		return false
	}
	offset := 12
	for offset+8 <= len(audio) {
		id := string(audio[offset : offset+4])
		size := int(binary.LittleEndian.Uint32(audio[offset+4 : offset+8]))
		body := offset + 8
		if id == "fmt " {
			if body+16 > len(audio) {
				return false
			}
			format := binary.LittleEndian.Uint16(audio[body : body+2])
			bits := binary.LittleEndian.Uint16(audio[body+14 : body+16])
			return (format == 1 || format == 0xFFFE) && bits == 16
		}
		// Chunks are word-aligned; an odd size has one pad byte.
		offset = body + size + size&1
	}
	return false
}

// isOggOpus recognises an Ogg container whose first page carries the OpusHead
// identification header.
func isOggOpus(audio []byte) bool {
	if len(audio) < 4 || string(audio[0:4]) != "OggS" {
		return false
	}
	head := audio
	if len(head) > 128 {
		head = head[:128]
	}
	return bytes.Contains(head, []byte("OpusHead"))
}

// deepseekASREndpoint joins the configured base URL with the documented path.
func deepseekASREndpoint(base string) string {
	return strings.TrimRight(strings.TrimSpace(base), "/") + deepseekASRPath
}

// newDeepSeekASRRequest builds the one-shot upload: a multipart body holding
// only the audio in the "file" field.
func newDeepSeekASRRequest(ctx context.Context, base, apiKey string, audio []byte, filename string) (*http.Request, error) {
	body := &bytes.Buffer{}
	mw := multipart.NewWriter(body)
	part, err := mw.CreateFormFile("file", filename)
	if err != nil {
		return nil, err
	}
	if _, err := part.Write(audio); err != nil {
		return nil, err
	}
	if err := mw.Close(); err != nil {
		return nil, err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, deepseekASREndpoint(base), body)
	if err != nil {
		return nil, err
	}
	req.Header.Set("Authorization", "Bearer "+apiKey)
	req.Header.Set("Content-Type", mw.FormDataContentType())
	return req, nil
}

// deepseekASRResponse is the documented success body.
type deepseekASRResponse struct {
	RequestID  string  `json:"request_id"`
	Text       string  `json:"text"`
	DurationMs float64 `json:"duration_ms"`
}

// parseDeepSeekASRResponse returns the transcript and the audio duration the
// vendor measured, in seconds. The vendor duration can only raise the billed
// time, never lower it, because billing already uses the server's measurement.
func parseDeepSeekASRResponse(body []byte) (string, float64, error) {
	var parsed deepseekASRResponse
	if err := json.Unmarshal(body, &parsed); err != nil {
		return "", 0, errors.New("transcription upstream returned an unexpected response")
	}
	seconds := parsed.DurationMs / 1000
	if seconds < 0 {
		seconds = 0
	}
	return parsed.Text, seconds, nil
}

// deepseekUpstreamError maps the vendor's documented failure statuses onto
// statuses the app's clients already handle.
func deepseekUpstreamError(status int, body []byte) (int, error) {
	switch status {
	case http.StatusTooManyRequests, http.StatusServiceUnavailable:
		return http.StatusServiceUnavailable, errors.New("DeepSeek speech recognition is busy — try again shortly")
	case http.StatusRequestTimeout, http.StatusGatewayTimeout:
		return http.StatusGatewayTimeout, errors.New("DeepSeek speech recognition timed out — try a shorter recording")
	}
	return http.StatusBadGateway, fmt.Errorf("transcription upstream %d: %s", status, truncateAudioErr(body))
}
