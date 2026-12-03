import { useMemo, useRef, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { ChevronDown, FileText } from '@/components/icons'
import { fileIconFor } from '@/lib/file-icon'
import { cn } from '@/lib/utils'
import { WorkIconButton, WorkPathLabel } from '../work-ui'
import { previewGitPatch, type GitPreviewLine } from './git-patch'
import type { GitPatch } from './workspace-api'

const LINE_TONE: Record<GitPreviewLine['kind'], string> = {
  add: 'bg-[var(--work-diff-add-bg)]',
  remove: 'bg-[var(--work-diff-del-bg)]',
  context: '',
  hunk: 'bg-[var(--color-bg-muted)] text-[var(--color-fg-subtle)]',
}
const SIGN_TONE: Record<GitPreviewLine['kind'], string> = {
  add: 'text-[var(--work-diff-add-fg)]',
  remove: 'text-[var(--work-diff-del-fg)]',
  context: 'text-transparent',
  hunk: 'text-transparent',
}

/** `+N −M` from a unified patch. */
export function DiffStat({ added, removed, className }: { added: number; removed: number; className?: string }) {
  return (
    <span className={cn('inline-flex shrink-0 items-center gap-1.5 font-mono text-[11.5px] tabular-nums', className)}>
      <span className="text-[var(--work-diff-add-fg)]">+{added}</span>
      <span className="text-[var(--work-diff-del-fg)]">−{removed}</span>
    </span>
  )
}

interface GitDiffViewProps {
  value: GitPatch
  path?: string
  /** `panel` fills its column; `inline` is a compact card inside the transcript. */
  variant?: 'panel' | 'inline'
  /** Leading control, e.g. the drill-in back button. */
  leading?: ReactNode
  /** Extra actions at the end of the header. */
  actions?: ReactNode
}

export function GitDiffView({ value, path, variant = 'panel', leading, actions }: GitDiffViewProps) {
  const { t } = useTranslation('work')
  const patch = value.kind === 'text' ? value.patch : ''
  const preview = useMemo(() => previewGitPatch(patch), [patch])
  const { lines, changes, notices } = preview
  const [selection, setSelection] = useState<{ preview: typeof preview; index: number }>()
  const active = selection?.preview === preview ? selection.index : -1
  const viewport = useRef<HTMLDivElement>(null)
  const added = useMemo(() => lines.filter(({ kind }) => kind === 'add').length, [lines])
  const removed = useMemo(() => lines.filter(({ kind }) => kind === 'remove').length, [lines])
  const inline = variant === 'inline'
  const FileIcon = path ? fileIconFor(path.split('/').pop() ?? path) : FileText

  const navigate = (index: number) => {
    const container = viewport.current
    const target = container?.querySelector<HTMLElement>(`[data-line="${changes[index]}"]`)
    if (!container || !target) return
    container.scrollTop += target.getBoundingClientRect().top - container.getBoundingClientRect().top - 24
    setSelection({ preview, index })
  }

  return (
    <div className={cn('flex min-h-0 min-w-0 flex-col', inline ? 'overflow-hidden rounded-[12px] bg-[var(--color-code-bg)]' : 'flex-1')}>
      <div className={cn('flex min-h-9 min-w-0 shrink-0 items-center gap-1.5', inline ? 'px-3 pt-1' : 'px-3 pb-1.5 pt-1')}>
        {leading}
        <FileIcon size={14} aria-hidden className="shrink-0 text-[var(--color-fg-subtle)]" />
        {path ? <WorkPathLabel path={path} /> : <span className="min-w-0 flex-1 truncate text-[13px] text-[var(--color-fg)]">{t('workspace.diff.title')}</span>}
        {value.kind === 'text' && lines.length > 0 && <>
          <DiffStat added={added} removed={removed} className="mr-1" />
          {changes.length > 1 && <>
            <WorkIconButton size="sm" label={t('workspace.diff.previous')} disabled={active <= 0} onClick={() => navigate(active - 1)}>
              <ChevronDown size={14} aria-hidden className="rotate-180" />
            </WorkIconButton>
            <span className="min-w-[2.25rem] text-center text-[11.5px] tabular-nums text-[var(--color-fg-subtle)]" aria-live="polite">
              {active + 1}/{changes.length}
            </span>
            <WorkIconButton size="sm" label={t('workspace.diff.next')} disabled={active + 1 >= changes.length} onClick={() => navigate(active + 1)}>
              <ChevronDown size={14} aria-hidden />
            </WorkIconButton>
          </>}
        </>}
        {actions}
      </div>
      <div
        ref={viewport}
        tabIndex={0}
        role="region"
        aria-label={path ? `${t('workspace.diff.title')} · ${path}` : t('workspace.diff.title')}
        className={cn(
          'min-h-0 overflow-auto overscroll-contain text-[var(--color-code-fg)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--color-ring)]',
          inline ? 'max-h-[22rem] pb-1.5' : 'mx-2 mb-2 flex-1 rounded-[12px] bg-[var(--color-surface)] py-1.5 shadow-[var(--shadow-xs)]',
        )}
      >
        {value.kind !== 'text' || (!lines.length && !notices.length) ? (
          <p className="px-4 py-6 text-center text-[12.5px] text-[var(--color-fg-muted)]">
            {t(`workspace.diff.${value.kind === 'text' ? 'empty' : value.kind}`)}
          </p>
        ) : (
          <>
            {notices.map(({ kind, from, to }, index) => (
              <p key={index} className="px-4 py-1 text-[12px] text-[var(--color-fg-muted)]">{t(`workspace.diff.notice.${kind}`, { from, to })}</p>
            ))}
            <pre className="min-w-max font-mono text-[12px] leading-[1.6]"><code>{lines.map((line, index) => (
              <span key={index} data-line={index}
                className={cn('flex', LINE_TONE[line.kind], active >= 0 && line.change === active && 'brightness-[0.96] dark:brightness-125')}>
                <span aria-hidden className="w-9 shrink-0 select-none pr-1.5 text-right text-[var(--color-fg-faint)]">{line.kind === 'hunk' ? '' : line.oldLine}</span>
                <span aria-hidden className="w-9 shrink-0 select-none pr-1.5 text-right text-[var(--color-fg-faint)]">{line.kind === 'hunk' ? '' : line.newLine}</span>
                <span aria-hidden className={cn('w-4 shrink-0 select-none text-center', SIGN_TONE[line.kind])}>
                  {line.kind === 'add' ? '+' : line.kind === 'remove' ? '−' : ' '}
                </span>
                <span className="pr-5">
                  {line.kind === 'hunk' ? <span className="italic">{line.text || '···'}</span> : (line.text.slice(1) || ' ')}
                  {line.noNewline && <span className="text-[var(--color-fg-faint)]" title={t('workspace.diff.noNewline')}> ↵</span>}
                </span>
              </span>
            ))}</code></pre>
          </>
        )}
      </div>
    </div>
  )
}
