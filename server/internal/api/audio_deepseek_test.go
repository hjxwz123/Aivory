package api

import (
	"bytes"
	"context"
	"encoding/binary"
	"io"
	"mime"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestDeepSeekAudioFormatValidation(t *testing.T) {
	eightBit := testWAV(1, 0, 0)
	binary.LittleEndian.PutUint16(eightBit[34:36], 8) // bits per sample
	oggOpus := append([]byte("OggS"), make([]byte, 60)...)
	copy(oggOpus[30:], "OpusHead")

	cases := []struct {
		name  string
		audio []byte
		ok    bool
	}{
		{"16-bit PCM WAV", testWAV(1, 0, 0), true},
		{"Ogg Opus", oggOpus, true},
		{"8-bit WAV", eightBit, false},
		{"Ogg without Opus header", append([]byte("OggS"), make([]byte, 60)...), false},
		{"MP3 bytes", []byte("ID3\x03\x00\x00\x00\x00\x00\x00"), false},
		{"oversized", make([]byte, deepseekASRMaxBytes+1), false},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			err := validateDeepSeekAudio(tc.audio)
			if tc.ok && err != nil {
				t.Fatalf("expected accepted, got %v", err)
			}
			if !tc.ok && err == nil {
				t.Fatal("expected rejection")
			}
		})
	}
}

func TestDeepSeekASRRequestMatchesDocumentedShape(t *testing.T) {
	req, err := newDeepSeekASRRequest(context.Background(), "https://api.deepseek.com/", "sk-test", testWAV(1, 0, 0), "audio.wav")
	if err != nil {
		t.Fatal(err)
	}
	if req.Method != http.MethodPost || req.URL.String() != "https://api.deepseek.com/v1/tools/asr" {
		t.Fatalf("endpoint = %s %s", req.Method, req.URL)
	}
	if got := req.Header.Get("Authorization"); got != "Bearer sk-test" {
		t.Fatalf("authorization = %q", got)
	}
	mediaType, params, err := mime.ParseMediaType(req.Header.Get("Content-Type"))
	if err != nil || mediaType != "multipart/form-data" {
		t.Fatalf("content type = %q (%v)", req.Header.Get("Content-Type"), err)
	}
	body, _ := io.ReadAll(req.Body)
	reader := multipart.NewReader(bytes.NewReader(body), params["boundary"])
	var fields []string
	for {
		part, err := reader.NextPart()
		if err == io.EOF {
			break
		}
		if err != nil {
			t.Fatal(err)
		}
		fields = append(fields, part.FormName())
	}
	// The documented API takes the audio alone: no model, language or format fields.
	if len(fields) != 1 || fields[0] != "file" {
		t.Fatalf("multipart fields = %v, want [file]", fields)
	}
}

func TestParseDeepSeekASRResponseReadsDocumentedFields(t *testing.T) {
	text, seconds, err := parseDeepSeekASRResponse([]byte(`{"request_id":"0b8c1c7e","text":"今天上海的天气怎么样？","duration_ms":3200}`))
	if err != nil {
		t.Fatal(err)
	}
	if text != "今天上海的天气怎么样？" || seconds != 3.2 {
		t.Fatalf("text=%q seconds=%v", text, seconds)
	}
	if _, _, err := parseDeepSeekASRResponse([]byte(`not json`)); err == nil {
		t.Fatal("expected an error for a malformed body")
	}
}

func TestDeepSeekUpstreamStatusesMapToClientStatuses(t *testing.T) {
	cases := map[int]int{
		http.StatusTooManyRequests:    http.StatusServiceUnavailable,
		http.StatusServiceUnavailable: http.StatusServiceUnavailable,
		http.StatusRequestTimeout:     http.StatusGatewayTimeout,
		http.StatusGatewayTimeout:     http.StatusGatewayTimeout,
		http.StatusBadRequest:         http.StatusBadGateway,
	}
	for upstream, want := range cases {
		got, err := deepseekUpstreamError(upstream, []byte(`{"error":"x"}`))
		if got != want || err == nil {
			t.Fatalf("upstream %d → %d (%v), want %d", upstream, got, err, want)
		}
	}
}

