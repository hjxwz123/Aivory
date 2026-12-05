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
