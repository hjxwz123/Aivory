package store

import (
	"context"
	"database/sql"
	"errors"
	"time"
)

// Desktop devices mirror their local work-mode sessions so the web can show
// them. The agent never runs on the server: these rows are a display copy that
// the device overwrites, and deleting them never touches the device's files.

const (
	// MaxUserDevices bounds how many desktop installs one account can register.
	MaxUserDevices = 20
	// MaxDeviceSessions bounds the mirrored session index of one device.
	MaxDeviceSessions = 500
)

// ErrDeviceLimit is returned when registering one device too many.
var ErrDeviceLimit = errors.New("device_limit_reached")

type UserDevice struct {
	ID           string `json:"id"`
	Name         string `json:"name"`
	Platform     string `json:"platform"`
	AppVersion   string `json:"app_version"`
	CreatedAt    int64  `json:"created_at"`
	LastSeenAt   int64  `json:"last_seen_at"`
	SessionCount int    `json:"session_count"`
}

// DeviceSessionMeta is the sidebar row of a mirrored session.
type DeviceSessionMeta struct {
	ID           string `json:"id"`
	Title        string `json:"title"`
	Workspace    string `json:"workspace"`
	Scratch      bool   `json:"scratch"`
	Running      bool   `json:"running"`
	MessageCount int    `json:"message_count"`
	ModifiedAt   int64  `json:"modified_at"`
	HasView      bool   `json:"has_view"`
	ViewRev      int64  `json:"view_rev"`
	SyncedAt     int64  `json:"synced_at"`
}

// DeviceSession is a mirrored session with its stored transcript (JSON).
type DeviceSession struct {
	DeviceSessionMeta
	View string `json:"-"`
}

// EnsureDeviceSession makes a newly acknowledged task immediately readable,
// including with older clients that acknowledge before uploading their mirror.
// A mirror already uploaded by a newer client must never be overwritten.
func EnsureDeviceSession(ctx context.Context, db *sql.DB, userID, deviceID, id, title string) error {
	_, err := db.ExecContext(ctx, `INSERT INTO device_work_sessions(user_id,device_id,id,title,workspace,scratch,running,message_count,modified_at)
 VALUES(?,?,?,?,'',1,1,1,?) ON CONFLICT(user_id,device_id,id) DO NOTHING`, userID, deviceID, id, title, time.Now().UnixMilli())
	return err
}

// RegisterUserDevice creates or refreshes a device row. A new device beyond
// MaxUserDevices is refused; an existing one is always updated.
func RegisterUserDevice(ctx context.Context, db *sql.DB, userID, id, name, platform, appVersion string) (UserDevice, error) {
	now := time.Now().Unix()
	tx, err := db.BeginTx(ctx, nil)
	if err != nil {
		return UserDevice{}, err
	}
	defer func() { _ = tx.Rollback() }()
	var exists int
	if err := tx.QueryRowContext(ctx, `SELECT COUNT(*) FROM user_devices WHERE user_id=? AND id=?`, userID, id).Scan(&exists); err != nil {
		return UserDevice{}, err
	}
	if exists == 0 {
		var count int
		if err := tx.QueryRowContext(ctx, `SELECT COUNT(*) FROM user_devices WHERE user_id=?`, userID).Scan(&count); err != nil {
			return UserDevice{}, err
		}
		if count >= MaxUserDevices {
			return UserDevice{}, ErrDeviceLimit
		}
		if _, err := tx.ExecContext(ctx, `INSERT INTO user_devices(user_id,id,name,platform,app_version,created_at,last_seen_at) VALUES(?,?,?,?,?,?,?)`,
			userID, id, name, platform, appVersion, now, now); err != nil {
			return UserDevice{}, err
		}
	} else if _, err := tx.ExecContext(ctx, `UPDATE user_devices SET name=?, platform=?, app_version=?, last_seen_at=? WHERE user_id=? AND id=?`,
		name, platform, appVersion, now, userID, id); err != nil {
		return UserDevice{}, err
	}
	if err := tx.Commit(); err != nil {
		return UserDevice{}, err
	}
	return GetUserDevice(ctx, db, userID, id)
}

