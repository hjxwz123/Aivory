import { useCallback, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Cloud, Folder, Loader2, Sparkles } from '@/components/icons'
import { Button } from '@/components/ui/button'
import { Switch } from '@/components/ui/switch'
import { toast } from '@/hooks/use-toast'
import { agentCall, subscribeAgent, workspaceName, type WorkSkillEntry, type WorkSkillView } from '@/lib/desktop-agent'
import { workLibraryErrorKey } from './work-errors'
import { WorkImportDialog, WorkRemoveResource } from './work-library-dialog'
import { WorkResourceMenu, WorkResourceRow } from './work-library-ui'
import { WorkEmptyState, WorkNotice } from './work-ui'

export function WorkSkillsSettings({ query, importing, onCloseImport }: {
  query: string
  importing: boolean
  onCloseImport: () => void
}) {
  const { t } = useTranslation('work')
  const [view, setView] = useState<WorkSkillView | null>(null)
  const [failed, setFailed] = useState(false)
  const [busy, setBusy] = useState(false)
  const [removing, setRemoving] = useState<WorkSkillEntry | null>(null)

  const load = useCallback(async () => {
    try {
      setView(await agentCall<WorkSkillView>('skills.list'))
      setFailed(false)
    } catch { setFailed(true) }
  }, [])
  useEffect(() => {
    const refresh = () => void load()
    const unsubscribe = subscribeAgent((event) => {
      if (event.event === 'packages.changed' || (event.event === 'resources.changed' && event.data.skills)) refresh()
    })
    refresh()
    window.addEventListener('focus', refresh)
    return () => { unsubscribe(); window.removeEventListener('focus', refresh) }
  }, [load])

  const update = (installed: WorkSkillEntry[]) => {
    setView((current) => ({ installed, external: current?.external ?? [] }))
    setFailed(false)
  }
  const change = async (method: string, params: Record<string, unknown>) => {
    setBusy(true)
    try {
      update(await agentCall<WorkSkillEntry[]>(method, params))
      return true
    } catch (error) { toast.error(t(workLibraryErrorKey(error))); return false }
    finally { setBusy(false) }
  }
  const term = query.trim().toLowerCase()
  const matches = (...values: string[]) => values.some((value) => value.toLowerCase().includes(term))
  const installed = view?.installed.filter((skill) => matches(skill.title, skill.name, skill.description)) ?? []
  const external = view?.external.filter((skill) => matches(skill.name, skill.description, skill.cwd ?? '')) ?? []

  return (
    <>
      {failed ? (
        <WorkNotice tone="danger" action={<Button variant="ghost" size="xs" onClick={() => void load()}>{t('memory.retry')}</Button>}>
          {t('library.loadFailed')}
        </WorkNotice>
      ) : !view ? (
        <div role="status" aria-label={t('tools.loading')} className="flex h-24 items-center justify-center text-[var(--color-fg-faint)]">
          <Loader2 size={16} aria-hidden className="animate-spin motion-reduce:animate-none" />
        </div>
      ) : (
        <>
          {installed.length > 0 && (
            <ul className="quiet-list" aria-label={t('tools.skills')}>
              {installed.map((skill) => {
                const Icon = skill.source === 'account' ? Cloud : Sparkles
                return (
                  <WorkResourceRow key={skill.name} icon={<Icon size={16} aria-hidden />} name={skill.title} detail={skill.description}>
                    <Switch checked={skill.enabled} disabled={busy} aria-label={t('mcp.enable', { name: skill.title })}
                      onCheckedChange={(enabled) => void change('skills.setEnabled', { name: skill.name, enabled })} />
                    <WorkResourceMenu name={skill.title} busy={busy} onRemove={() => setRemoving(skill)} />
                  </WorkResourceRow>
                )
              })}
            </ul>
          )}
          {external.length > 0 && (
            <section className={installed.length ? 'mt-4' : ''}>
              <h2 className="mb-1 px-0.5 text-[13px] font-medium text-[var(--color-fg-muted)] sm:px-2">{t('library.externalSkills')}</h2>
              <ul className="quiet-list">
                {external.map((skill) => (
                  <WorkResourceRow key={skill.file} icon={<Folder size={16} aria-hidden />} name={skill.name} detail={skill.description}>
                    <span className="max-w-24 truncate text-xs text-[var(--color-fg-subtle)] sm:max-w-40" title={skill.cwd ?? undefined}>
                      {skill.cwd ? workspaceName(skill.cwd) : t('library.folderTasks')}
                    </span>
                  </WorkResourceRow>
                ))}
              </ul>
            </section>
          )}
          {!installed.length && !external.length && <WorkEmptyState icon={Sparkles} title={t(term ? 'library.noMatches' : 'library.noSkills')}
            description={term ? undefined : t('library.scope')} />}
        </>
      )}
      {importing && <WorkImportDialog kind="skill" installedIds={view?.installed.flatMap(({ accountId }) => accountId ? [accountId] : []) ?? []}
        onImport={update} onClose={onCloseImport} />}
      {removing && <WorkRemoveResource name={removing.title} busy={busy} onClose={() => setRemoving(null)} onRemove={() => {
        void change('skills.remove', { name: removing.name }).then((ok) => { if (ok) setRemoving(null) })
      }} />}
    </>
  )
}
