import { useEffect, useRef, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { useNavigate } from 'react-router-dom'
import { ChevronLeft, Compass, Loader2, Search, Settings2, type IconComponent } from '@/components/icons'
import { Input } from '@/components/ui/input'
import { Switch } from '@/components/ui/switch'
import { WorkCatalogLogo } from './work-market-ui'

export type WorkToolGroupId = 'connectors' | 'skills' | 'builtin'

export interface WorkToolMenuItem {
  id: string
  name: string
  source: string
  description: string
  logo?: string
  icon?: IconComponent
  enabled: boolean
  busy?: boolean
  onToggle: (enabled: boolean) => void
  onUse?: () => void
}

export interface WorkToolMenuGroup {
  id: WorkToolGroupId
  title: string
  icon: IconComponent
  items: WorkToolMenuItem[]
  empty: string
  loading?: boolean
  failed?: boolean
  retry?: () => void
}

const ACTION = 'interactive inline-flex h-8 shrink-0 items-center justify-center gap-1.5 rounded-[9px] px-2.5 text-[12px] font-medium text-[var(--color-fg-muted)] hover:bg-[var(--color-bg-muted)] hover:text-[var(--color-fg)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)] disabled:opacity-45'

export function WorkToolsPanel({ group, onBack, onClose }: {
  group: WorkToolMenuGroup
  onBack: () => void
  onClose: () => void
}) {
  const { t } = useTranslation('work')
  const navigate = useNavigate()
  const [query, setQuery] = useState('')
  const back = useRef<HTMLButtonElement>(null)
  useEffect(() => { back.current?.focus() }, [])
  const term = query.trim().toLocaleLowerCase()
  const items = group.items.filter((item) => [item.name, item.id, item.source, item.description]
    .some((text) => text.toLocaleLowerCase().includes(term)))
  const discover = () => { onClose(); navigate('/work/tools') }
  const showDiscovery = __AIVORY_DESKTOP_AGENT__ && group.id !== 'builtin'
  const failed = group.failed && !group.items.length
  const loading = group.loading && !failed && !group.items.length

  let body: ReactNode
  if (loading) {
    body = <div role="status" className="flex min-h-24 items-center justify-center gap-2 px-3 text-[13px] text-[var(--color-fg-muted)]">
      <Loader2 size={15} aria-hidden className="animate-spin motion-reduce:animate-none" />{t('tools.loading')}
    </div>
  } else if (failed || !items.length) {
    body = <div className="flex min-h-24 flex-col items-center justify-center gap-1.5 px-3 py-4 text-center text-[13px] text-[var(--color-fg-muted)]">
      <p role="status">{failed ? t('tools.loadFailed') : group.items.length ? t('library.noMatches') : group.empty}</p>
      {failed ? (
        <button type="button" className={ACTION} onClick={group.retry}>{t('tools.retry')}</button>
      ) : !group.items.length && showDiscovery ? (
        <button type="button" className={ACTION} onClick={discover}><Compass size={15} aria-hidden />{t('library.goDiscover')}</button>
      ) : null}
    </div>
  } else {
    body = <ul className="space-y-0.5">
      {items.map((item) => (
        <li key={item.id} className="flex min-h-12 min-w-0 items-center gap-2 rounded-[11px] px-2 py-1.5 hover:bg-[var(--color-bg-muted)] focus-within:bg-[var(--color-bg-muted)]">
          <WorkCatalogLogo src={item.logo} name={item.name} seed={item.id} icon={item.icon} className="size-8 rounded-[9px]" />
          <div className="min-w-0 flex-1">
            <div className="truncate text-[13px] font-medium text-[var(--color-fg)]" title={item.name}>{item.name}</div>
            <div className="truncate text-[11.5px] text-[var(--color-fg-muted)]" title={item.description || item.source}>{item.source || item.description}</div>
          </div>
          {item.onUse && (
            <button type="button" className={`${ACTION} bg-[var(--color-surface)]`} disabled={!item.enabled || item.busy}
              aria-label={t('tools.useSkillNamed', { name: item.name })} onClick={item.onUse}>
              {t('tools.useSkill')}
            </button>
          )}
          <Switch className="border-0 bg-[var(--color-surface-sunken)]" checked={item.enabled} disabled={item.busy}
            aria-label={item.name} onCheckedChange={item.onToggle} />
        </li>
      ))}
    </ul>
  }

  return (
    <div data-work-tools-menu className="flex max-h-[min(28rem,70vh)] flex-col">
      <header className="flex h-9 shrink-0 items-center gap-1">
        <button type="button" ref={back} onClick={onBack} aria-label={t('tools.back')} data-work-tools-back
          className={`${ACTION} size-8 px-0`}>
          <ChevronLeft size={16} aria-hidden />
        </button>
        <h2 className="min-w-0 flex-1 truncate text-[13px] font-semibold text-[var(--color-fg)]">{group.title}</h2>
        {__AIVORY_DESKTOP_AGENT__ && (group.id === 'builtin' || group.items.length > 0) && (
          <button type="button" onClick={discover} className={ACTION}>
            <Settings2 size={14} aria-hidden />{t('tools.manage')}
          </button>
        )}
      </header>
      <div className="flex min-h-0 flex-1 flex-col gap-2 pt-1.5">
        <Input type="search" value={query} onChange={(event) => setQuery(event.target.value)}
          placeholder={t('tools.searchInstalled')} aria-label={t('tools.searchInstalled')}
          leadingIcon={<Search size={15} aria-hidden />}
          wrapperClassName="h-9 shrink-0 border-0 bg-[var(--color-bg-muted)] px-2.5 focus-within:bg-[var(--color-surface-sunken)] focus-within:ring-2 focus-within:ring-[var(--color-ring)]"
          className="text-[13px]" />
        <div className="min-h-0 overflow-y-auto overscroll-contain scrollbar-thin">{body}</div>
      </div>
    </div>
  )
}
