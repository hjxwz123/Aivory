import { AgentError } from '@/lib/desktop-agent'

const TRANSLATED = new Set([
  'workspace_not_allowed', 'cwd_missing', 'session_busy', 'session_limit', 'session_not_found', 'model_not_found',
  'host_exited', 'host_timeout', 'unavailable', 'provider_exists',
  'message_not_found', 'retry_unavailable', 'approval_expired', 'agent_busy', 'login_busy', 'invalid_images', 'terminal_limit', 'terminal_runtime_unavailable',
  'terminal_not_found', 'state_changed', 'operation_in_progress', 'index_locked', 'too_many_changes',
  'branch_exists', 'invalid_branch', 'invalid_message', 'dirty_worktree', 'branch_in_use', 'busy', 'nothing_staged',
  'compaction_failed', 'open_failed', 'checkpoint_missing', 'checkpoint_failed', 'checkpoint_conflict', 'git_unavailable', 'too_many_files',
  'nothing_to_copy', 'nothing_to_hand_off', 'preset_not_found',
])

/** A readable message for a failed work-mode request. */
export function workErrorMessage(t: (key: string) => string, error: unknown): string {
  if (error instanceof AgentError) {
    if (error.code === 'checkpoint_conflict' && error.message) return `${t('errors.checkpoint_conflict')}\n${error.message}`
    if (TRANSLATED.has(error.code)) return t(`errors.${error.code}`)
    // Validation messages from the host name the offending field.
    if (error.code === 'invalid_input' && error.message) return `${t('errors.invalid_input')}: ${error.message}`
    // The model's own error, after what failed.
    if (error.code === 'handoff_failed') return error.message ? `${t('errors.handoff_failed')}: ${error.message}` : t('errors.handoff_failed')
  }
  return error instanceof Error && error.message ? error.message : t('errors.generic')
}

export function workLibraryErrorKey(error: unknown) {
  if (error instanceof AgentError) {
    switch (error.code) {
      case 'mcp_exists':
      case 'skill_exists': return 'library.exists'
      case 'invalid_skill': return 'library.invalidSkill'
      case 'invalid_mcp_file': return 'library.invalidMcp'
      case 'market_unreachable': return 'library.marketUnreachable'
      case 'market_denied': return 'library.marketDenied'
      case 'market_too_large': return 'library.marketTooLarge'
      case 'market_failed':
      case 'not_found': return 'library.marketFailed'
      case 'registry_unreachable': return 'library.registryUnreachable'
      case 'registry_failed':
      case 'registry_no_remote': return 'library.registryFailed'
      case 'values_required': return 'library.valuesRequired'
    }
  }
  return 'library.failed'
}
