/** The site's own icon address, or null for non-web URLs. */
export function siteFaviconURL(pageURL: string | undefined): string | null {
  if (!pageURL) return null
  try {
    const url = new URL(pageURL)
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return null
    return `https://${url.host}/favicon.ico`
  } catch {
    return null
  }
}

/** The readable site name: host without "www.". */
export function siteName(pageURL: string | undefined, domain?: string): string {
  if (domain?.trim()) return domain.trim().replace(/^www\./, '')
  try {
    return pageURL ? new URL(pageURL).hostname.replace(/^www\./, '') : ''
  } catch {
    return ''
  }
}

/** A letter and a stable hue for sites without a usable icon. */
export function siteMonogram(name: string): { letter: string; hue: number } {
  const clean = name.replace(/^www\./, '')
  let hash = 0
  for (const char of clean) hash = (hash * 31 + char.codePointAt(0)!) >>> 0
  return { letter: (clean.match(/[\p{L}\p{N}]/u)?.[0] ?? '·').toUpperCase(), hue: hash % 360 }
}

// Hosts whose icon could not be loaded this session, so repeated sources skip
// straight to the monogram instead of retrying.
const missingIcons = new Set<string>()
export const siteIconMissing = (icon: string) => missingIcons.has(icon)
export const markSiteIconMissing = (icon: string) => { missingIcons.add(icon) }

// Second-level labels that belong to the public suffix ("bbc.co.uk" → "bbc").
const SECOND_LEVEL = new Set(['co', 'com', 'net', 'org', 'gov', 'edu', 'ac', 'or', 'ne', 'go'])

/** A short brand-like site label for inline source pills: "en.wikipedia.org" → "wikipedia". */
export function siteShortName(domainOrURL: string): string {
  let host = domainOrURL.trim().toLowerCase()
  try {
    if (/^[a-z][a-z0-9+.-]*:\/\//.test(host)) host = new URL(host).hostname
  } catch {
    return domainOrURL
  }
  const labels = host.replace(/^www\./, '').split('.').filter(Boolean)
  if (labels.length < 2) return labels[0] ?? domainOrURL
  if (/^\d+$/.test(labels[labels.length - 1])) return host
  const suffixLabels = labels.length >= 3 && labels[labels.length - 1].length === 2 && SECOND_LEVEL.has(labels[labels.length - 2]) ? 2 : 1
  return labels[labels.length - 1 - suffixLabels] ?? host
}
