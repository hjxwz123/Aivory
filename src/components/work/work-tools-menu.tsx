import { useState, useSyncExternalStore } from 'react'
import { useTranslation } from 'react-i18next'
import { useNavigate } from 'react-router-dom'
import { Blocks, ChevronDown, Plus, Settings2, Sparkles } from '@/components/icons'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Switch } from '@/components/ui/switch'
import { Tooltip } from '@/components/ui/tooltip'
import { LucideGlyph } from '@/components/ui/lucide-icon'
import { useOpenSettings } from '@/hooks/use-open-settings'
import { userPermissions } from '@/lib/user-permissions'
import { cn } from '@/lib/utils'
import { serverKey, setWorkToolEnabled, skillKey, subscribeWorkTools, workToolsSnapshot, type WorkToolServer } from '@/lib/work-tools'
import { ADD_PERSONAL_MCP_PATH, ADD_PERSONAL_SKILL_PATH } from '@/lib/work-tools-refresh'
import { useAuth } from '@/store/auth'
import { COMPOSER_CHIP } from './work-format'

const serverSource = (server: WorkToolServer) =>
  server.connector_id ? 'tools.sourceConnector' : server.kind === 'usermcp' ? 'tools.sourceMine' : 'tools.sourceAdmin'

const ADD_ROW = 'interactive flex w-full items-center gap-2.5 rounded-[10px] px-2 py-1.5 text-left text-[13px] text-[var(--color-fg-muted)] hover:bg-[var(--color-bg-muted)] hover:text-[var(--color-fg)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)]'

/**
 * Composer chip listing the connectors, MCP services and skills work mode
 * shares with chat mode (administrator-provided and the member's own), each
 * with an on/off switch for this computer. Personal MCP services and skills
 * are added in the same library page chat mode uses.
 */
