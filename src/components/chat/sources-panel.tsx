import { useEffect, useMemo, useRef, useState } from 'react'
import { useLocation } from 'react-router-dom'
import { useTranslation } from 'react-i18next'
import { ArrowUpRight, FileText, X } from '@/components/icons'
import { ChatSidePanel } from '@/components/chat/chat-side-panel'
import { useSourcesDrawer } from '@/store/sources-drawer'
import {
  boundedCitationSnippet,
  citationsInDisplayOrder,
  documentCitationContentUrl,
  isDocumentCitation,
  isKnowledgeBaseCitation,
  searchResultImages,
} from '@/lib/citations'
import { siteName } from '@/lib/site-icon'
import { cn, safeHref } from '@/lib/utils'
import type { Citation } from '@/types/chat'
import { ResilientImage } from './resilient-image'
import { SiteIcon } from './site-icon'

/**
 * SourcesPanel — the right-edge drawer behind a reply's "N sources" capsule.
 * Mounted once per chat surface; `sheet` forces the slide-over presentation on
 * pages without the chat layout's docked right column (the admin viewer).
 */
export function SourcesPanel({ sheet = false }: { sheet?: boolean }) {
  const open = useSourcesDrawer((s) => s.open)
  const close = useSourcesDrawer((s) => s.close)
  const { t } = useTranslation('chat')
  const { pathname } = useLocation()

  // The sources belong to one reply on this page.
  const previousPath = useRef(pathname)
  useEffect(() => {
    if (previousPath.current === pathname) return
    previousPath.current = pathname
    close()
  }, [pathname, close])

  // The panel unmounts with its page; leave no open state behind for the next.
  useEffect(() => close, [close])

  return (
    <ChatSidePanel open={open} title={t('sources.label')} onClose={close} presentation={sheet ? 'sheet' : 'auto'}>
      <SourcesBody onClose={close} />
    </ChatSidePanel>
  )
}

type SourceFilter = 'all' | 'web' | 'documents'

