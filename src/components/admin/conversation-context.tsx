/**
 * What a conversation's answers drew on besides its messages, for the admin
 * thread view: the project, attached knowledge bases and uploaded files, and
 * per answer the passages retrieval handed the model (cited or not).
 */
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ChevronDown, Database, FileSearch, FileText, Folder } from '@/components/icons'
import type { ApiAdminConversationContext, ApiAdminContextDocument, ApiTurnRetrieval } from '@/api/types'
import { Badge } from '@/components/ui/badge'
import { cn } from '@/lib/utils'

function isEmpty(context: ApiAdminConversationContext) {
  return !context.project && context.knowledge_bases.length === 0 && context.document_count === 0 && context.file_count === 0
}

function DocumentList({ documents, total }: { documents: ApiAdminContextDocument[]; total: number }) {
  const { t } = useTranslation('admin')
  if (total === 0) return null
  return (
    <ul className="mt-1.5 flex flex-col gap-1">
      {documents.map((doc) => (
        <li key={doc.id} className="flex min-w-0 items-center gap-2 text-[12.5px] text-[var(--color-fg)]">
          <FileText size={12} aria-hidden className="shrink-0 text-[var(--color-fg-subtle)]" />
          <span className="truncate" title={doc.filename}>{doc.filename}</span>
          {doc.status !== 'ready' ? <Badge size="xs" variant="neutral">{doc.status}</Badge> : null}
        </li>
      ))}
      {total > documents.length ? (
        <li className="text-[12px] text-[var(--color-fg-subtle)]">{t('users.context.more', { count: total - documents.length })}</li>
      ) : null}
    </ul>
  )
}

function Row({ icon, label, children }: { icon: React.ReactNode; label: string; children: React.ReactNode }) {
  return (
    <div className="grid grid-cols-[7.5rem_minmax(0,1fr)] gap-3 py-2.5 first:pt-0 last:pb-0">
      <dt className="flex items-center gap-1.5 self-start text-[12.5px] text-[var(--color-fg-muted)]">{icon}{label}</dt>
      <dd className="min-w-0 text-[13px] text-[var(--color-fg)]">{children}</dd>
    </div>
  )
}

export function ConversationContextPanel({ context }: { context: ApiAdminConversationContext }) {
  const { t } = useTranslation('admin')
  const empty = isEmpty(context)
  const [open, setOpen] = useState(!empty)
  const summary = [
    context.project ? context.project.name : null,
    context.knowledge_bases.length ? t('users.context.kbCount', { count: context.knowledge_bases.length }) : null,
    context.document_count + context.file_count ? t('users.context.fileCount', { count: context.document_count + context.file_count }) : null,
  ].filter(Boolean).join(' · ')

  return (
    <section className="mt-6 rounded-[12px] bg-[var(--color-surface)]" data-admin-conversation-context>
      <button
        type="button"
        onClick={() => setOpen(!open)}
        aria-expanded={open}
        className="flex w-full items-center gap-2 rounded-[12px] px-5 py-3.5 text-left interactive focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)]"
      >
        <Database size={15} aria-hidden className="text-[var(--color-fg-muted)]" />
        <span className="text-sm font-medium text-[var(--color-fg)]">{t('users.context.title')}</span>
        {summary ? <span className="min-w-0 truncate text-[12px] text-[var(--color-fg-subtle)]">· {summary}</span> : null}
        <ChevronDown size={15} aria-hidden className={cn('ml-auto shrink-0 text-[var(--color-fg-subtle)] transition-transform', open ? 'rotate-180' : '')} />
      </button>
      {open ? (
        <div className="px-5 pb-4">
          {empty ? (
            <p className="text-sm text-[var(--color-fg-subtle)]">{t('users.context.none')}</p>
          ) : (
            <dl className="divide-y divide-[var(--color-border-subtle)]">
              {context.project ? (
                <Row icon={<Folder size={13} aria-hidden />} label={t('users.context.project')}>
                  <span className="font-medium">{context.project.name}</span>
                  {context.project.has_instructions ? <span className="ml-2 text-[12px] text-[var(--color-fg-muted)]">{t('users.context.projectInstructions')}</span> : null}
                  {context.project.document_count ? (
                    <div className="mt-1 text-[12px] text-[var(--color-fg-muted)]">
                      {t('users.context.projectLibrary', { count: context.project.document_count })}
                      <DocumentList documents={context.project.documents} total={context.project.document_count} />
                    </div>
                  ) : null}
                </Row>
              ) : null}
              {context.knowledge_bases.length ? (
                <Row icon={<Database size={13} aria-hidden />} label={t('users.context.knowledgeBases')}>
                  <ul className="flex flex-col gap-1">
                    {context.knowledge_bases.map((kb) => (
                      <li key={kb.id} className="flex min-w-0 items-center gap-2">
                        {kb.missing ? (
                          <><span className="truncate font-mono text-[12px] text-[var(--color-fg-muted)]">{kb.id}</span><Badge size="xs" variant="neutral">{t('users.context.kbMissing')}</Badge></>
                        ) : (
                          <><span className="truncate font-medium">{kb.name}</span><span className="shrink-0 text-[12px] text-[var(--color-fg-muted)]">{t('users.context.docCount', { count: kb.document_count })}</span></>
                        )}
                      </li>
                    ))}
                  </ul>
                </Row>
              ) : null}
              {context.document_count ? (
                <Row icon={<FileText size={13} aria-hidden />} label={t('users.context.documents')}>
                  <DocumentList documents={context.documents} total={context.document_count} />
                </Row>
              ) : null}
              {context.file_count ? (
                <Row icon={<FileText size={13} aria-hidden />} label={t('users.context.files')}>
                  <ul className="flex flex-col gap-1">
                    {context.files.map((file) => (
                      <li key={file.id} className="flex min-w-0 items-center gap-2 text-[12.5px]">
                        <span className="truncate" title={file.filename}>{file.filename}</span>
                        {file.draft ? <Badge size="xs" variant="neutral">{t('users.context.draft')}</Badge> : null}
                      </li>
                    ))}
                    {context.file_count > context.files.length ? (
                      <li className="text-[12px] text-[var(--color-fg-subtle)]">{t('users.context.more', { count: context.file_count - context.files.length })}</li>
                    ) : null}
                  </ul>
                </Row>
              ) : null}
              <Row icon={<FileSearch size={13} aria-hidden />} label={t('users.context.ragMode')}>
                {t(`users.context.ragModes.${context.rag_mode === 'inject' ? 'inject' : 'auto'}`)}
              </Row>
            </dl>
          )}
        </div>
      ) : null}
    </section>
  )
}

