package api

import (
	"encoding/json"
	"net/url"
	"strings"

	"aivory/server/internal/store"
)

const (
	seedASR = "volc.seedasr.auc"
	bigASR  = "volc.bigasr.auc"
	qwen31  = "qwen-audio-3.1-asr-flash-filetrans"
	qwen30  = "qwen-audio-3.0-asr-flash-filetrans"
)

type recordingModel struct {
	limitKey   string
	maxMinutes int
	maxBytes   int64
}

var recordingModels = map[string]recordingModel{
	seedASR: {"recording_seed_minutes", 300, 512 << 20},
	bigASR:  {"recording_big_minutes", 300, 512 << 20},
	qwen31:  {"recording_qwen31_minutes", 720, 2 << 30},
	qwen30:  {"recording_qwen30_minutes", 720, 2 << 30},
}

func recordingKey(d Deps, model string) string {
	if model == seedASR || model == bigASR {
		return strings.TrimSpace(settingString(d, "recording_volc_api_key", ""))
	}
	return strings.TrimSpace(settingString(d, "recording_qwen_api_key", ""))
}

func validRecordingOrigin(s string) bool {
	u, err := url.Parse(s)
	return err == nil && u.Scheme == "https" && u.Hostname() != "" && u.User == nil && u.RawQuery == "" && u.Fragment == "" && (u.Path == "" || u.Path == "/")
}

func recordingConfig(d Deps) (store.RecordingSpec, int, int64, bool) {
	s := store.RecordingSpec{Model: settingString(d, "recording_model", seedASR), Region: settingString(d, "recording_region", "cn-beijing")}
	s.Speakers = settingBoolDefault(d, "recording_speakers", true) && s.Model != qwen30
	model, ok := recordingModels[s.Model]
	if !ok {
		return s, 0, 0, false
	}
	minutes := settingPositiveInt(d, model.limitKey)
	if minutes <= 0 || minutes > model.maxMinutes {
		minutes = model.maxMinutes
	}
	enabled := settingBoolDefault(d, "recording_enabled", false) && recordingKey(d, s.Model) != "" && validRecordingOrigin(settingString(d, "recording_public_url", ""))
	return s, minutes, min(model.maxBytes, uploadLimitBytes(d, "audio")), enabled
}

// All provider hosts are fixed. The separate public origin is only used for
// short-lived source URLs, never for requests carrying a provider credential.
func validateRecordingSettings(d Deps, patch map[string]json.RawMessage) error {
	read := func(key, def string) string {
		v := settingString(d, key, def)
		var next string
		if raw, ok := patch[key]; ok && json.Unmarshal(raw, &next) == nil && next != "••••••" {
			v = next
		}
		return strings.TrimSpace(v)
	}
	enabled := settingBoolDefault(d, "recording_enabled", false)
	for key, raw := range patch {
		switch key {
		case "recording_enabled", "recording_speakers":
			var v bool
			if string(raw) == "null" || json.Unmarshal(raw, &v) != nil {
				return errInvalidInput
			}
			if key == "recording_enabled" {
				enabled = v
			}
		case "recording_volc_api_key", "recording_qwen_api_key", "recording_public_url", "recording_model", "recording_region":
			var v string
			if json.Unmarshal(raw, &v) != nil || strings.ContainsAny(v, "\r\n") || v != strings.TrimSpace(v) {
				return errInvalidInput
			}
		default:
			for _, model := range recordingModels {
				if key == model.limitKey {
					var n int
					if json.Unmarshal(raw, &n) != nil || n < 1 || n > model.maxMinutes {
						return errInvalidInput
					}
				}
			}
		}
	}
	model := read("recording_model", seedASR)
	region := read("recording_region", "cn-beijing")
	origin := read("recording_public_url", "")
	if _, ok := recordingModels[model]; !ok || region != "cn-beijing" && region != "ap-southeast-1" || origin != "" && !validRecordingOrigin(origin) {
		return errInvalidInput
	}
	key := "recording_qwen_api_key"
	if model == seedASR || model == bigASR {
		key = "recording_volc_api_key"
	}
	if enabled && (origin == "" || read(key, "") == "") {
		return errInvalidInput
	}
	return nil
}