func scanUserDevice(row interface{ Scan(...any) error }) (UserDevice, error) {
	var d UserDevice
	err := row.Scan(&d.ID, &d.Name, &d.Platform, &d.AppVersion, &d.CreatedAt, &d.LastSeenAt, &d.SessionCount)
	return d, err
}

const userDeviceColumns = `d.id, d.name, d.platform, d.app_version, d.created_at, d.last_seen_at,
	(SELECT COUNT(*) FROM device_work_sessions s WHERE s.user_id=d.user_id AND s.device_id=d.id)`

func GetUserDevice(ctx context.Context, db *sql.DB, userID, id string) (UserDevice, error) {
	d, err := scanUserDevice(db.QueryRowContext(ctx, `SELECT `+userDeviceColumns+` FROM user_devices d WHERE d.user_id=? AND d.id=?`, userID, id))
	if errors.Is(err, sql.ErrNoRows) {
		return d, ErrNotFound
	}
	return d, err
}

func ListUserDevices(ctx context.Context, db *sql.DB, userID string) ([]UserDevice, error) {
	rows, err := db.QueryContext(ctx, `SELECT `+userDeviceColumns+` FROM user_devices d WHERE d.user_id=? ORDER BY d.last_seen_at DESC, d.id`, userID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	devices := []UserDevice{}
	for rows.Next() {
		d, err := scanUserDevice(rows)
		if err != nil {
			return nil, err
		}
		devices = append(devices, d)
	}
	return devices, rows.Err()
}

func TouchUserDevice(ctx context.Context, db *sql.DB, userID, id string) error {
	_, err := db.ExecContext(ctx, `UPDATE user_devices SET last_seen_at=? WHERE user_id=? AND id=?`, time.Now().Unix(), userID, id)
	return err
}

// DeleteUserDevice forgets a device and its mirrored sessions.
func DeleteUserDevice(ctx context.Context, db *sql.DB, userID, id string) error {
	tx, err := db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()
	if _, err := tx.ExecContext(ctx, `DELETE FROM device_work_sessions WHERE user_id=? AND device_id=?`, userID, id); err != nil {
		return err
	}
	result, err := tx.ExecContext(ctx, `DELETE FROM user_devices WHERE user_id=? AND id=?`, userID, id)
	if err != nil {
		return err
	}
	if n, _ := result.RowsAffected(); n == 0 {
		return ErrNotFound
	}
	return tx.Commit()
}

// ReplaceDeviceSessionIndex makes the mirrored index match the device's list:
// listed sessions get fresh metadata (their stored transcript is kept) and
// sessions the device no longer has are dropped.
func ReplaceDeviceSessionIndex(ctx context.Context, db *sql.DB, userID, deviceID string, sessions []DeviceSessionMeta) error {
	tx, err := db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()
	keep := make(map[string]bool, len(sessions))
	for _, s := range sessions {
		keep[s.ID] = true
		if err := upsertDeviceSessionMeta(ctx, tx, userID, deviceID, s); err != nil {
			return err
		}
	}
	rows, err := tx.QueryContext(ctx, `SELECT id FROM device_work_sessions WHERE user_id=? AND device_id=?`, userID, deviceID)
	if err != nil {
		return err
	}
	var stale []string
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			rows.Close()
			return err
		}
		if !keep[id] {
			stale = append(stale, id)
		}
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return err
	}
	for _, id := range stale {
		if _, err := tx.ExecContext(ctx, `DELETE FROM device_work_sessions WHERE user_id=? AND device_id=? AND id=?`, userID, deviceID, id); err != nil {
			return err
		}
	}
	return tx.Commit()
}

func upsertDeviceSessionMeta(ctx context.Context, ex execer, userID, deviceID string, s DeviceSessionMeta) error {
	_, err := ex.ExecContext(ctx, `
		INSERT INTO device_work_sessions(user_id,device_id,id,title,workspace,scratch,running,message_count,modified_at)
		VALUES(?,?,?,?,?,?,?,?,?)
		ON CONFLICT(user_id,device_id,id) DO UPDATE SET title=excluded.title, workspace=excluded.workspace,
			scratch=excluded.scratch, running=excluded.running, message_count=excluded.message_count, modified_at=excluded.modified_at`,
		userID, deviceID, s.ID, s.Title, s.Workspace, boolInt(s.Scratch), boolInt(s.Running), s.MessageCount, s.ModifiedAt)
	return err
}

