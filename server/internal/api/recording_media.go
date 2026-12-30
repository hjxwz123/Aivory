package api

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"

	"aivory/server/internal/fileguard"
	"aivory/server/internal/store"
)

var recordingTypes = map[string]string{
	"mp3": "audio/mpeg", "m4a": "audio/mp4", "wav": "audio/wav", "aac": "audio/aac", "ogg": "audio/ogg", "oga": "audio/ogg", "opus": "audio/ogg", "flac": "audio/flac", "webm": "audio/webm", "amr": "audio/amr", "wma": "audio/x-ms-wma", "aiff": "audio/aiff", "aif": "audio/aiff",
}
var mediaSlots = make(chan struct{}, 3)

const recordingDemuxers = "wav,mp3,ogg,flac,aac,mov,matroska,webm,amr,aiff,asf"

func recordingDecoder(ctx context.Context, path string, out ...string) *exec.Cmd {
	args := []string{"-nostdin", "-v", "error", "-threads", "1", "-protocol_whitelist", "file,pipe", "-format_whitelist", recordingDemuxers, "-i", path, "-map", "0:a:0", "-vn", "-sn", "-dn", "-map_metadata", "-1", "-af", "asetpts=N/SR/TB", "-ac", "1"}
	return exec.CommandContext(ctx, "ffmpeg", append(args, out...)...)
}

var errRecordingTooLong = errors.New("recording_too_long")
var errRecordingInvalid = errors.New("recording_invalid")

// Decode a bounded number of samples rather than trusting a browser or container
// duration. Counting PCM in a sink keeps even several-hour recordings off heap.
func inspectRecording(ctx context.Context, path string, minutes int) (int64, string, error) {
	ctx, cancel := context.WithTimeout(ctx, 5*time.Minute)
	defer cancel()
	select {
	case mediaSlots <- struct{}{}:
		defer func() { <-mediaSlots }()
	case <-ctx.Done():
		return 0, "", ctx.Err()
	}
	limit := minutes * 60
	cmd := recordingDecoder(ctx, path, "-ar", "16000", "-t", strconv.Itoa(limit+1), "-f", "s16le", "pipe:1")
	pcm := audioSampleCounter{limit: int64(limit+2) * 32000}
	cmd.Stdout = &pcm
	err := cmd.Run()
	if pcm.bytes > int64(limit)*32000 {
		return 0, "", errRecordingTooLong
	}
	if err != nil || pcm.bytes == 0 {
		return 0, "", errRecordingInvalid
	}
	format := "convert"
	// Native mono source files can be served without any lossy conversion.
	probe := exec.CommandContext(ctx, "ffprobe", "-v", "error", "-protocol_whitelist", "file,pipe", "-format_whitelist", recordingDemuxers, "-select_streams", "a:0", "-show_entries", "stream=channels,codec_name:format=format_name", "-of", "json", path)
	var meta struct {
		Streams []struct {
			Channels int
			Codec    string `json:"codec_name"`
		}
		Format struct {
			Name string `json:"format_name"`
		}
	}
	if data, e := probe.Output(); e == nil && json.Unmarshal(data, &meta) == nil && len(meta.Streams) == 1 && meta.Streams[0].Channels == 1 {
		if meta.Format.Name == "mp3" && meta.Streams[0].Codec == "mp3" {
			format = "mp3"
		}
		if meta.Format.Name == "wav" && meta.Streams[0].Codec == "pcm_s16le" {
			format = "wav"
		}
	}
	return (pcm.bytes + 31) / 32, format, nil
}

func recordingSourceName(format string) string {
	if format == "wav" {
		return "audio.wav"
	}
	return "audio.mp3"
}

// Prepare the mono MP3 before submitting, so a provider's HEAD/GET is not
// stalled by minutes of transcoding. The cache is optional: another instance
// or a restarted process can recreate it from the original. Each reader has
// its own seek position. Keep the number of temporary files bounded.
var preparedRecordings = struct {
	sync.Mutex
	files map[string]*os.File
}{files: make(map[string]*os.File)}

func discardPreparedRecording(ticket string) {
	preparedRecordings.Lock()
	fp := preparedRecordings.files[ticket]
	delete(preparedRecordings.files, ticket)
	preparedRecordings.Unlock()
	if fp != nil {
		fp.Close()
		_ = os.Remove(fp.Name())
	}
}

