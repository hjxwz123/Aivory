import type { Citation } from '@/types/chat'
import { apiUrl } from '@/api/client'
import { safeHref } from '@/lib/utils'

/** Search media must be absolute web URLs, including on the bundled desktop. */
export function safeSearchImageUrl(value?: string): string | undefined {
  const safe = safeHref(value)
  if (!safe) return undefined
  try {
    const url = new URL(safe)
    return (url.protocol === 'https:' || url.protocol === 'http:') && !url.username && !url.password
      ? safe
      : undefined
  } catch {
    return undefined
  }
}

const DOCUMENT_CITATION_PREFIX = 'doc://'
const KNOWLEDGE_BASE_CITATION_PREFIX = 'kbdoc://'

function hasCitationPrefix(url: string, prefix: string): boolean {
  return url.trim().toLowerCase().startsWith(prefix)
}

export function isDocumentCitation(citation: Pick<Citation, 'source' | 'url'>): boolean {
  return (
    citation.source === 'kb' ||
    citation.source === 'document' ||
    hasCitationPrefix(citation.url, DOCUMENT_CITATION_PREFIX) ||
    hasCitationPrefix(citation.url, KNOWLEDGE_BASE_CITATION_PREFIX)
  )
}

/**
 * Only citations emitted with the explicit KB URL scheme may use the new
 * authenticated preview and snippet UI. Legacy chat-upload citations were also
 * stored with source="kb", so source alone would change old no-KB conversations.
 */
export function isKnowledgeBaseCitation(
  citation: Pick<Citation, 'source' | 'url'>,
): boolean {
  return (
    citation.source === 'kb' &&
    hasCitationPrefix(citation.url, KNOWLEDGE_BASE_CITATION_PREFIX)
  )
}

export function documentIdFromCitationUrl(url: string): string | undefined {
  const trimmed = url.trim()
  const normalized = trimmed.toLowerCase()
  const prefix = normalized.startsWith(KNOWLEDGE_BASE_CITATION_PREFIX)
    ? KNOWLEDGE_BASE_CITATION_PREFIX
    : normalized.startsWith(DOCUMENT_CITATION_PREFIX)
      ? DOCUMENT_CITATION_PREFIX
      : undefined
  if (!prefix) return undefined

  const encodedID = trimmed.slice(prefix.length)
  if (!encodedID || /[/?#]/.test(encodedID)) return undefined

  try {
    const id = decodeURIComponent(encodedID).trim()
    return id && !/[/?#]/.test(id) ? id : undefined
  } catch {
    return undefined
  }
}

export function documentCitationContentUrl(
  citation: Pick<Citation, 'source' | 'url'>,
): string | undefined {
  if (!isKnowledgeBaseCitation(citation)) return undefined
  const documentID = documentIdFromCitationUrl(citation.url)
  return documentID ? apiUrl(`/documents/${encodeURIComponent(documentID)}/content`) : undefined
}

export function boundedCitationSnippet(snippet?: string, maxCharacters = 280): string {
  const normalized = (snippet ?? '').replace(/\s+/g, ' ').trim()
  if (!normalized || maxCharacters <= 0) return ''

  const characters = Array.from(normalized)
  if (characters.length <= maxCharacters) return normalized
  if (maxCharacters <= 3) return '.'.repeat(maxCharacters)
  return `${characters.slice(0, maxCharacters - 3).join('').trimEnd()}...`
}

/**
 * Citation events can arrive out of order while a KB answer is streaming:
 * tool/web sources are emitted immediately, while KB sources are held until
 * the final answer identifies which ones it actually used. Keep the stored
 * event order untouched and normalize only the list presented to the user.
 */
export function citationsInDisplayOrder(citations: readonly Citation[]): Citation[] {
  return citations
    .map((citation, position) => ({ citation, position }))
    .sort((left, right) => {
      const leftIndex = Number.isFinite(left.citation.index)
        ? left.citation.index
        : Number.MAX_SAFE_INTEGER
      const rightIndex = Number.isFinite(right.citation.index)
        ? right.citation.index
        : Number.MAX_SAFE_INTEGER
      return leftIndex - rightIndex || left.position - right.position
    })
    .map(({ citation }) => citation)
}

export interface SearchResultImage { citation: Citation; original: string; thumbnail: string }

/**
 * Pictures from web results the model chose to show, in citation order, without
 * repeats. Document sources and metadata-only thumbnails are left out.
 */
export function searchResultImages(citations: readonly Citation[]): SearchResultImage[] {
  const seen = new Set<string>()
  return citationsInDisplayOrder(citations).flatMap((citation): SearchResultImage[] => {
    if (isDocumentCitation(citation) || citation.imageDisplay === false) return []
    const original = safeSearchImageUrl(citation.imageUrl) || safeSearchImageUrl(citation.thumbnailUrl)
    if (!original || seen.has(original)) return []
    seen.add(original)
    return [{ citation, original, thumbnail: safeSearchImageUrl(citation.thumbnailUrl) || original }]
  })
}

/**
 * The `[n]` citation markers an answer uses, by the server's rule
 * (citationMarkersOutsideCode): not inside inline or fenced code, not escaped
 * (`\[1]`) or an image (`![1]`), and not a Markdown link label (`[1](url)`).
 */
export function citationMarkersInText(text: string): Set<number> {
  const used = new Set<number>()
  for (let i = 0; i < text.length;) {
    if (text[i] === '`') {
      let runEnd = i + 1
      while (runEnd < text.length && text[runEnd] === '`') runEnd++
      const close = text.indexOf(text.slice(i, runEnd), runEnd)
      if (close < 0) break
      i = close + (runEnd - i)
      continue
    }
    if (text[i] !== '[' || (i > 0 && (text[i - 1] === '\\' || text[i - 1] === '!'))) {
      i++
      continue
    }
    let end = i + 1
    while (end < text.length && end - i <= 3 && text[end] >= '0' && text[end] <= '9') end++
    if (end === i + 1 || end >= text.length || text[end] !== ']') {
      i++
      continue
    }
    if (text[end + 1] === '(') {
      i = end + 1
      continue
    }
    const index = Number(text.slice(i + 1, end))
    if (index > 0) used.add(index)
    i = end + 1
  }
  return used
}
