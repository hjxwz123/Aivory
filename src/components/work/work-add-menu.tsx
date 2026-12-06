import { useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { Blocks, ChevronRight, Globe, ImagePlus, Loader2, Paperclip, Plus, Settings2, Sparkles, Terminal, type IconComponent } from '@/components/icons'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Tooltip } from '@/components/ui/tooltip'
import { toast } from '@/hooks/use-toast'
import { agentCall, type WorkMcpView, type WorkSkillEntry } from '@/lib/desktop-agent'
import { cn } from '@/lib/utils'
import { workSkillDescription } from '@/lib/work-market'
import { builtinKey, setWorkToolEnabled, subscribeWorkTools, workToolsSnapshot } from '@/lib/work-tools'
import { useWorkLibrary } from './use-work-library'
import { WorkCatalogLogo } from './work-market-ui'
import { WORK_TOOL_BUILTINS, workBuiltinAvailable } from './work-tool-builtins'
import { WorkToolsPanel, type WorkToolGroupId, type WorkToolMenuGroup } from './work-tools-menu'

interface Action {
  onPick: () => void
  disabled?: boolean
  busy?: boolean
}

interface WorkAddMenuProps {
  disabled?: boolean
  images?: Action
  files?: Action
  connectors?: boolean
  onUseSkill?: (name: string) => void
}

function AddMenuRow({ id, icon: Icon, label, disabled, onClick, children }: {
  id: 'image' | 'file' | WorkToolGroupId
  icon: IconComponent
  label: string
  disabled?: boolean
  onClick: () => void
  children?: ReactNode
}) {
  return (
    <button type="button" data-work-add={id} onClick={onClick} disabled={disabled}
      className="interactive flex min-h-10 w-full min-w-0 items-center gap-2 rounded-[10px] px-2 text-left hover:bg-[var(--color-bg-muted)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)] disabled:opacity-45">
      <Icon size={17} className="shrink-0 text-[var(--color-fg-muted)]" aria-hidden />
      <span className="min-w-0 flex-1 truncate text-[13px] font-medium text-[var(--color-fg)]">{label}</span>
      {children}
      <ChevronRight size={14} className="shrink-0 text-[var(--color-fg-subtle)]" aria-hidden />
    </button>
  )
}

