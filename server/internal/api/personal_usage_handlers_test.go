package api

import (
	"encoding/json"
	"net/http"
	"testing"

	"aivory/server/internal/store"
)

func TestGroupCheckinPermissionHidesAndRefusesCheckin(t *testing.T) {
	d := newAuthSecurityDeps(t, "group-checkin.db")
	ctx := t.Context()
	user, err := store.CreateUser(ctx, d.DB, "member@example.test", "Member", "hash")
	if err != nil {
		t.Fatal(err)
	}
	if err := store.SetSetting(d.DB, store.DailyCheckinKey, store.DailyCheckinConfig{Enabled: true, Mode: "fixed", Pool: "permanent", Fixed: 3}); err != nil {
		t.Fatal(err)
	}
	token := issueBoundTestAccessToken(t, d.DB, d.Auth, user)
	mx := newMux()
	mx.handle(http.MethodGet, "/api/me/usage/daily", requireAuth(d, meDailyUsageHandler))
	mx.handle(http.MethodPost, "/api/me/checkin", requireAuth(d, claimDailyCheckinHandler))
	setAllowed := func(allowed string) {
		t.Helper()
		if _, err := d.DB.Exec(`UPDATE user_groups SET permissions=? WHERE id=?`, `{"allow_checkin":`+allowed+`}`, user.GroupID); err != nil {
			t.Fatal(err)
		}
	}
	usage := func() (out struct {
		Enabled bool                `json:"checkin_enabled"`
		First   string              `json:"first_checkin_date"`
		Claim   *store.DailyCheckin `json:"checkin"`
		Credits struct {
			Permanent float64 `json:"permanent"`
		} `json:"credits"`
	}) {
		t.Helper()
		rec := auditEvidenceRequest(mx, http.MethodGet, "/api/me/usage/daily", token, "")
		if rec.Code != http.StatusOK || json.Unmarshal(rec.Body.Bytes(), &out) != nil {
			t.Fatalf("usage: %d %s", rec.Code, rec.Body.String())
		}
		return out
	}

	setAllowed("false")
	if got := usage(); got.Enabled {
		t.Fatalf("check-in offered to a disallowed group: %+v", got)
	}
	if rec := auditEvidenceRequest(mx, http.MethodPost, "/api/me/checkin", token, ""); rec.Code != http.StatusConflict {
		t.Fatalf("disallowed claim: %d %s", rec.Code, rec.Body.String())
	}
	if balance, err := store.PermanentCredits(ctx, d.DB, user.ID); err != nil || balance != 0 {
		t.Fatalf("disallowed claim paid %v, err=%v", balance, err)
	}

	setAllowed("true")
	if rec := auditEvidenceRequest(mx, http.MethodPost, "/api/me/checkin", token, ""); rec.Code != http.StatusOK {
		t.Fatalf("allowed claim: %d %s", rec.Code, rec.Body.String())
	}
	if got := usage(); !got.Enabled || got.Claim == nil || got.First == "" {
		t.Fatalf("allowed usage: %+v", got)
	}

	// Past claims would otherwise keep the calendar on screen.
	setAllowed("false")
	if got := usage(); got.Enabled || got.Claim != nil || got.First != "" || got.Credits.Permanent != 3 {
		t.Fatalf("usage after withdrawal: %+v", got)
	}
}
