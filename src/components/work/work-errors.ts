import { AgentError } from '@/lib/desktop-agent'

const TRANSLATED = new Set([
  'workspace_not_allowed', 'cwd_missing', 'session_busy', 'session_not_found', 'model_not_found',
  'host_exited', 'host_timeout', 'unavailable', 'provider_exists',
])

/** A readable message for a failed work-mode request. */
export function workErrorMessage(t: (key: string) => string, error: unknown): string {
  if (error instanceof AgentError) {
    if (TRANSLATED.has(error.code)) return t(`errors.${error.code}`)
    // Validation messages from the host name the offending field.
    if (error.code === 'invalid_input' && error.message) return `${t('errors.invalid_input')}: ${error.message}`
  }
  return error instanceof Error && error.message ? error.message : t('errors.generic')
}