export function WorkAddMenu({ disabled, images, files, connectors, onUseSkill }: WorkAddMenuProps) {
  const { t, i18n } = useTranslation('work')
  const [open, setOpen] = useState(false)
  const [selectedGroup, setSelectedGroup] = useState<WorkToolGroupId | null>(null)
  const [updating, setUpdating] = useState(false)
  const content = useRef<HTMLDivElement>(null)
  const library = useWorkLibrary(__AIVORY_DESKTOP_AGENT__ && open && Boolean(connectors))
  const { catalog, off } = useSyncExternalStore(subscribeWorkTools, workToolsSnapshot)
  const groups: WorkToolMenuGroup[] = []
  if (!images && !files && !connectors) return null

  const close = () => { setOpen(false); setSelectedGroup(null) }
  const pick = (action: Action) => { close(); action.onPick() }
  const back = (id: WorkToolGroupId) => {
    setSelectedGroup(null)
    requestAnimationFrame(() => content.current?.querySelector<HTMLButtonElement>(`[data-work-add="${id}"]`)?.focus())
  }
  const toggleLocal = async (kind: 'connectors' | 'skills', name: string, enabled: boolean) => {
    if (updating) return
    setUpdating(true)
    try {
      if (kind === 'connectors') library.setConnectors(await agentCall<WorkMcpView>('mcp.setServer', { name, enabled }))
      else library.setInstalledSkills(await agentCall<WorkSkillEntry[]>('skills.setEnabled', { name, enabled }))
    } catch {
      toast.error(t('tools.toggleFailed'))
    } finally {
      setUpdating(false)
    }
  }

  if (connectors && __AIVORY_DESKTOP_AGENT__) {
    groups.push({
      id: 'connectors', title: t('tools.title'), icon: Blocks, empty: t('library.mineEmptyConnectors'),
      loading: !library.connectors, failed: library.connectorsFailed,
      retry: () => { void library.reloadConnectors() },
      items: (library.connectors?.local ?? []).map((server) => ({
        id: server.name, name: server.catalog?.title ?? server.name, description: server.description,
        source: t(server.catalog ? 'library.modelScope' : server.transport === 'stdio' ? 'library.localCommand' : 'library.remoteUrl'),
        logo: server.catalog?.logo, icon: server.catalog ? undefined : server.transport === 'stdio' ? Terminal : Globe,
        enabled: server.enabled, busy: updating,
        onToggle: (enabled) => { void toggleLocal('connectors', server.name, enabled) },
      })),
    }, {
      id: 'skills', title: t('tools.skills'), icon: Sparkles, empty: t('library.mineEmptySkills'),
      loading: !library.skills, failed: library.skillsFailed,
      retry: () => { void library.reloadSkills() },
      items: (library.skills?.installed ?? []).map((skill) => ({
        id: skill.name, name: skill.title, description: workSkillDescription(skill, i18n?.resolvedLanguage ?? i18n?.language),
        source: skill.descriptions ? '' : t(skill.catalog ? 'library.modelScope' : 'library.localSkill'),
        logo: skill.logo || skill.catalog?.logo, icon: skill.catalog ? undefined : Sparkles,
        enabled: skill.enabled, busy: updating,
        onToggle: (enabled) => { void toggleLocal('skills', skill.name, enabled) },
        onUse: onUseSkill ? () => { close(); onUseSkill(skill.name) } : undefined,
      })),
    })
  }
  if (connectors) {
    groups.push({
      id: 'builtin', title: t('tools.builtin'), icon: Settings2, empty: t('tools.emptyBuiltins'),
      items: WORK_TOOL_BUILTINS.filter(({ id }) => workBuiltinAvailable(catalog, id)).map(({ id, icon, title, body }) => ({
        id, icon, name: t(title), source: `Aivory · ${t(body)}`, description: t(body),
        enabled: !off.has(builtinKey(id)), onToggle: (enabled) => setWorkToolEnabled(builtinKey(id), enabled),
      })),
    })
  }
  const activeGroup = groups.find((group) => group.id === selectedGroup)

  return (
    <Popover open={open} onOpenChange={(value) => { if (value) setOpen(true); else close() }}>
      <Tooltip content={t('add.title')}>
        <PopoverTrigger asChild disabled={disabled}>
          <button type="button" aria-label={t('add.title')} data-work-add-menu
            className={cn(
              'interactive inline-flex size-8 shrink-0 items-center justify-center rounded-full text-[var(--color-fg-muted)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)] disabled:pointer-events-none disabled:opacity-40',
              'bg-[var(--color-tool-idle)] hover:text-[var(--color-fg)] data-[state=open]:text-[var(--color-fg)]',
            )}>
            {images?.busy || files?.busy ? <Loader2 size={15} aria-hidden className="animate-spin motion-reduce:animate-none" />
              : <Plus size={16} aria-hidden className="transition-transform duration-200 [[data-state=open]>&]:rotate-45" />}
          </button>
        </PopoverTrigger>
      </Tooltip>
      <PopoverContent ref={content} side="top" align="start" sideOffset={8} collisionPadding={12}
        className={cn('max-w-[calc(100vw-1.5rem)] border-0 p-2', activeGroup ? 'w-[23rem]' : 'w-[20.5rem]')}>
        {activeGroup ? (
          <WorkToolsPanel group={activeGroup} onBack={() => back(activeGroup.id)} onClose={close} />
        ) : (
          <div data-work-add-panel className="space-y-0.5">
            {images && <AddMenuRow id="image" icon={ImagePlus} label={t('add.image')} disabled={images.disabled} onClick={() => pick(images)} />}
            {files && <AddMenuRow id="file" icon={Paperclip} label={t('add.file')} disabled={files.disabled} onClick={() => pick(files)} />}
            {groups.map(({ id, title, icon, items, loading, failed }) => (
              <AddMenuRow key={id} id={id} icon={icon} label={title} onClick={() => setSelectedGroup(id)}>
                {items.length > 0 && (
                  <span className="inline-flex shrink-0 -space-x-1.5" aria-hidden>
                    {items.slice(0, 3).map((item) => (
                      <WorkCatalogLogo key={item.id} src={item.logo} name={item.name} seed={item.id} icon={item.icon}
                        className="size-6 rounded-[7px] text-[11px] shadow-[var(--shadow-xs)]" />
                    ))}
                  </span>
                )}
                {loading && !failed ? (
                  <Loader2 size={13} aria-label={t('tools.loading')} className="shrink-0 animate-spin text-[var(--color-fg-muted)] motion-reduce:animate-none" />
                ) : !failed || items.length > 0 ? (
                  <span className="shrink-0 text-[11.5px] tabular-nums text-[var(--color-fg-muted)]">
                    {t('add.enabledCount', { count: items.filter((item) => item.enabled).length })}
                  </span>
                ) : null}
              </AddMenuRow>
            ))}
          </div>
        )}
      </PopoverContent>
    </Popover>
  )
}
