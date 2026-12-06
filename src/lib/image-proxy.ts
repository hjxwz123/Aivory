import { apiUrl } from '@/api/client'

/** Public web images only: no credentials, no local or opaque schemes. */
export function remoteImageURL(value: unknown): string | null {
  if (typeof value !== 'string' || !value.trim()) return null
  try {
    const url = new URL(value.trim())
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return null
    return url.href
  } catch {
    return null
  }
}

/**
 * The same image fetched by the server. Many sites refuse images embedded on
 * other origins (hotlink protection, Referer checks, missing CORP headers); the
 * server-side copy loads where the direct request fails. Signed-in members only.
 */
export function proxiedImageURL(src: string): string | null {
  const remote = remoteImageURL(src)
  if (!remote) return null
  if (typeof window !== 'undefined' && new URL(remote).origin === window.location.origin) return null
  return apiUrl(`/me/image-proxy?url=${encodeURIComponent(remote)}`)
}

export interface ImageCandidate { url: string; via: 'direct' | 'proxy' }

/** Every address worth trying for an image, in order, without repeats. */
export function imageCandidates(...sources: Array<string | undefined>): ImageCandidate[] {
  const out: ImageCandidate[] = []
  const seen = new Set<string>()
  const add = (url: string | null, via: ImageCandidate['via']) => {
    if (!url || seen.has(url)) return
    seen.add(url)
    out.push({ url, via })
  }
  for (const source of sources) {
    if (!source) continue
    add(source, 'direct')
    add(proxiedImageURL(source), 'proxy')
  }
  return out
}
