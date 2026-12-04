import type { WorkModelThinkingLevel } from '@/api/work-models'

export const GEMINI_BASE_URL = 'https://generativelanguage.googleapis.com/v1beta'

export function geminiThinkingLevels(id: string): WorkModelThinkingLevel[] {
  if (/gemini-3-pro/i.test(id)) return ['low', 'high']
  if (/gemini-3\.1-flash-lite-image/i.test(id)) return ['minimal', 'high']
  if (/gemini-4-(?:neon|hydrogen)/i.test(id)) return ['low', 'medium', 'high', 'xhigh']
  if (/gemini-(?:3\.\d+-pro|3\.8-flash|[4-9])/i.test(id)) return ['low', 'medium', 'high']
  if (/gemini-2\.5-pro/i.test(id)) return ['minimal', 'low', 'medium', 'high']
  if (/gemini-2\.5/i.test(id)) return ['off', 'minimal', 'low', 'medium', 'high']
  return ['minimal', 'low', 'medium', 'high']
}