func convertedRecording(ctx context.Context, full, ticket string) (io.ReadSeeker, func(), error) {
	noop := func() {}
	preparedRecordings.Lock()
	fp := preparedRecordings.files[ticket]
	if fp != nil {
		stat, err := fp.Stat()
		preparedRecordings.Unlock()
		if err != nil {
			return nil, noop, err
		}
		return io.NewSectionReader(fp, 0, stat.Size()), noop, nil
	}
	preparedRecordings.Unlock()
	ctx, cancel := context.WithTimeout(ctx, 5*time.Minute)
	defer cancel()
	select {
	case mediaSlots <- struct{}{}:
		defer func() { <-mediaSlots }()
	case <-ctx.Done():
		return nil, noop, ctx.Err()
	}
	fp, err := os.CreateTemp("", "aivory-rec-*.mp3")
	if err != nil {
		return nil, noop, err
	}
	// Unlink immediately where supported. On process exit the kernel releases
	// the bytes. Platforms requiring a closed handle get a second removal below.
	unlinked := os.Remove(fp.Name()) == nil
	closeFile := func() {
		fp.Close()
		if !unlinked {
			_ = os.Remove(fp.Name())
		}
	}
	cmd := recordingDecoder(ctx, full, "-ar", "16000", "-t", "43201", "-b:a", "48k", "-f", "mp3", "pipe:1")
	cmd.Stdout = fp
	if err = cmd.Run(); err != nil {
		closeFile()
		return nil, noop, err
	}
	stat, err := fp.Stat()
	if err != nil || stat.Size() == 0 {
		closeFile()
		return nil, noop, errRecordingInvalid
	}
	preparedRecordings.Lock()
	defer preparedRecordings.Unlock()
	if len(preparedRecordings.files) < 8 && preparedRecordings.files[ticket] == nil {
		preparedRecordings.files[ticket] = fp
		time.AfterFunc(15*time.Minute, func() { discardPreparedRecording(ticket) })
		closeFile = noop
	}
	return io.NewSectionReader(fp, 0, stat.Size()), closeFile, nil
}

func prepareRecordingSource(ctx context.Context, d Deps, j store.RecordingJob) error {
	var path string
	if err := d.DB.QueryRowContext(ctx, `SELECT storage_path FROM files WHERE id=?`, j.FileID).Scan(&path); err != nil {
		return err
	}
	full, err := fileguard.ResolveExisting(path, d.Config.UploadDir)
	if err != nil {
		return err
	}
	_, release, err := convertedRecording(ctx, full, j.Ticket)
	release()
	return err
}

// Authorize only the current attempt. The URL has no user/session credentials
// and stops working as soon as the job completes, is cancelled or is deleted.
func recordingSourceHandler(d Deps, w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "private, no-store")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	ticket := r.URL.Query().Get("ticket")
	id := pathParam(r, "id")
	var path, format, userID string
	load := func() bool {
		err := d.DB.QueryRowContext(r.Context(), `SELECT f.storage_path,j.source_format,f.user_id FROM recording_jobs j JOIN files f ON f.id=j.file_id WHERE j.file_id=? AND j.ticket=? AND j.deadline>?`, id, ticket, time.Now().Unix()).Scan(&path, &format, &userID)
		return err == nil && recordingAllowed(r.Context(), d, userID, id)
	}
	if len(ticket) != 48 || !load() || pathParam(r, "name") != recordingSourceName(format) {
		writeError(w, 404, errNotFound)
		return
	}
	full, err := fileguard.ResolveExisting(path, d.Config.UploadDir)
	if err != nil {
		writeError(w, 404, errNotFound)
		return
	}
	var reader io.ReadSeeker
	if format == "convert" {
		var release func()
		reader, release, err = convertedRecording(r.Context(), full, ticket)
		defer release()
		if err != nil || !load() {
			writeError(w, 404, errNotFound)
			return
		}
	} else {
		fp, openErr := os.Open(full)
		if openErr != nil {
			writeError(w, 404, errNotFound)
			return
		}
		defer fp.Close()
		reader = fp
	}
	if format == "wav" {
		w.Header().Set("Content-Type", "audio/wav")
	} else {
		w.Header().Set("Content-Type", "audio/mpeg")
	}
	http.ServeContent(w, r, recordingSourceName(format), time.Time{}, reader)
}

func recordingAllowed(ctx context.Context, d Deps, uid, fileID string) bool {
	if !settingBoolDefault(d, "recording_enabled", false) {
		return false
	}
	p, err := store.UserGroupPermissionStateForUser(ctx, d.DB, uid)
	if err != nil || !p.Permissions.AllowVoiceTranscription || !p.Permissions.AllowFileUpload {
		return false
	}
	f, err := store.GetFile(ctx, d.DB, fileID, uid)
	if err != nil || f.ConversationID == "" || !store.CanManageRecording(ctx, d.DB, uid, fileID) {
		return false
	}
	c, err := store.GetConversation(ctx, d.DB, f.ConversationID, uid)
	return err == nil && (c.WorkspaceID == "" || enforceWorkspaceFileUploadPolicy(ctx, d.DB, c.WorkspaceID) == nil)
}

func prepareRecording(d Deps, w http.ResponseWriter, r *http.Request, path string, minutes int, s *store.RecordingSpec) bool {
	ms, format, err := inspectRecording(r.Context(), path, minutes)
	if err != nil {
		_ = os.Remove(path)
		if errors.Is(err, errRecordingTooLong) {
			writeError(w, 400, fmt.Errorf("recording_too_long:%d", minutes))
		} else {
			writeError(w, 400, errRecordingInvalid)
		}
		return false
	}
	s.DurationMS, s.Format = ms, format
	return true
}

func recordingExtension(name string) string {
	return strings.TrimPrefix(strings.ToLower(filepath.Ext(name)), ".")
}
