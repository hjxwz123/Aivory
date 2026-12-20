import { useEffect } from 'react'
import { useTranslation } from 'react-i18next'
import { ChevronRight, FileText } from '@/components/icons'
import type { Citation } from '@/types/chat'
import { cn } from '@/lib/utils'
import { citationsInDisplayOrder, isDocumentCitation } from '@/lib/citations'
import { siteName } from '@/lib/site-icon'
import { useSourcesDrawer } from '@/store/sources-drawer'
import { SiteIcon } from './site-icon'

interface CitationListProps {
  /** The reply these sources belong to. */
  messageId: string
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

/**
 * The "N sources" capsule under a reply. The list itself opens in the
 * right-edge sources drawer (SourcesPanel), so a long result set scrolls there
 * instead of stretching the conversation.
 */
export function CitationList({ messageId, citations, onOpenDocument }: CitationListProps) {
  const { t } = useTranslation('chat')
  const open = useSourcesDrawer((s) => s.open && s.messageId === messageId)
  const sync = useSourcesDrawer((s) => s.sync)

  // A reply still streaming can add sources while its drawer is open.
  useEffect(() => {
    if (open) sync(messageId, citations)
  }, [citations, messageId, open, sync])

  if (citations.length === 0) return null
  const sites = summarySites(citationsInDisplayOrder(citations))
  return (
    <div className="mt-5" data-sources>
      <button
        type="button"
        onClick={() => {
          const drawer = useSourcesDrawer.getState()
          if (open) drawer.close()
          else drawer.openSources({ messageId, citations, onOpenDocument })
        }}
        aria-expanded={open}
        aria-controls={open ? 'chat-side-panel' : undefined}
        className={cn(
          'group inline-flex h-8 items-center gap-2 rounded-full pl-1.5 pr-3 text-xs font-medium',
          'interactive focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)]',
          open
            ? 'bg-[var(--color-bg-subtle)] text-[var(--color-fg)]'
            : 'bg-[var(--color-bg-muted)] text-[var(--color-fg-muted)] hover:bg-[var(--color-bg-subtle)] hover:text-[var(--color-fg)]',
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
        <ChevronRight
          size={13}
          aria-hidden
          className={cn('transition-transform duration-200', open ? 'translate-x-0.5' : 'group-hover:translate-x-0.5')}
        />
      </button>
    </div>
  )
}
