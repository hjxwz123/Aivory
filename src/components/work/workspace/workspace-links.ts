/** File destinations in a reply use the original href, before browser URL resolution. */
export function isWorkspaceFileLink(href: string): boolean {
  const target = href.trim().split(/[?#]/, 1)[0]
  if (!target || target.startsWith('//') || target.startsWith('\\')) return false
  if (/^file:/i.test(target) || /^[a-z]:(?:[/\\]|%5c|%2f)/i.test(target)) return true
  if (!/^[a-z][\w+.-]*:/i.test(target)) return true
  // A line reference such as README.md:12 otherwise looks like a URL scheme.
  return /^[^:/]+\.[^:/]+:\d+(?::\d+)?$/.test(target)
}

/** A link or image path in a workspace file, resolved from the file's folder; null when outside. */
export function resolveWorkspaceLink(from: string, href: string): string | null {
  const target = href.split(/[?#]/, 1)[0]
  if (!target || /^[a-z][\w+.-]*:/i.test(target) || target.startsWith('/') || target.startsWith('\\')) return null
  let decoded: string
  try { decoded = decodeURIComponent(target) } catch { return null }
  const parts = from.split('/').slice(0, -1)
  for (const part of decoded.split('/')) {
    if (part === '' || part === '.') continue
    if (part === '..') {
      if (!parts.length) return null
      parts.pop()
    } else parts.push(part)
  }
  return parts.length ? parts.join('/') : null
}