// deepSeekFixture is the billing fixture switched to the DeepSeek provider. It
// records every upstream request so tests can check what was sent.
func deepSeekFixture(t *testing.T, credits float64) (audioBillingFixture, *[]*http.Request, *[][]byte) {
	t.Helper()
	fixture := newAudioBillingFixture(t, credits, `{"request_id":"r1","text":" 你好 ","duration_ms":2000}`, map[string]any{
		"audio_transcribe_provider": "deepseek",
		"deepseek_asr_base_url":     "http://deepseek-upstream.test",
		"deepseek_asr_api_key":      "ds-key",
	})
	var requests []*http.Request
	var bodies [][]byte
	previous := audioHTTPClient
	audioHTTPClient = &http.Client{Transport: audioRoundTripFunc(func(r *http.Request) (*http.Response, error) {
		requests = append(requests, r)
		body, _ := io.ReadAll(r.Body)
		bodies = append(bodies, body)
		return &http.Response{
			StatusCode: http.StatusOK,
			Header:     http.Header{"Content-Type": []string{"application/json"}},
			Body:       io.NopCloser(strings.NewReader(`{"request_id":"r1","text":" 你好 ","duration_ms":2000}`)),
			Request:    r,
		}, nil
	})}
	t.Cleanup(func() { audioHTTPClient = previous })
	return fixture, &requests, &bodies
}

func TestDeepSeekTranscriptionSendsDocumentedRequestAndBillsMeasuredAudio(t *testing.T) {
	fixture, requests, _ := deepSeekFixture(t, 100)
	rec := fixture.transcribe(t, "audio.wav", testWAV(2, 0, 0), "")
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d body=%s", rec.Code, rec.Body.String())
	}
	if !strings.Contains(rec.Body.String(), `"text":"你好"`) {
		t.Fatalf("body = %s", rec.Body.String())
	}
	if len(*requests) != 1 {
		t.Fatalf("upstream calls = %d", len(*requests))
	}
	upstream := (*requests)[0]
	if upstream.URL.Path != "/v1/tools/asr" || upstream.Header.Get("Authorization") != "Bearer ds-key" {
		t.Fatalf("upstream = %s auth=%q", upstream.URL, upstream.Header.Get("Authorization"))
	}
	_, credits, _ := fixture.usage(t)
	if credits != 2 {
		t.Fatalf("billed credits = %v, want 2 for two measured seconds", credits)
	}
}

func TestDeepSeekRejectsUnsupportedAudioBeforeCharging(t *testing.T) {
	fixture, requests, _ := deepSeekFixture(t, 100)
	eightBit := testWAV(1, 0, 0)
	binary.LittleEndian.PutUint16(eightBit[34:36], 8)
	before := fixture.available(t)
	rec := fixture.transcribe(t, "audio.wav", eightBit, "")
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("status = %d, want 400", rec.Code)
	}
	if len(*requests) != 0 || fixture.available(t) != before {
		t.Fatalf("unsupported audio reached upstream or was charged")
	}
}

func TestDeepSeekRejectsLongRecordingBeforeCharging(t *testing.T) {
	fixture, requests, _ := deepSeekFixture(t, 1000)
	before := fixture.available(t)
	rec := fixture.transcribe(t, "audio.wav", testWAV(deepseekASRMaxSeconds+1, 0, 0), "")
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("status = %d, want 400", rec.Code)
	}
	if len(*requests) != 0 || fixture.available(t) != before {
		t.Fatalf("over-length recording reached upstream or was charged")
	}
}

func TestDeepSeekCapabilityReportsKeyPresenceWithoutStreaming(t *testing.T) {
	fixture, _, _ := deepSeekFixture(t, 10)
	req := httptest.NewRequest(http.MethodGet, "/api/audio/capabilities", nil)
	req = req.WithContext(context.WithValue(req.Context(), userCtxKey{}, fixture.user))
	rec := httptest.NewRecorder()
	audioCapabilitiesHandler(fixture.deps, rec, req)
	body := rec.Body.String()
	if !strings.Contains(body, `"provider":"deepseek"`) || !strings.Contains(body, `"enabled":true`) || !strings.Contains(body, `"streaming":false`) {
		t.Fatalf("capabilities = %s", body)
	}
	if strings.Contains(body, "ds-key") {
		t.Fatal("capabilities leaked the API key")
	}
}