/** The passages retrieval gave the model for one answer; `cited` are the [n] markers the answer uses. */
export function TurnRetrieval({ retrieval, cited }: { retrieval: ApiTurnRetrieval; cited: Set<number> }) {
  const { t } = useTranslation('admin')
  const citedCount = retrieval.sources.filter((source) => cited.has(source.index)).length
  const headline = retrieval.status === 'found'
    ? `${t('users.retrieval.found', { count: retrieval.sources.length })} · ${t('users.retrieval.cited', { count: citedCount })}`
    : t(`users.retrieval.${retrieval.status}`)
  return (
    <details className="group/retrieval -mt-4 rounded-[10px] bg-[var(--color-bg-muted)] px-3.5 py-2.5 text-[12.5px]" data-admin-turn-retrieval={retrieval.status}>
      <summary className="flex cursor-pointer select-none list-none items-center gap-2 text-[var(--color-fg-muted)]">
        <FileSearch size={13} aria-hidden className="shrink-0" />
        <span className="font-medium text-[var(--color-fg)]">{t('users.retrieval.title')}</span>
        <span className="min-w-0 truncate">{headline}</span>
        <ChevronDown size={13} aria-hidden className="ml-auto shrink-0 transition-transform group-open/retrieval:rotate-180" />
      </summary>
      <div className="mt-2.5 flex flex-col gap-2.5">
        <p className="text-[12px] text-[var(--color-fg-muted)]">
          {t(retrieval.scope === 'knowledge_base' ? 'users.retrieval.scopeKB' : 'users.retrieval.scopeDocuments')}
          {' · '}{t(`users.context.ragModes.${retrieval.mode === 'inject' ? 'inject' : 'auto'}`)}
          {retrieval.queries?.length ? <>{' · '}{t('users.retrieval.queries')}: {retrieval.queries.join(' / ')}</> : null}
        </p>
        {retrieval.sources.length ? (
          <ol className="flex flex-col gap-2">
            {retrieval.sources.map((source) => (
              <li key={`${source.index}-${source.title}`} className="rounded-[8px] bg-[var(--color-surface)] px-3 py-2">
                <div className="flex min-w-0 items-center gap-2">
                  <span className="shrink-0 font-mono text-[11.5px] text-[var(--color-fg-subtle)]">[{source.index}]</span>
                  <span className="truncate font-medium text-[var(--color-fg)]" title={source.title}>{source.title}</span>
                  <Badge size="xs" variant={cited.has(source.index) ? 'accent' : 'neutral'} className="ml-auto shrink-0">
                    {t(cited.has(source.index) ? 'users.retrieval.citedBadge' : 'users.retrieval.notCited')}
                  </Badge>
                </div>
                {source.snippet ? <p className="mt-1 line-clamp-4 whitespace-pre-wrap break-words text-[12px] leading-relaxed text-[var(--color-fg-muted)]">{source.snippet}</p> : null}
              </li>
            ))}
          </ol>
        ) : null}
      </div>
    </details>
  )
}