function SourcesBody({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation('chat')
  const citations = useSourcesDrawer((s) => s.citations)
  const messageId = useSourcesDrawer((s) => s.messageId)
  const onOpenDocument = useSourcesDrawer((s) => s.onOpenDocument)
  const [filter, setFilter] = useState<SourceFilter>('all')
  const listRef = useRef<HTMLDivElement>(null)

  const ordered = useMemo(() => citationsInDisplayOrder(citations), [citations])
  const web = useMemo(() => ordered.filter((c) => !isDocumentCitation(c)), [ordered])
  const documents = useMemo(() => ordered.filter((c) => isDocumentCitation(c)), [ordered])
  const sites = useMemo(() => new Set(web.map((c) => siteName(c.url, c.domain)).filter(Boolean)).size, [web])
  // Pictures only where the reply itself showed them (same rule as the mosaic).
  const thumbnails = useMemo(() => new Map(searchResultImages(citations).map((image) => [image.citation.id, { src: image.thumbnail, original: image.original }])), [citations])
  const mixed = web.length > 0 && documents.length > 0
  const visible = filter === 'web' ? web : filter === 'documents' ? documents : ordered

  // Another reply's sources start from the top, unfiltered.
  useEffect(() => {
    setFilter('all')
    if (listRef.current) listRef.current.scrollTop = 0
  }, [messageId])

  const summary = [
    t('sources.summary', { count: ordered.length }),
    sites > 0 ? t('sources.siteCount', { count: sites }) : '',
  ].filter(Boolean).join(' · ')

  return (
    <div data-sources-panel className="flex h-full min-h-0 flex-col">
      <header className="flex shrink-0 items-start gap-3 px-5 pb-3 pt-4">
        <div className="min-w-0 flex-1">
          <h2 className="text-[15px] font-semibold leading-6 tracking-[-0.01em] text-[var(--color-fg)]">{t('sources.label')}</h2>
          <p className="mt-0.5 text-[12px] leading-5 text-[var(--color-fg-subtle)] tabular-nums">{summary}</p>
        </div>
        {/* No tooltip: the phone sheet focuses this button as it opens. */}
        <button
          type="button"
          onClick={onClose}
          aria-label={t('sources.close')}
          className="interactive -mr-1.5 mt-0.5 inline-flex size-8 shrink-0 items-center justify-center rounded-full text-[var(--color-fg-muted)] hover:bg-[var(--color-bg-muted)] hover:text-[var(--color-fg)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)] max-lg:size-11"
        >
          <X size={15} aria-hidden />
        </button>
      </header>

      {mixed ? (
        <div role="group" aria-label={t('sources.filter')} className="flex shrink-0 gap-1.5 px-5 pb-3">
          {([
            ['all', t('sources.filterAll'), ordered.length],
            ['web', t('sources.filterWeb'), web.length],
            ['documents', t('sources.filterDocuments'), documents.length],
          ] as const).map(([value, label, count]) => (
            <button
              key={value}
              type="button"
              aria-pressed={filter === value}
              onClick={() => setFilter(value)}
              className={cn(
                'interactive inline-flex h-7 items-center gap-1.5 rounded-full px-3 text-[12px] font-medium',
                'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)]',
                filter === value
                  ? 'bg-[var(--color-fg)] text-[var(--color-bg)]'
                  : 'bg-[var(--color-surface)] text-[var(--color-fg-muted)] hover:text-[var(--color-fg)]',
              )}
            >
              {label}
              <span className={cn('tabular-nums', filter === value ? 'opacity-70' : 'text-[var(--color-fg-subtle)]')}>{count}</span>
            </button>
          ))}
        </div>
      ) : null}

      <div ref={listRef} className="min-h-0 flex-1 overflow-y-auto overscroll-contain scrollbar-thin px-3 pb-5">
        <ol className="flex flex-col gap-2" aria-label={t('sources.label')}>
          {visible.map((citation) => (
            <li key={citation.id} className="min-w-0">
              <SourceItem citation={citation} thumbnail={thumbnails.get(citation.id)} onOpenDocument={onOpenDocument} />
            </li>
          ))}
        </ol>
      </div>
    </div>
  )
}

const itemClass = cn(
  'group/source flex w-full min-w-0 gap-3 rounded-[16px] bg-[var(--color-surface)] p-3.5 text-left',
  'shadow-[0_0_0_1px_var(--color-divider)] transition-[box-shadow,background-color] duration-200',
  'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)]',
)
const interactiveItemClass = 'interactive hover:shadow-[0_0_0_1px_var(--color-border),0_6px_18px_-10px_oklch(0%_0_0/0.25)]'

function SourceItem({
  citation,
  thumbnail,
  onOpenDocument,
}: {
  citation: Citation
  thumbnail?: { src: string; original: string }
  onOpenDocument?: (citation: Citation) => void
}) {
  const { t } = useTranslation('chat')
  const [thumbnailFailed, setThumbnailFailed] = useState(false)
  const isDoc = isDocumentCitation(citation)
  const snippet = isKnowledgeBaseCitation(citation) ? boundedCitationSnippet(citation.snippet) : citation.snippet
  const site = isDoc ? t('sources.fromDocuments') : siteName(citation.url, citation.domain)
  const body = (
    <>
      <span className="flex min-w-0 flex-1 flex-col gap-1.5">
        <span className="flex min-w-0 items-center gap-2 text-[11.5px] leading-4 text-[var(--color-fg-muted)]">
          {isDoc ? (
            <span aria-hidden className="grid size-[18px] shrink-0 place-items-center rounded-[6px] bg-[var(--color-bg-muted)] text-[var(--color-fg-subtle)]">
              <FileText size={12} />
            </span>
          ) : (
            <SiteIcon url={citation.url} domain={citation.domain} size={18} className="ring-1 ring-[var(--color-divider)]" />
          )}
          <span className="min-w-0 flex-1 truncate">{site}</span>
          {!isDoc ? (
            <ArrowUpRight
              size={13}
              aria-hidden
              className="shrink-0 text-[var(--color-fg-subtle)] opacity-0 transition-opacity duration-150 group-hover/source:opacity-100 group-focus-visible/source:opacity-100"
            />
          ) : null}
          <span className="grid h-[18px] min-w-[18px] shrink-0 place-items-center rounded-full bg-[var(--color-bg-muted)] px-1 text-[10.5px] font-medium tabular-nums text-[var(--color-fg-subtle)]">
            {citation.index}
          </span>
        </span>
        <span className="line-clamp-2 text-[13.5px] font-medium leading-[1.45] text-[var(--color-fg)] [overflow-wrap:anywhere] group-hover/source:text-[var(--color-accent)]">
          {citation.title || site}
        </span>
        {snippet ? (
          <span className="line-clamp-3 text-[12.5px] leading-[1.6] text-[var(--color-fg-muted)] [overflow-wrap:anywhere]">{snippet}</span>
        ) : null}
      </span>
      {thumbnail && !thumbnailFailed ? (
        <span className="mt-0.5 size-[60px] shrink-0 overflow-hidden rounded-[10px] bg-[var(--color-bg-muted)] ring-1 ring-[var(--color-divider)]">
          <ResilientImage src={thumbnail.src} fallbackSrc={thumbnail.original === thumbnail.src ? undefined : thumbnail.original} alt="" width={60} height={60} loading="lazy" className="h-full w-full object-cover" onFailed={() => setThumbnailFailed(true)} />
        </span>
      ) : null}
    </>
  )
  if (isDoc) {
    const canOpen = Boolean(onOpenDocument && documentCitationContentUrl(citation))
    return canOpen ? (
      <button type="button" onClick={() => onOpenDocument?.(citation)} aria-label={`${t('sources.openDocument')}: ${citation.title}`} className={cn(itemClass, interactiveItemClass)}>
        {body}
      </button>
    ) : (
      <div className={itemClass}>{body}</div>
    )
  }
  return (
    <a href={safeHref(citation.url)} target="_blank" rel="noopener noreferrer" className={cn(itemClass, interactiveItemClass)}>
      {body}
    </a>
  )
}
