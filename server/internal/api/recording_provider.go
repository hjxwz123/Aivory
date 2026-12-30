package api

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"sort"
	"strings"
	"time"

	"aivory/server/internal/netsafe"
	"aivory/server/internal/store"
	"github.com/google/uuid"
)

var recordingHTTP = func() *http.Client {
	c := netsafe.SafeClient(60 * time.Second)
	// Never forward provider headers across a redirect.
	c.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
	return c
}()
var recordingResults = netsafe.SafeClient(60 * time.Second)

type recognition struct {
	taskID, text string
	pending      bool
}

var errRecordingFailed = errors.New("recording_failed")

// Keep result download URLs, credentials and upstream error bodies out of logs,
// user responses and task storage.
func recordingRequest(ctx context.Context, client *http.Client, endpoint string, body any, headers map[string]string) (http.Header, []byte, error) {
	method := http.MethodGet
	var reader io.Reader
	if body != nil {
		raw, err := json.Marshal(body)
		if err != nil {
			return nil, nil, errRecordingFailed
		}
		method = http.MethodPost
		reader = bytes.NewReader(raw)
	}
	req, err := http.NewRequestWithContext(ctx, method, endpoint, reader)
	if err != nil {
		return nil, nil, errRecordingFailed
	}
	for k, v := range headers {
		req.Header.Set(k, v)
	}
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	resp, err := client.Do(req)
	if err != nil {
		return nil, nil, errors.New("recording upstream unavailable")
	}
	defer resp.Body.Close()
	if resp.StatusCode == 429 || resp.StatusCode >= 500 {
		return nil, nil, errors.New("recording upstream busy")
	}
	if resp.StatusCode/100 != 2 {
		return nil, nil, errRecordingFailed
	}
	const maxResult = 64 << 20
	data, err := io.ReadAll(io.LimitReader(resp.Body, maxResult+1))
	if err != nil || len(data) > maxResult {
		return nil, nil, errRecordingFailed
	}
	return resp.Header, data, nil
}

type recordingLine struct {
	start         int64
	speaker, text string
}

func speakerLabel(v any) string {
	switch id := v.(type) {
	case string:
		return strings.TrimSpace(id)
	case float64:
		return fmt.Sprint(id)
	}
	return ""
}

func renderTranscript(lines []recordingLine, fallback string) string {
	sort.SliceStable(lines, func(i, j int) bool { return lines[i].start < lines[j].start })
	speakers := map[string]int{}
	var text strings.Builder
	for _, line := range lines {
		words := strings.TrimSpace(line.text)
		if words == "" {
			continue
		}
		t := max(line.start/1000, 0)
		fmt.Fprintf(&text, "[%02d:%02d:%02d] ", t/3600, t/60%60, t%60)
		if line.speaker != "" {
			if speakers[line.speaker] == 0 {
				speakers[line.speaker] = len(speakers) + 1
			}
			fmt.Fprintf(&text, "说话人 %d：", speakers[line.speaker])
		}
		text.WriteString(words)
		text.WriteByte('\n')
	}
	result := text.String()
	if result == "" {
		result = fallback
	}
	return strings.TrimSpace(strings.ReplaceAll(result, "\x00", ""))
}

