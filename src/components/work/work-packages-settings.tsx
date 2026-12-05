import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { Box, Download, GitBranch, Loader2, RefreshCw, Trash2 } from '@/components/icons'
import { SettingsSection } from '@/components/settings/settings-section'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { toast } from '@/hooks/use-toast'
import { agentCall, subscribeAgent, type WorkPackage, type WorkPackagesView } from '@/lib/desktop-agent'
import { WORK_PACKAGES_CHANGED } from '@/lib/work-extensions'

const GROUP = 'rounded-[20px] bg-[var(--color-bg-muted)] p-1.5'
const CARD = 'rounded-[16px] bg-[var(--color-surface)] px-3 py-2.5 shadow-[var(--shadow-xs)]'
const SOURCE = /^(?:npm:\S+|git:\S+|https:\/\/\S+)$/

function PackageRow({ item, busy, running, onUpdate, onRemove }: {
  item: WorkPackage
  busy: boolean
  running: boolean
  onUpdate: () => void
  onRemove: () => void
}) {
  const { t } = useTranslation('work')
  const Icon = item.source.startsWith('npm:') ? Box : GitBranch
  const parts = (['extensions', 'skills', 'prompts', 'themes'] as const)
    .filter((kind) => item[kind] > 0)
    .map((kind) => t(`packages.counts.${kind}`, { count: item[kind] }))
  return (
    <li className={CARD} data-work-package={item.source}>
      <div className="flex min-w-0 items-center gap-2.5">
        <span className="inline-flex size-8 shrink-0 items-center justify-center rounded-[10px] bg-[var(--color-bg-muted)] text-[var(--color-fg-muted)]">
          {running ? <Loader2 size={15} aria-hidden className="animate-spin motion-reduce:animate-none" /> : <Icon size={15} aria-hidden />}
        </span>
        <span className="min-w-0 flex-1">
          <span className="block truncate font-mono text-[13px] font-medium text-[var(--color-fg)]" title={item.source}>{item.source}</span>
          <span className="block truncate text-[11.5px] text-[var(--color-fg-subtle)]">
            {!item.installed ? t('packages.missing') : parts.length ? parts.join(' · ') : t('packages.empty')}
          </span>
        </span>
        <Button size="xs" variant="ghost" disabled={busy} onClick={onUpdate} aria-label={t('packages.update', { source: item.source })} leadingIcon={<RefreshCw size={13} aria-hidden />} />
        <Button size="xs" variant="ghost" disabled={busy} onClick={onRemove} aria-label={t('packages.remove', { source: item.source })} leadingIcon={<Trash2 size={13} aria-hidden />} />
      </div>
    </li>
  )
}

