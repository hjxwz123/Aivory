package store

import (
	"context"
	"database/sql"
)

// WorkspaceMemberGroupLimits names the space member switches that the member's
// site user group already turns off. A space admin can store either value for
// them, but the operation stays refused while the group denies it, so the
// permission dialog shows them as off and says why.
//
// Each entry mirrors the group check its endpoint enforces; a switch with no
// group counterpart (projects, private conversations, MCP registration) is
// never listed.
func WorkspaceMemberGroupLimits(p UserGroupPermissions) []string {
	limits := []string{}
	if !p.AllowPrompts {
		limits = append(limits, "can_use_prompts", "can_create_prompts")
	}
	if !p.AllowSkills {
		limits = append(limits, "can_use_skills", "can_create_skills")
	}
	if p.Tools.Mode == ResourceAccessNone {
		limits = append(limits, "can_use_mcp")
	}
	if !p.AllowAiPPT {
		limits = append(limits, "can_use_ai_ppt")
	}
	if !p.AllowKnowledgeBases {
		limits = append(limits, "can_create_kb", "can_add_kb_files", "can_delete_kb_content")
	} else if !p.AllowFileUpload {
		limits = append(limits, "can_add_kb_files")
	}
	if !p.AllowConversationDeletion {
		limits = append(limits, "can_delete_conversations")
	}
	if !p.AllowMessageEditing {
		limits = append(limits, "can_edit_messages")
	}
	return limits
}

// AttachWorkspaceMemberGroupLimits fills GroupLimits from each member's current
// user group. Site administrators are not bound by groups and get none. A
// member whose group cannot be read keeps an empty list rather than failing
// the whole roster: the endpoints still enforce the group either way.
func AttachWorkspaceMemberGroupLimits(ctx context.Context, db *sql.DB, members []WorkspaceMember) {
	for i := range members {
		state, err := UserGroupPermissionStateForUser(ctx, db, members[i].UserID)
		if err != nil {
			continue
		}
		members[i].GroupLimits = WorkspaceMemberGroupLimits(state.Permissions)
	}
}
