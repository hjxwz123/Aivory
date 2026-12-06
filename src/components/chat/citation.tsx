import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ChevronDown, FileText } from '@/components/icons'
import type { Citation } from '@/types/chat'
import { cn, safeHref } from '@/lib/utils'
import {
  boundedCitationSnippet,
  citationsInDisplayOrder,
  documentCitationContentUrl,
  isDocumentCitation,
  isKnowledgeBaseCitation,
} from '@/lib/citations'
import { siteName } from '@/lib/site-icon'
import { SiteIcon } from './site-icon'

interface CitationListProps {
  citations: Citation[]
  onOpenDocument?: (citation: Citation) => void
}

/** Distinct sites for the collapsed summary, in citation order. */
function summarySites(citations: Citation[]): Citation[] {
  const seen = new Set<string>()
  return citations.filter((citation) => {
    const key = isDocumentCitation(citation) ? 'document' : siteName(citation.url, citation.domain)
    if (!key || seen.has(key)) return false
    seen.add(key)
    return true
  }).slice(0, 4)
}

const sourceCardClass = cn(
  'flex h-full min-w-0 flex-col gap-1 rounded-[14px] bg-[var(--color-bg-muted)] px-3 py-2.5 text-left',
  'interactive hover:bg-[var(--color-bg-subtle)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)]',
)

function SourceCard({ citation, onOpenDocument }: { citation: Citation; onOpenDocument?: (citation: Citation) => void }) {
  const { t } = useTranslation('chat')
  const isDoc = isDocumentCitation(citation)
  const snippet = isKnowledgeBaseCitation(citation) ? boundedCitationSnippet(citation.snippet) : citation.snippet
  const body = (
    <>
      <span className="flex min-w-0 items-center gap-1.5 text-[11px] text-[var(--color-fg-muted)]">
        {isDoc
          ? <FileText size={13} aria-hidden className="shrink-0 text-[var(--color-fg-subtle)]" />
          : <SiteIcon url={citation.url} domain={citation.domain} size={14} />}
        <span className="min-w-0 flex-1 truncate">{isDoc ? t('sources.fromDocuments') : siteName(citation.url, citation.domain)}</span>
        <span className="shrink-0 tabular-nums text-[var(--color-fg-subtle)]">{citation.index}</span>
      </span>
      <span className="line-clamp-2 text-[13px] font-medium leading-snug text-[var(--color-fg)] [overflow-wrap:anywhere]">{citation.title}</span>
      {snippet ? <span className="line-clamp-2 text-xs leading-relaxed text-[var(--color-fg-muted)] [overflow-wrap:anywhere]">{snippet}</span> : null}
    </>
  )
  if (isDoc) {
    const canOpen = Boolean(onOpenDocument && documentCitationContentUrl(citation))
    return canOpen
      ? <button type="button" onClick={() => onOpenDocument?.(citation)} className={cn(sourceCardClass, 'w-full')}>{body}</button>
      : <div className={cn(sourceCardClass, 'hover:bg-[var(--color-bg-muted)]')}>{body}</div>
  }
  return <a href={safeHref(citation.url)} target="_blank" rel="noopener noreferrer" className={sourceCardClass}>{body}</a>
}

export function CitationList({ citations, onOpenDocument }: CitationListProps) {
  const { t } = useTranslation('chat')
  const [open, setOpen] = useState(false)
  if (citations.length === 0) return null
  const orderedCitations = citationsInDisplayOrder(citations)
  const sites = summarySites(orderedCitations)
  return (
    <div className="@container mt-5" data-sources>
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        className={cn(
          'group inline-flex h-8 items-center gap-2 rounded-full bg-[var(--color-bg-muted)] pl-1.5 pr-3 text-xs font-medium',
          'text-[var(--color-fg-muted)] hover:bg-[var(--color-bg-subtle)] hover:text-[var(--color-fg)]',
          'interactive focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)]',
        )}
      >
        <span className="flex items-center" aria-hidden>
          {sites.map((citation, index) => (
            <span key={citation.id} className={cn('grid size-[22px] place-items-center rounded-full bg-[var(--color-bg)] ring-2 ring-[var(--color-bg-muted)]', index > 0 && '-ml-1.5')}>
              {isDocumentCitation(citation)
                ? <FileText size={12} className="text-[var(--color-fg-subtle)]" />
                : <SiteIcon url={citation.url} domain={citation.domain} size={16} />}
            </span>
          ))}
        </span>
        {t('sources.summary', { count: citations.length })}
        <ChevronDown
          size={13}
          aria-hidden
          className={cn('transition-transform duration-200', open ? 'rotate-180' : 'rotate-0')}
        />
      </button>
      {/* grid 0fr→1fr animates height without measuring; the global
          prefers-reduced-motion rule neutralises the transition automatically. */}
      <div
        className={cn(
          'grid transition-[grid-template-rows] duration-300 ease-[var(--ease-out)]',
          open ? 'grid-rows-[1fr]' : 'grid-rows-[0fr]',
        )}
        inert={!open}
      >
        <div className="overflow-hidden">
          <ol className="grid grid-cols-1 gap-2 pt-3 @lg:grid-cols-2" aria-label={t('sources.label')}>
            {orderedCitations.map((c) => (
              <li key={c.id} className="min-w-0">
                <SourceCard citation={c} onOpenDocument={onOpenDocument} />
              </li>
            ))}
          </ol>
        </div>
      </div>
    </div>
  )
}
