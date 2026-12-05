import { useCallback, useEffect, useState, useSyncExternalStore } from 'react'
import { useTranslation } from 'react-i18next'
import { Bot, Box, Folder, FolderOpen, Loader2, ShieldCheck, Sparkles } from '@/components/icons'
import { SettingsRow, SettingsSection } from '@/components/settings/settings-section'
import { Button } from '@/components/ui/button'
import { Switch } from '@/components/ui/switch'
import { toast } from '@/hooks/use-toast'
import { agentCall, type WorkAgentDefinition, type WorkExtension, type WorkExtensionsCatalog } from '@/lib/desktop-agent'
import { setExtensionTrust, WORK_PACKAGES_CHANGED } from '@/lib/work-extensions'
import { builtinKey, setWorkToolEnabled, subscribeWorkTools, workToolsSnapshot } from '@/lib/work-tools'
import { cn } from '@/lib/utils'
import { ExtensionItem } from './work-extensions'

const GROUP = 'rounded-[20px] bg-[var(--color-bg-muted)] p-1.5'
const TILE = 'inline-flex size-7 shrink-0 items-center justify-center rounded-[9px] bg-[var(--color-surface)] text-[var(--color-fg-muted)] shadow-[var(--shadow-xs)]'

function GroupHeader({ icon: Icon, title, path, detail, onReveal }: { icon: typeof Folder; title: string; path?: string; detail?: string; onReveal?: () => void }) {
  const { t } = useTranslation('work')
  return (
    <div className="flex min-h-10 min-w-0 items-center gap-2.5 px-2 pb-1.5 pt-0.5">
      <span className={TILE}><Icon size={14} aria-hidden /></span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[13px] font-medium text-[var(--color-fg)]">{title}</span>
        {path && <span className="block truncate font-mono text-[11px] text-[var(--color-fg-subtle)]" title={path}>{path}</span>}
        {detail && <span className="block truncate text-[11.5px] text-[var(--color-fg-subtle)]" title={detail}>{detail}</span>}
      </span>
      {onReveal && (
        <Button variant="ghost" size="xs" leadingIcon={<FolderOpen size={13} aria-hidden />} onClick={onReveal}>{t('extensions.revealFolder')}</Button>
      )}
    </div>
  )
}

function AgentRow({ agent }: { agent: WorkAgentDefinition }) {
  const { t } = useTranslation('work')
  return (
    <li data-work-agent={agent.name} className="flex min-w-0 items-start gap-3 rounded-[16px] bg-[var(--color-surface)] px-3 py-2.5 shadow-[var(--shadow-xs)]">
      <span className="mt-0.5 inline-flex size-8 shrink-0 items-center justify-center rounded-[10px] bg-[var(--color-bg-muted)] text-[var(--color-accent)]">
        <Bot size={15} aria-hidden />
      </span>
      <span className="min-w-0 flex-1">
        <span className="flex min-w-0 items-center gap-1.5">
          <span className="truncate font-mono text-[13px] font-medium text-[var(--color-fg)]">{agent.name}</span>
          <span className="shrink-0 rounded-full bg-[var(--color-bg-muted)] px-1.5 text-[10.5px] leading-[18px] text-[var(--color-fg-muted)]">{t(`outputs.subagentSource.${agent.source}`)}</span>
        </span>
        {agent.description && <span className="mt-0.5 block text-[12.5px] leading-snug text-[var(--color-fg-muted)]">{agent.description}</span>}
        <span className="mt-1 block truncate text-[11.5px] text-[var(--color-fg-subtle)]">
          {agent.tools ? t('extensions.agentTools', { tools: agent.tools.join(', ') }) : t('extensions.agentAllTools')}
          {agent.model ? ` · ${agent.model}` : ''}
        </span>
      </span>
    </li>
  )
}