func requestDoubaoRecording(ctx context.Context, job store.RecordingJob, key, source string) (recognition, error) {
	const base = "https://openspeech.bytedance.com/api/v3/auc/bigmodel/"
	endpoint := base + "query"
	id := job.TaskID
	headers := map[string]string{"X-Api-Key": key, "X-Api-Resource-Id": job.Model}
	body := map[string]any{}
	if id == "" {
		endpoint = base + "submit"
		id = uuid.NewSHA1(uuid.NameSpaceURL, []byte(job.Ticket)).String()
		headers["X-Api-Sequence"] = "-1"
		params := map[string]any{"model_name": "bigmodel", "show_utterances": true, "enable_speaker_info": job.Speakers}
		if job.Speakers {
			params["ssd_version"] = "300"
		}
		body["user"] = map[string]string{"uid": job.FileID}
		body["audio"] = map[string]any{"url": source, "format": job.Format, "channel": 1}
		body["request"] = params
	}
	headers["X-Api-Request-Id"] = id
	h, data, err := recordingRequest(ctx, recordingHTTP, endpoint, body, headers)
	if err != nil {
		return recognition{}, err
	}
	switch h.Get("X-Api-Status-Code") {
	case "20000001", "20000002":
		return recognition{taskID: id, pending: true}, nil
	case "20000000":
	case "55000031", "55000000":
		return recognition{}, errors.New("recording upstream busy")
	default:
		return recognition{}, errRecordingFailed
	}
	if job.TaskID == "" {
		if returned := h.Get("X-Api-Request-Id"); returned != "" {
			id = returned
		}
		return recognition{taskID: id, pending: true}, nil
	}
	var resp struct {
		Result struct {
			Text       string `json:"text"`
			Utterances []struct {
				Start     int64  `json:"start_time"`
				Text      string `json:"text"`
				Additions struct {
					Speaker any `json:"speaker"`
				} `json:"additions"`
			} `json:"utterances"`
		} `json:"result"`
	}
	if json.Unmarshal(data, &resp) != nil {
		return recognition{}, errRecordingFailed
	}
	lines := make([]recordingLine, 0, len(resp.Result.Utterances))
	for _, sentence := range resp.Result.Utterances {
		lines = append(lines, recordingLine{sentence.Start, speakerLabel(sentence.Additions.Speaker), sentence.Text})
	}
	return recognition{text: renderTranscript(lines, resp.Result.Text)}, nil
}

func requestQwenRecording(ctx context.Context, job store.RecordingJob, key, source string) (recognition, error) {
	base := "https://cn-beijing.maas.qianwenaiapi.com/api/v1/"
	if job.Region == "ap-southeast-1" {
		base = "https://ap-southeast-1.maas.qianwenaiapi.com/api/v1/"
	}
	endpoint := base + "tasks/" + url.PathEscape(job.TaskID)
	headers := map[string]string{"Authorization": "Bearer " + key}
	var body any
	if job.TaskID == "" {
		endpoint = base + "services/audio/asr/transcription"
		headers["X-DashScope-Async"] = "enable"
		params := map[string]any{}
		if job.Speakers && job.Model == qwen31 {
			params["diarization_enabled"] = true
		}
		body = map[string]any{"model": job.Model, "input": map[string]any{"file_urls": []string{source}}, "parameters": params}
	}
	_, data, err := recordingRequest(ctx, recordingHTTP, endpoint, body, headers)
	if err != nil {
		return recognition{}, err
	}
	var reply struct {
		Output struct {
			Task    string `json:"task_id"`
			Status  string `json:"task_status"`
			Results []struct {
				Status string `json:"subtask_status"`
				URL    string `json:"transcription_url"`
			} `json:"results"`
		} `json:"output"`
	}
	if json.Unmarshal(data, &reply) != nil {
		return recognition{}, errRecordingFailed
	}
	out := reply.Output
	switch out.Status {
	case "PENDING", "RUNNING":
		id := job.TaskID
		if id == "" {
			id = out.Task
		}
		if id == "" {
			return recognition{}, errRecordingFailed
		}
		return recognition{pending: true, taskID: id}, nil
	case "SUCCEEDED":
	default:
		return recognition{}, errRecordingFailed
	}
	if len(out.Results) != 1 || out.Results[0].Status != "SUCCEEDED" {
		return recognition{}, errRecordingFailed
	}
	link, err := url.Parse(out.Results[0].URL)
	if err != nil || link.Scheme != "https" || link.User != nil || link.Host == "" {
		return recognition{}, errRecordingFailed
	}
	_, data, err = recordingRequest(ctx, recordingResults, link.String(), nil, nil)
	if err != nil {
		return recognition{}, err
	}
	var result struct {
		Transcripts []struct {
			Text      string `json:"text"`
			Sentences []struct {
				Start   int64  `json:"begin_time"`
				Speaker any    `json:"speaker_id"`
				Text    string `json:"text"`
			} `json:"sentences"`
		} `json:"transcripts"`
	}
	if json.Unmarshal(data, &result) != nil {
		return recognition{}, errRecordingFailed
	}
	var lines []recordingLine
	var paragraphs []string
	for _, track := range result.Transcripts {
		paragraphs = append(paragraphs, track.Text)
		for _, sentence := range track.Sentences {
			lines = append(lines, recordingLine{sentence.Start, speakerLabel(sentence.Speaker), sentence.Text})
		}
	}
	return recognition{text: renderTranscript(lines, strings.Join(paragraphs, "\n"))}, nil
}
