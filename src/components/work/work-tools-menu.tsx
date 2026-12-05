import { useSyncExternalStore, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { useNavigate } from 'react-router-dom'
import { AppWindow, Blocks, Bot, Brain, ChevronLeft, Image as ImageIcon, ListChecks, Plus, Settings2, Sparkles } from '@/components/icons'
import { Switch } from '@/components/ui/switch'
import { LucideGlyph } from '@/components/ui/lucide-icon'
import { useOpenSettings } from '@/hooks/use-open-settings'
import { userPermissions } from '@/lib/user-permissions'
import { builtinKey, serverKey, setWorkToolEnabled, skillKey, subscribeWorkTools, workToolsSnapshot, type WorkBuiltin, type WorkToolCatalog, type WorkToolServer } from '@/lib/work-tools'
import { ADD_PERSONAL_MCP_PATH, ADD_PERSONAL_SKILL_PATH } from '@/lib/work-tools-refresh'
import { useAuth } from '@/store/auth'

const serverSource = (server: WorkToolServer) =>
  server.connector_id ? 'tools.sourceConnector' : server.kind === 'usermcp' ? 'tools.sourceMine' : 'tools.sourceAdmin'

const BUILTINS: { id: WorkBuiltin; icon: typeof AppWindow; title: string; body: string }[] = [
  { id: 'artifacts', icon: AppWindow, title: 'tools.builtinArtifacts', body: 'tools.builtinArtifactsBody' },
  { id: 'image_generation', icon: ImageIcon, title: 'tools.builtinImages', body: 'tools.builtinImagesBody' },
  { id: 'memory', icon: Brain, title: 'tools.builtinMemory', body: 'tools.builtinMemoryBody' },
  { id: 'subagent', icon: Bot, title: 'tools.builtinSubagent', body: 'tools.builtinSubagentBody' },
  { id: 'todo', icon: ListChecks, title: 'tools.builtinTodo', body: 'tools.builtinTodoBody' },
]

/** Server-backed tools follow the member's features; memory, subagents and the todo list run on this computer. */
const builtinAvailable = (catalog: WorkToolCatalog, id: WorkBuiltin) =>
  id === 'artifacts' || id === 'image_generation' ? catalog.features?.[id] === true : __AIVORY_DESKTOP_AGENT__

/** How many connectors, skills and built-in tools are switched on. */
export function useWorkToolsCount() {
  const { catalog, off } = useSyncExternalStore(subscribeWorkTools, workToolsSnapshot)
  const builtins = BUILTINS.filter(({ id }) => builtinAvailable(catalog, id) && !off.has(builtinKey(id))).length
  return catalog.servers.filter((server) => !off.has(serverKey(server.id))).length
    + catalog.skills.filter((skill) => !off.has(skillKey(skill.id))).length + builtins
}

const ROW = 'flex min-h-11 cursor-pointer items-center gap-3 rounded-[12px] px-2.5 py-1.5 hover:bg-[var(--color-bg-muted)]'
const TILE = 'inline-flex size-8 shrink-0 items-center justify-center rounded-[10px] bg-[var(--color-bg-muted)] text-[var(--color-fg-muted)]'
const ADD_ROW = 'interactive flex w-full items-center gap-3 rounded-[12px] px-2.5 py-1.5 text-left text-[13px] text-[var(--color-fg-muted)] hover:bg-[var(--color-bg-muted)] hover:text-[var(--color-fg)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)]'

function Section({ title, action, children }: { title: string; action?: ReactNode; children: ReactNode }) {
  return (
    <section className="pb-1">
      <div className="flex h-8 items-center justify-between gap-2 px-2.5">
        <h3 className="text-[11.5px] font-medium text-[var(--color-fg-subtle)]">{title}</h3>
        {action}
      </div>
      {children}
    </section>
  )
}

function ToggleRow({ icon, name, detail, enabled, onChange, sourceId }: {
  icon: ReactNode
  name: string
  detail: string
  enabled: boolean
  onChange: (value: boolean) => void
  sourceId?: string
}) {
  return (
    <label className={ROW} data-state={enabled ? 'on' : 'off'}>
      <span className={TILE}>{icon}</span>
      <span className="min-w-0 flex-1">
        <span className={enabled ? 'block truncate text-[13px] font-medium text-[var(--color-fg)]' : 'block truncate text-[13px] font-medium text-[var(--color-fg-muted)]'}>{name}</span>
        <span className="block truncate text-[11.5px] text-[var(--color-fg-subtle)]" data-work-tools-source={sourceId}>{detail}</span>
      </span>
      <Switch checked={enabled} onCheckedChange={onChange} aria-label={name} />
    </label>
  )
}

/**
 * The connectors, MCP services, skills and built-in tools work mode shares
 * with chat mode, each with an on/off switch for this computer. Shown inside
 * the composer's "+" menu.
 */
export function WorkToolsPanel({ onBack, onClose }: { onBack?: () => void; onClose: () => void }) {
  const { t } = useTranslation('work')
  const openSettings = useOpenSettings()
  const navigate = useNavigate()
  const permissions = userPermissions(useAuth((state) => state.user))
  const canAddSkill = permissions.allow_skills && permissions.skills.mode === 'all'
  const go = (path: string) => { onClose(); navigate(path) }
  const manage = () => { onClose(); openSettings('connectors') }
  const { catalog, off, loaded } = useSyncExternalStore(subscribeWorkTools, workToolsSnapshot)
  const builtins = BUILTINS.filter(({ id }) => builtinAvailable(catalog, id))

  return (
    <div data-work-tools-menu className="flex max-h-[min(30rem,70vh)] flex-col">
      <header className="flex h-10 shrink-0 items-center gap-1 px-1">
        {onBack && (
          <button type="button" onClick={onBack} aria-label={t('tools.back')} data-work-tools-back
            className="interactive inline-flex size-7 items-center justify-center rounded-[8px] text-[var(--color-fg-muted)] hover:bg-[var(--color-bg-muted)] hover:text-[var(--color-fg)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)]">
            <ChevronLeft size={15} aria-hidden />
          </button>
        )}
        <h2 className="min-w-0 flex-1 truncate px-1 text-[13px] font-semibold text-[var(--color-fg)]">{t('tools.title')}</h2>
        <button type="button" onClick={manage}
          className="interactive inline-flex h-7 items-center gap-1 rounded-full px-2.5 text-[12px] text-[var(--color-fg-muted)] hover:bg-[var(--color-bg-muted)] hover:text-[var(--color-fg)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)]">
          <Settings2 size={12} aria-hidden />{t('tools.manage')}
        </button>
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain scrollbar-thin">
        {builtins.length > 0 && (
          <Section title={t('tools.builtin')}>
            {builtins.map(({ id, icon: Icon, title, body }) => (
              <ToggleRow key={id} icon={<Icon size={15} aria-hidden />} name={t(title)} detail={t(body)}
                enabled={!off.has(builtinKey(id))} onChange={(value) => setWorkToolEnabled(builtinKey(id), value)} />
            ))}
          </Section>
        )}
        <Section title={t('tools.connectors')}>
          {catalog.servers.length === 0 ? (
            <button type="button" onClick={manage}
              className="interactive mx-1 mb-1 flex w-[calc(100%-0.5rem)] items-center gap-3 rounded-[14px] bg-[var(--color-bg-muted)] px-3 py-3 text-left hover:bg-[var(--color-tool-idle)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)]">
              <span className="inline-flex size-9 shrink-0 items-center justify-center rounded-[11px] bg-[var(--color-surface)] text-[var(--color-accent)] shadow-[var(--shadow-xs)]"><Blocks size={16} aria-hidden /></span>
              <span className="min-w-0 flex-1">
                <span className="block text-[13px] font-medium text-[var(--color-fg)]">{loaded ? t('tools.emptyTitle') : t('tools.loading')}</span>
                <span className="block text-[12px] leading-snug text-[var(--color-fg-muted)]">{t('tools.emptyBody')}</span>
              </span>
            </button>
          ) : catalog.servers.map((server) => (
            <ToggleRow key={server.id} sourceId={server.id} name={server.name}
              icon={<LucideGlyph name={server.icon || 'Blocks'} size={15} aria-hidden />}
              detail={`${t(serverSource(server))} · ${t('tools.toolCount', { count: server.tools.length })}`}
              enabled={!off.has(serverKey(server.id))} onChange={(value) => setWorkToolEnabled(serverKey(server.id), value)} />
          ))}
        </Section>
        {catalog.skills.length > 0 && (
          <Section title={t('tools.skills')}>
            {catalog.skills.map((skill) => (
              <ToggleRow key={skill.id} sourceId={skill.id} name={skill.name}
                icon={skill.icon ? <LucideGlyph name={skill.icon} size={15} aria-hidden /> : <Sparkles size={15} aria-hidden />}
                detail={`${t(skill.source === 'user' ? 'tools.sourceMine' : 'tools.sourceAdmin')}${skill.description ? ` · ${skill.description}` : ''}`}
                enabled={!off.has(skillKey(skill.id))} onChange={(value) => setWorkToolEnabled(skillKey(skill.id), value)} />
            ))}
          </Section>
        )}
        <div className="flex flex-col pb-1">
          <button type="button" className={ADD_ROW} onClick={() => go(ADD_PERSONAL_MCP_PATH)} data-work-tools-add="mcp">
            <span className="inline-flex size-8 shrink-0 items-center justify-center rounded-[10px] text-[var(--color-fg-subtle)]"><Plus size={15} aria-hidden /></span>
            {t('tools.addMcp')}
          </button>
          {canAddSkill && (
            <button type="button" className={ADD_ROW} onClick={() => go(ADD_PERSONAL_SKILL_PATH)} data-work-tools-add="skill">
              <span className="inline-flex size-8 shrink-0 items-center justify-center rounded-[10px] text-[var(--color-fg-subtle)]"><Plus size={15} aria-hidden /></span>
              {t('tools.addSkill')}
            </button>
          )}
        </div>
        <p className="mx-1 mb-1 rounded-[12px] bg-[var(--color-bg-muted)] px-3 py-2.5 text-[11.5px] leading-snug text-[var(--color-fg-subtle)]">{t('tools.footnote')}</p>
      </div>
    </div>
  )
}
