import { useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ChevronDown, X } from '@/components/icons'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import { previewGitPatch } from './git-patch'
import type { GitPatch } from './workspace-api'

const lineStyle = {
  add: 'bg-emerald-500/12 text-emerald-800 dark:text-emerald-300',
  remove: 'bg-red-500/12 text-red-800 dark:text-red-300',
  context: '',
  hunk: 'bg-[var(--color-bg-muted)] text-[var(--color-fg-subtle)]',
}

export function GitDiffView({ path, value, onClose }: { path?: string; value: GitPatch; onClose?: () => void }) {
  const { t } = useTranslation('work')
  const patch = value.kind === 'text' ? value.patch : ''
  const preview = useMemo(() => previewGitPatch(patch), [patch])
  const { lines, changes, notices } = preview
  const [selection, setSelection] = useState<{ preview: typeof preview; index: number }>()
  const active = selection?.preview === preview ? selection.index : -1
  const viewport = useRef<HTMLDivElement>(null)

  const navigate = (index: number) => {
    const container = viewport.current
    const target = container?.querySelector<HTMLElement>(`[data-line="${changes[index]}"]`)
    if (!container || !target) return
    container.scrollTop += target.getBoundingClientRect().top - container.getBoundingClientRect().top
    setSelection({ preview, index })
  }

  return (
    <div className="min-h-0 min-w-0">
      <div className="flex min-h-8 min-w-0 items-center gap-1 font-sans text-xs">
        <span className="min-w-0 flex-1 truncate font-medium" title={path}>{path || t('workspace.diff.title')}</span>
        {value.kind === 'text' && <>
          <span className="font-mono text-emerald-700 dark:text-emerald-300">+{lines.filter(({ kind }) => kind === 'add').length}</span>
          <span className="font-mono text-red-700 dark:text-red-300">−{lines.filter(({ kind }) => kind === 'remove').length}</span>
          <Button size="xs" variant="ghost" aria-label={t('workspace.diff.previous')} disabled={active <= 0} onClick={() => navigate(active - 1)}><ChevronDown size={13} className="rotate-180" /></Button>
          <span className="tabular-nums" aria-live="polite">{active + 1}/{changes.length}</span>
          <Button size="xs" variant="ghost" aria-label={t('workspace.diff.next')} disabled={active + 1 >= changes.length} onClick={() => navigate(active + 1)}><ChevronDown size={13} /></Button>
        </>}
        {onClose && <Button size="xs" variant="ghost" aria-label={t('workspace.closePreview')} onClick={onClose}><X size={13} /></Button>}
      </div>
      <div ref={viewport} className="max-h-[45vh] overflow-auto overscroll-contain rounded-[10px] bg-[var(--color-code-bg)] text-[var(--color-code-fg)] focus-visible:outline-2 focus-visible:outline-[var(--color-ring)]" tabIndex={0} role="region" aria-label={t('workspace.diff.title')}>
        {value.kind !== 'text' || (!lines.length && !notices.length) ? (
          <p className="p-3 text-xs text-[var(--color-fg-muted)]">{t(`workspace.diff.${value.kind === 'text' ? 'empty' : value.kind}`)}</p>
        ) : (
          <>
            {notices.map(({ kind, from, to }, index) => <p key={index} className="px-3 py-1 text-xs">{t(`workspace.diff.notice.${kind}`, { from, to })}</p>)}
            <pre className="min-w-max font-mono text-xs leading-5"><code>{lines.map((line, index) => (
              <span key={index} data-line={index} className={cn('flex', lineStyle[line.kind], active >= 0 && line.change === active && 'brightness-90 dark:brightness-125')}>
                <span aria-hidden className="w-10 shrink-0 select-none pr-2 text-right opacity-50">{line.oldLine}</span>
                <span aria-hidden className="w-10 shrink-0 select-none pr-2 text-right opacity-50">{line.newLine}</span>
                <span className="pr-4">{line.kind === 'hunk' && '··· '}{line.text || ' '}{line.noNewline && <span title={t('workspace.diff.noNewline')}> ↵</span>}</span>
              </span>
            ))}</code></pre>
          </>
        )}
      </div>
    </div>
  )
}