// SaveDeviceSession stores one session's metadata and transcript and returns
// the new revision. A new session beyond MaxDeviceSessions is refused.
func SaveDeviceSession(ctx context.Context, db *sql.DB, userID, deviceID string, meta DeviceSessionMeta, view string) (int64, error) {
	tx, err := db.BeginTx(ctx, nil)
	if err != nil {
		return 0, err
	}
	defer func() { _ = tx.Rollback() }()
	var rev int64
	err = tx.QueryRowContext(ctx, `SELECT view_rev FROM device_work_sessions WHERE user_id=? AND device_id=? AND id=?`, userID, deviceID, meta.ID).Scan(&rev)
	if errors.Is(err, sql.ErrNoRows) {
		var count int
		if err := tx.QueryRowContext(ctx, `SELECT COUNT(*) FROM device_work_sessions WHERE user_id=? AND device_id=?`, userID, deviceID).Scan(&count); err != nil {
			return 0, err
		}
		if count >= MaxDeviceSessions {
			return 0, ErrDeviceSessionLimit
		}
	} else if err != nil {
		return 0, err
	}
	if err := upsertDeviceSessionMeta(ctx, tx, userID, deviceID, meta); err != nil {
		return 0, err
	}
	rev++
	if _, err := tx.ExecContext(ctx, `UPDATE device_work_sessions SET view=?, view_rev=?, synced_at=? WHERE user_id=? AND device_id=? AND id=?`,
		view, rev, time.Now().Unix(), userID, deviceID, meta.ID); err != nil {
		return 0, err
	}
	return rev, tx.Commit()
}

// ErrDeviceSessionLimit is returned when a device mirrors too many sessions.
var ErrDeviceSessionLimit = errors.New("device_session_limit_reached")

func DeleteDeviceSession(ctx context.Context, db *sql.DB, userID, deviceID, id string) error {
	_, err := db.ExecContext(ctx, `DELETE FROM device_work_sessions WHERE user_id=? AND device_id=? AND id=?`, userID, deviceID, id)
	return err
}

const deviceSessionMetaColumns = `id, title, workspace, scratch, running, message_count, modified_at, view <> '', view_rev, synced_at`

func scanDeviceSessionMeta(row interface{ Scan(...any) error }, extra ...any) (DeviceSessionMeta, error) {
	var m DeviceSessionMeta
	var scratch, running int
	var hasView bool
	dest := append([]any{&m.ID, &m.Title, &m.Workspace, &scratch, &running, &m.MessageCount, &m.ModifiedAt, &hasView, &m.ViewRev, &m.SyncedAt}, extra...)
	if err := row.Scan(dest...); err != nil {
		return m, err
	}
	m.Scratch, m.Running, m.HasView = scratch != 0, running != 0, hasView
	return m, nil
}

func ListDeviceSessions(ctx context.Context, db *sql.DB, userID, deviceID string) ([]DeviceSessionMeta, error) {
	rows, err := db.QueryContext(ctx, `SELECT `+deviceSessionMetaColumns+` FROM device_work_sessions
		WHERE user_id=? AND device_id=? ORDER BY modified_at DESC, id LIMIT ?`, userID, deviceID, MaxDeviceSessions)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	sessions := []DeviceSessionMeta{}
	for rows.Next() {
		m, err := scanDeviceSessionMeta(rows)
		if err != nil {
			return nil, err
		}
		sessions = append(sessions, m)
	}
	return sessions, rows.Err()
}

func GetDeviceSession(ctx context.Context, db *sql.DB, userID, deviceID, id string) (DeviceSession, error) {
	var s DeviceSession
	meta, err := scanDeviceSessionMeta(db.QueryRowContext(ctx, `SELECT `+deviceSessionMetaColumns+`, view FROM device_work_sessions
		WHERE user_id=? AND device_id=? AND id=?`, userID, deviceID, id), &s.View)
	if errors.Is(err, sql.ErrNoRows) {
		return s, ErrNotFound
	}
	s.DeviceSessionMeta = meta
	return s, err
}