/** Settings → 扩展 (desktop only): the extensions switch and approvals, and the subagents. */
export function WorkExtensionsSettings() {
  const { t } = useTranslation('work')
  const [catalog, setCatalog] = useState<WorkExtensionsCatalog | null>(null)
  const [failed, setFailed] = useState(false)
  const [busy, setBusy] = useState<string | null>(null)
  const { off } = useSyncExternalStore(subscribeWorkTools, workToolsSnapshot)
  const subagents = !off.has(builtinKey('subagent'))
  const codemode = !off.has(builtinKey('codemode'))

  const load = useCallback(async () => {
    try {
      setCatalog(await agentCall<WorkExtensionsCatalog>('extensions.list'))
      setFailed(false)
    } catch {
      setFailed(true)
    }
  }, [])

  useEffect(() => {
    void load()
    const refresh = () => void load()
    window.addEventListener('focus', refresh)
    window.addEventListener(WORK_PACKAGES_CHANGED, refresh)
    return () => {
      window.removeEventListener('focus', refresh)
      window.removeEventListener(WORK_PACKAGES_CHANGED, refresh)
    }
  }, [load])

  const setEnabled = async (enabled: boolean) => {
    setBusy('switch')
    try {
      await agentCall('extensions.setEnabled', { enabled })
      setCatalog((current) => current && { ...current, enabled })
      toast.success(enabled ? t('extensions.enabledToast') : t('extensions.disabledToast'))
    } catch {
      toast.error(t('extensions.trustFailed'))
    } finally { setBusy(null) }
  }

  const setTrust = async (item: WorkExtension, trusted: boolean) => {
    setBusy(item.id)
    try {
      if (await setExtensionTrust(item, trusted, t)) toast.success(trusted ? t('extensions.trustedToast') : t('extensions.revokedToast'))
      await load()
    } finally { setBusy(null) }
  }

  const reveal = async (params: Record<string, string>, method = 'extensions.reveal') => {
    try { await agentCall(method, params) } catch { toast.error(t('memory.revealFailed')) }
  }

  const action = (item: WorkExtension) => item.status === 'invalid' ? null : item.status === 'trusted' ? (
    <Button size="xs" variant="ghost" loading={busy === item.id} disabled={busy !== null} onClick={() => void setTrust(item, false)} data-work-extension-revoke={item.name}>
      {t('extensions.revoke')}
    </Button>
  ) : (
    <Button size="xs" variant="secondary" loading={busy === item.id} disabled={busy !== null} onClick={() => void setTrust(item, true)} data-work-extension-trust={item.name}>
      {item.status === 'changed' ? t('extensions.trustAgain') : t('extensions.trust')}
    </Button>
  )

  if (failed) {
    return (
      <div className="flex items-center justify-between gap-3 rounded-[14px] bg-[var(--color-bg-muted)] px-3.5 py-3 text-[13px] text-[var(--color-fg-muted)]">
        {t('extensions.loadListFailed')}
        <Button variant="ghost" size="xs" onClick={() => void load()}>{t('memory.retry')}</Button>
      </div>
    )
  }
  if (!catalog) {
    return <div className="flex h-24 items-center justify-center text-[var(--color-fg-faint)]"><Loader2 size={16} aria-hidden className="animate-spin motion-reduce:animate-none" /></div>
  }

  const folderExtensions = catalog.folders.filter((folder) => folder.extensions.length > 0)
  const folderAgents = catalog.folders.filter((folder) => folder.agents.length > 0)

  return (
    <>
      <SettingsSection title={t('extensions.title')} description={t('extensions.body')}>
        <SettingsRow label={t('extensions.enabled')} description={t('extensions.enabledBody')}>
          <Switch checked={catalog.enabled} disabled={busy === 'switch'} onCheckedChange={(value) => void setEnabled(value)} aria-label={t('extensions.enabled')} data-work-extensions-switch />
        </SettingsRow>

        <ul className="mt-3 grid gap-1.5 rounded-[18px] bg-[var(--color-bg-muted)] px-3.5 py-3 text-[12.5px] leading-relaxed text-[var(--color-fg-muted)] sm:grid-cols-2" data-work-extension-safety>
          {(['approved', 'changes', 'tools', 'guarded'] as const).map((key) => (
            <li key={key} className="flex items-start gap-2">
              <ShieldCheck size={13} aria-hidden className="mt-[3px] shrink-0 text-[var(--color-success)]" />
              <span>{t(`extensions.safety.${key}`)}</span>
            </li>
          ))}
        </ul>

        <div className={cn(GROUP, 'mt-3', !catalog.enabled && 'opacity-75')} data-work-extensions-global>
          <GroupHeader icon={Sparkles} title={t('extensions.global')} path={catalog.extensionsDir} onReveal={() => void reveal({ folder: 'extensions' })} />
          {catalog.global.length ? (
            <div className="flex flex-col gap-1.5">
              {catalog.global.map((item) => <ExtensionItem key={item.id} item={item} action={action(item)} />)}
            </div>
          ) : <p className="px-2.5 pb-2 text-[12.5px] text-[var(--color-fg-muted)]">{t('extensions.noGlobal')}</p>}
        </div>

        {catalog.packages && catalog.packages.length > 0 && (
          <div className={cn(GROUP, 'mt-2', !catalog.enabled && 'opacity-75')} data-work-extensions-packages>
            <GroupHeader icon={Box} title={t('extensions.packages')} detail={t('extensions.packagesDetail')} />
            <div className="flex flex-col gap-1.5">
              {catalog.packages.map((item) => <ExtensionItem key={item.id} item={item} action={action(item)} />)}
            </div>
          </div>
        )}

        {folderExtensions.map((folder) => (
          <div key={folder.path} className={cn(GROUP, 'mt-2', !catalog.enabled && 'opacity-75')} data-work-extensions-folder={folder.name}>
            <GroupHeader icon={Folder} title={folder.name} path={`${folder.path}/.pi/extensions`} onReveal={() => void reveal({ path: folder.path }, 'workspaces.reveal')} />
            <div className="flex flex-col gap-1.5">
              {folder.extensions.map((item) => <ExtensionItem key={item.id} item={item} action={action(item)} />)}
            </div>
          </div>
        ))}
      </SettingsSection>

      <SettingsSection title={t('extensions.subagentsTitle')} description={t('extensions.subagentsBody')}>
        <SettingsRow label={t('extensions.subagentsEnabled')} description={t('extensions.subagentsEnabledBody')}>
          <Switch checked={subagents} onCheckedChange={(value) => setWorkToolEnabled(builtinKey('subagent'), value)} aria-label={t('extensions.subagentsEnabled')} data-work-subagents-switch />
        </SettingsRow>
        <div className={cn(GROUP, 'mt-3', !subagents && 'opacity-75')} data-work-agents>
          <GroupHeader icon={Bot} title={t('extensions.agents')} path={catalog.agentsDir} onReveal={() => void reveal({ folder: 'agents' })} />
          <ul className="flex flex-col gap-1.5">
            {catalog.agents.map((agent) => <AgentRow key={`${agent.source}:${agent.name}`} agent={agent} />)}
          </ul>
          <p className="px-2.5 pb-1.5 pt-2.5 text-[12px] leading-relaxed text-[var(--color-fg-subtle)]">{t('extensions.agentsHint')}</p>
        </div>
        {folderAgents.map((folder) => (
          <div key={folder.path} className={cn(GROUP, 'mt-2', !subagents && 'opacity-75')} data-work-agents-folder={folder.name}>
            <GroupHeader icon={Folder} title={folder.name} path={`${folder.path}/.pi/agents`} />
            <ul className="flex flex-col gap-1.5">
              {folder.agents.map((agent) => <AgentRow key={agent.name} agent={agent} />)}
            </ul>
            <p className="px-2.5 pb-1.5 pt-2.5 text-[12px] leading-relaxed text-[var(--color-fg-subtle)]">{t('extensions.folderAgentsHint')}</p>
          </div>
        ))}
        <div className="mt-3 flex flex-wrap items-center gap-1.5 text-[12px] text-[var(--color-fg-muted)]">
          <span>{t('extensions.workflows')}</span>
          {['implement', 'scout-and-plan', 'implement-and-review'].map((name) => (
            <code key={name} className="rounded-full bg-[var(--color-bg-muted)] px-2 py-0.5 font-mono text-[11.5px] text-[var(--color-fg)]">/{name}</code>
          ))}
        </div>
      </SettingsSection>

      <SettingsSection title={t('extensions.codemodeTitle')} description={t('extensions.codemodeBody')}>
        <SettingsRow label={t('extensions.codemodeEnabled')} description={t('extensions.codemodeEnabledBody')}>
          <Switch checked={codemode} onCheckedChange={(value) => setWorkToolEnabled(builtinKey('codemode'), value)} aria-label={t('extensions.codemodeEnabled')} data-work-codemode-switch />
        </SettingsRow>
      </SettingsSection>
    </>
  )
}

export default WorkExtensionsSettings