/** Settings → 扩展 → 包 (desktop only): Pi packages from npm or git. */
export function WorkPackagesSettings() {
  const { t } = useTranslation('work')
  const [view, setView] = useState<WorkPackagesView | null>(null)
  const [failed, setFailed] = useState(false)
  const [source, setSource] = useState('')
  const translate = useRef(t)
  translate.current = t

  const load = useCallback(async () => {
    try {
      setView(await agentCall<WorkPackagesView>('packages.list'))
      setFailed(false)
    } catch {
      setFailed(true)
    }
  }, [])

  useEffect(() => {
    void load()
    const refresh = () => void load()
    window.addEventListener('focus', refresh)
    const stop = subscribeAgent((message) => {
      if (message.event !== 'packages.changed') return
      const { data } = message
      const tr = translate.current
      setView({ packages: data.packages, busy: data.busy })
      const name = data.source ?? tr('packages.all')
      if (data.ok) toast.success(tr(`packages.done.${data.action}`, { source: name }))
      else toast.error(tr('packages.failed', { source: name, error: data.error ?? '' }))
      window.dispatchEvent(new Event(WORK_PACKAGES_CHANGED))
    })
    return () => {
      window.removeEventListener('focus', refresh)
      stop()
    }
  }, [load])

  const start = async (method: string, params: Record<string, unknown>) => {
    try {
      setView(await agentCall<WorkPackagesView>(method, params))
      return true
    } catch (error) {
      toast.error(error instanceof Error && error.message ? error.message : t('packages.startFailed'))
      return false
    }
  }

  const install = async (event: FormEvent) => {
    event.preventDefault()
    const value = source.trim()
    if (SOURCE.test(value) && await start('packages.install', { source: value })) setSource('')
  }

  if (failed) {
    return (
      <div className="flex items-center justify-between gap-3 rounded-[14px] bg-[var(--color-bg-muted)] px-3.5 py-3 text-[13px] text-[var(--color-fg-muted)]">
        {t('packages.loadFailed')}
        <Button variant="ghost" size="xs" onClick={() => void load()}>{t('memory.retry')}</Button>
      </div>
    )
  }
  if (!view) {
    return <div className="flex h-20 items-center justify-center text-[var(--color-fg-faint)]"><Loader2 size={16} aria-hidden className="animate-spin motion-reduce:animate-none" /></div>
  }

  const running = view.busy[0] ?? null
  const busy = view.busy.length > 0
  const installing = view.busy.filter((item) => item.action === 'install' && !view.packages.some((pkg) => pkg.source === item.source))

  return (
    <SettingsSection title={t('packages.title')} description={t('packages.body')}>
      <div className={GROUP} data-work-packages>
        <div className="flex min-h-10 min-w-0 items-center gap-2.5 px-2 pb-1.5 pt-0.5">
          <span className="min-w-0 flex-1 text-[12.5px] text-[var(--color-fg-muted)]">
            {running ? t(`packages.running.${running.action}`, { source: running.source ?? t('packages.all') }) : t('packages.installed', { count: view.packages.length })}
          </span>
          {view.packages.length > 0 && (
            <Button variant="ghost" size="xs" disabled={busy} onClick={() => void start('packages.update', {})} leadingIcon={<RefreshCw size={13} aria-hidden />} data-work-packages-update-all>
              {t('packages.updateAll')}
            </Button>
          )}
        </div>
        <ul className="flex flex-col gap-1.5">
          {view.packages.map((item) => (
            <PackageRow key={item.source} item={item} busy={busy}
              running={Boolean(running && (running.source === item.source || running.source === null))}
              onUpdate={() => void start('packages.update', { source: item.source })}
              onRemove={() => void start('packages.remove', { source: item.source })} />
          ))}
          {installing.map((item) => (
            <li key={`installing:${item.source}`} className={CARD} data-work-package-installing={item.source}>
              <div className="flex min-w-0 items-center gap-2.5">
                <span className="inline-flex size-8 shrink-0 items-center justify-center rounded-[10px] bg-[var(--color-bg-muted)] text-[var(--color-fg-muted)]">
                  <Loader2 size={15} aria-hidden className="animate-spin motion-reduce:animate-none" />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-mono text-[13px] font-medium text-[var(--color-fg)]">{item.source}</span>
                  <span className="block truncate text-[11.5px] text-[var(--color-fg-subtle)]">{t('packages.installing')}</span>
                </span>
              </div>
            </li>
          ))}
          <li>
            <form onSubmit={(event) => void install(event)} className={`${CARD} flex flex-col gap-2`} data-work-packages-add>
              <div className="flex min-w-0 flex-col gap-1.5 sm:flex-row">
                <Input value={source} onChange={(event) => setSource(event.target.value)} spellCheck={false}
                  placeholder="npm:@scope/pi-tools  ·  git:github.com/user/repo" aria-label={t('packages.source')}
                  invalid={Boolean(source.trim()) && !SOURCE.test(source.trim())}
                  wrapperClassName="h-8 min-w-0 flex-1 rounded-[9px] px-2.5" className="font-mono text-[12.5px]" />
                <Button type="submit" size="sm" variant="secondary" disabled={!SOURCE.test(source.trim())} leadingIcon={<Download size={13} aria-hidden />}>
                  {t('packages.install')}
                </Button>
              </div>
              <p className="text-[11.5px] leading-snug text-[var(--color-fg-subtle)]">{t('packages.hint')}</p>
            </form>
          </li>
        </ul>
      </div>
    </SettingsSection>
  )
}

export default WorkPackagesSettings
