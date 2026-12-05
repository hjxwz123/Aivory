// Pure formatting helpers for work mode (kept apart from components so the
// component modules export components only).

const UNITS: Array<[Intl.RelativeTimeFormatUnit, number]> = [
  ['year', 365 * 24 * 3600],
  ['month', 30 * 24 * 3600],
  ['week', 7 * 24 * 3600],
  ['day', 24 * 3600],
  ['hour', 3600],
  ['minute', 60],
]

/** "3 分钟前" / "yesterday" style time, or "刚刚"-like for under a minute. */
export function relativeTime(iso: string, language: string, now = Date.now()): string {
  const time = Date.parse(iso)
  if (!Number.isFinite(time)) return ''
  const seconds = Math.round((time - now) / 1000)
  const format = new Intl.RelativeTimeFormat(language, { numeric: 'auto', style: 'short' })
  for (const [unit, size] of UNITS) {
    if (Math.abs(seconds) >= size) return format.format(Math.round(seconds / size), unit)
  }
  return format.format(0, 'second')
}

/** Short absolute time for compact rows: today → 14:05, this year → 12-03, else 2025-12-03. */
export function compactTime(iso: string, language: string, now = new Date()): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return ''
  if (date.toDateString() === now.toDateString()) return date.toLocaleTimeString(language, { hour: '2-digit', minute: '2-digit' })
  if (date.getFullYear() === now.getFullYear()) return date.toLocaleDateString(language, { month: 'numeric', day: 'numeric' })
  return date.toLocaleDateString(language, { year: 'numeric', month: 'numeric', day: 'numeric' })
}

/** Added and removed line counts of a unified patch (file headers excluded). */
export function patchStats(patch: string): { added: number; removed: number } {
  let added = 0
  let removed = 0
  let inHunk = false
  for (const line of patch.split('\n')) {
    if (line.startsWith('@@')) { inHunk = true; continue }
    if (line.startsWith('diff --git ')) { inHunk = false; continue }
    if (!inHunk) continue
    if (line.startsWith('+')) added++
    else if (line.startsWith('-')) removed++
  }
  return { added, removed }
}

export function formatDuration(ms: number): string {
  if (ms < 1000) return `${Math.max(0, Math.round(ms))}ms`
  const seconds = ms / 1000
  if (seconds < 60) return `${seconds < 10 ? seconds.toFixed(1) : Math.round(seconds)}s`
  const minutes = Math.floor(seconds / 60)
  return `${minutes}m ${Math.round(seconds - minutes * 60)}s`
}

export function fileName(path: string): string {
  const parts = path.split(/[\\/]/).filter(Boolean)
  return parts.at(-1) ?? path
}

/** Edited files of a turn, from the edit/write tool calls and their patches. */
export interface TurnFileChange {
  path: string
  tool: string
  added: number | null
  removed: number | null
  patch?: string
  failed: boolean
}

const EDIT_TOOLS = new Set(['edit', 'write', 'multiedit', 'multi_edit', 'apply_patch'])

export function isEditTool(name: string | undefined): boolean {
  return Boolean(name && EDIT_TOOLS.has(name))
}

export function argPath(args: string, summary?: string): string {
  try {
    const parsed = JSON.parse(args) as Record<string, unknown>
    for (const key of ['path', 'file_path', 'filePath', 'file']) {
      if (typeof parsed[key] === 'string' && parsed[key]) return parsed[key] as string
    }
  } catch { /* Partial or non-JSON arguments. */ }
  return summary ?? ''
}

/** generate_image called with action=edit changes an existing image rather than drawing a new one. */
export function isImageEdit(name: string, args: string): boolean {
  if (name !== 'generate_image') return false
  try {
    return (JSON.parse(args) as { action?: unknown } | null)?.action === 'edit'
  } catch {
    return false
  }
}

/** Rounded chips in the composer's left zone (folder, permission). */
export const COMPOSER_CHIP = 'inline-flex h-8 min-w-0 max-w-[13rem] shrink items-center gap-1.5 rounded-full px-2.5 text-[12.5px] font-medium interactive ' +
  'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)] disabled:pointer-events-none disabled:opacity-60'

const ATTACHED_FILES = /\n*<attached_files>\n([\s\S]*?)\n<\/attached_files>\s*$/

/** Lists files attached from the computer at the end of a message, for the agent. */
export function withAttachedFiles(text: string, files: readonly string[]): string {
  if (!files.length) return text
  const block = `<attached_files>\n${files.map((file) => `- ${file}`).join('\n')}\n</attached_files>`
  return text ? `${text}\n\n${block}` : block
}

/** The message text and the attached file paths (shown as chips). */
export function splitAttachedFiles(text: string): { text: string; files: string[] } {
  const match = ATTACHED_FILES.exec(text)
  if (!match) return { text, files: [] }
  return {
    text: text.slice(0, match.index),
    files: match[1].split('\n').map((line) => line.replace(/^- /, '').trim()).filter(Boolean),
  }
}

/** `@path` for a composer mention, quoted when the path contains spaces. */
export function mentionText(path: string): string {
  return /\s/.test(path) ? `@"${path}"` : `@${path}`
}

/**
 * An MCP tool's readable name: `mcp__team_docs_1a2b__search` → `search` (run
 * on this computer), or `mcp__fetch-doc_1a2b3c4d` → `fetch-doc` (relayed by
 * earlier versions, still in older transcripts).
 */
export function connectorToolName(name: string): string | null {
  const local = /^mcp__[A-Za-z0-9_]+?__(.+)$/.exec(name)
  if (local) return local[1]
  const match = /^mcp__(.+)_[0-9a-f]{8}$/.exec(name)
  return match ? match[1] : null
}

/** Splits a command line into the program and its arguments; quotes keep spaces. */
export function splitCommand(line: string): string[] {
  const parts: string[] = []
  for (const match of line.matchAll(/"([^"]*)"|'([^']*)'|(\S+)/g)) parts.push(match[1] ?? match[2] ?? match[3])
  return parts
}

/** One line about a preset: its model and tool permission, where it sets them. */
export function presetSummary(
  t: (key: string) => string,
  preset: { provider?: string; model?: string; permission?: string; thinkingLevel?: string },
  modelName: (provider: string, id: string) => string | undefined = () => undefined,
): string {
  return [
    preset.provider && preset.model ? modelName(preset.provider, preset.model) ?? preset.model : null,
    preset.thinkingLevel ? t(`session.thinkingLevels.${preset.thinkingLevel}`) : null,
    preset.permission ? t(`permissions.modes.${preset.permission}.label`) : null,
  ].filter(Boolean).join(' · ')
}