export function WorkToolsMenu({ disabled }: { disabled?: boolean }) {
  const { t } = useTranslation('work')
  const openSettings = useOpenSettings()
  const navigate = useNavigate()
  const [open, setOpen] = useState(false)
  const permissions = userPermissions(useAuth((state) => state.user))
  const canAddSkill = permissions.allow_skills && permissions.skills.mode === 'all'
  const go = (path: string) => { setOpen(false); navigate(path) }
  const { catalog, off, loaded } = useSyncExternalStore(subscribeWorkTools, workToolsSnapshot)
  const servers = catalog.servers
  const skills = catalog.skills
  const activeServers = servers.filter((server) => !off.has(serverKey(server.id))).length
  const activeSkills = skills.filter((skill) => !off.has(skillKey(skill.id))).length
  const count = activeServers + activeSkills
  const label = count ? t('tools.active', { count }) : t('tools.title')

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <Tooltip content={t('tools.hint')}>
        <PopoverTrigger asChild disabled={disabled}>
          <button type="button" aria-label={`${t('tools.title')}: ${label}`} data-work-tools
            className={cn(COMPOSER_CHIP, count ? 'text-[var(--color-fg)] hover:bg-[var(--color-bg-muted)]' : 'text-[var(--color-fg-muted)] hover:bg-[var(--color-bg-muted)] hover:text-[var(--color-fg)]')}>
            <Blocks size={14} aria-hidden className={cn('shrink-0', count ? 'text-[var(--color-accent)]' : '')} />
            <span className="min-w-0 truncate max-sm:hidden">{label}</span>
            <ChevronDown size={12} aria-hidden className="shrink-0 opacity-70" />
          </button>
        </PopoverTrigger>
      </Tooltip>
      <PopoverContent side="top" align="start" collisionPadding={12} className="w-[21rem] max-w-[calc(100vw-2rem)] p-1.5" data-work-tools-menu>
        <div className="flex items-center justify-between gap-2 px-2 pb-1 pt-1.5">
          <span className="text-[12px] font-medium text-[var(--color-fg-muted)]">{t('tools.connectors')}</span>
          <button type="button" onClick={() => { setOpen(false); openSettings('connectors') }}
            className="interactive inline-flex h-6 items-center gap-1 rounded-full px-2 text-[12px] text-[var(--color-fg-muted)] hover:bg-[var(--color-bg-muted)] hover:text-[var(--color-fg)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)]">
            <Settings2 size={12} aria-hidden />{t('tools.manage')}
          </button>
        </div>
        <div className="max-h-[min(22rem,50vh)] overflow-y-auto">
          {servers.length === 0 ? (
            <button type="button" onClick={() => { setOpen(false); openSettings('connectors') }}
              className="interactive mx-0.5 mb-1 flex w-[calc(100%-0.25rem)] items-center gap-2.5 rounded-[12px] bg-[var(--color-bg-muted)] px-3 py-2.5 text-left hover:bg-[var(--color-tool-idle)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)]">
              <span className="inline-flex size-8 shrink-0 items-center justify-center rounded-[10px] bg-[var(--color-surface)] text-[var(--color-accent)] shadow-[var(--shadow-xs)]"><Blocks size={15} aria-hidden /></span>
              <span className="min-w-0 flex-1">
                <span className="block text-[13px] font-medium text-[var(--color-fg)]">{loaded ? t('tools.emptyTitle') : t('tools.loading')}</span>
                <span className="block text-[12px] leading-snug text-[var(--color-fg-muted)]">{t('tools.emptyBody')}</span>
              </span>
            </button>
          ) : servers.map((server) => {
            const enabled = !off.has(serverKey(server.id))
            return (
              <label key={server.id} className="flex cursor-pointer items-center gap-2.5 rounded-[10px] px-2 py-1.5 hover:bg-[var(--color-bg-muted)]">
                <span className="inline-flex size-7 shrink-0 items-center justify-center rounded-[8px] bg-[var(--color-bg-muted)] text-[var(--color-fg-muted)]">
                  <LucideGlyph name={server.icon || 'Blocks'} size={14} aria-hidden />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[13px] text-[var(--color-fg)]">{server.name}</span>
                  <span className="block truncate text-[11.5px] text-[var(--color-fg-muted)]" data-work-tools-source={server.id}>{t(serverSource(server))} · {t('tools.toolCount', { count: server.tools.length })}</span>
                </span>
                <Switch checked={enabled} onCheckedChange={(value) => setWorkToolEnabled(serverKey(server.id), value)} aria-label={server.name} />
              </label>
            )
          })}
          {skills.length > 0 && (
            <>
              <div className="px-2 pb-1 pt-2.5 text-[12px] font-medium text-[var(--color-fg-muted)]">{t('tools.skills')}</div>
              {skills.map((skill) => {
                const enabled = !off.has(skillKey(skill.id))
                return (
                  <label key={skill.id} className="flex cursor-pointer items-center gap-2.5 rounded-[10px] px-2 py-1.5 hover:bg-[var(--color-bg-muted)]">
                    <span className="inline-flex size-7 shrink-0 items-center justify-center rounded-[8px] bg-[var(--color-bg-muted)] text-[var(--color-fg-muted)]">
                      {skill.icon ? <LucideGlyph name={skill.icon} size={14} aria-hidden /> : <Sparkles size={14} aria-hidden />}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[13px] text-[var(--color-fg)]">{skill.name}</span>
                      <span className="block truncate text-[11.5px] text-[var(--color-fg-muted)]" data-work-tools-source={skill.id}>
                        {t(skill.source === 'user' ? 'tools.sourceMine' : 'tools.sourceAdmin')}{skill.description ? ` · ${skill.description}` : ''}
                      </span>
                    </span>
                    <Switch checked={enabled} onCheckedChange={(value) => setWorkToolEnabled(skillKey(skill.id), value)} aria-label={skill.name} />
                  </label>
                )
              })}
            </>
          )}
        </div>
        <div className="mt-1 flex flex-col pt-1">
          <button type="button" className={ADD_ROW} onClick={() => go(ADD_PERSONAL_MCP_PATH)} data-work-tools-add="mcp">
            <span className="inline-flex size-7 shrink-0 items-center justify-center rounded-[8px] bg-[var(--color-bg-muted)]"><Plus size={14} aria-hidden /></span>
            {t('tools.addMcp')}
          </button>
          {canAddSkill && (
            <button type="button" className={ADD_ROW} onClick={() => go(ADD_PERSONAL_SKILL_PATH)} data-work-tools-add="skill">
              <span className="inline-flex size-7 shrink-0 items-center justify-center rounded-[8px] bg-[var(--color-bg-muted)]"><Plus size={14} aria-hidden /></span>
              {t('tools.addSkill')}
            </button>
          )}
        </div>
        <p className="px-2 pb-1 pt-1.5 text-[11.5px] leading-snug text-[var(--color-fg-subtle)]">{t('tools.footnote')}</p>
      </PopoverContent>
    </Popover>
  )
}
