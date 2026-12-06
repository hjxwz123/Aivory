import { useEffect, useId, useMemo, useState } from 'react'
import { Link, useLocation, useNavigate } from 'react-router-dom'
import { useTranslation } from 'react-i18next'
import '@/i18n/work-resources'
import './work.css'
import { ChevronRight, Folder, FolderOpen, Laptop, Loader2, Plus, Search, Settings2, X } from '@/components/icons'
import { SidebarNavItem } from '@/components/sidebar/sidebar'
import { SidebarDisclosure } from '@/components/sidebar/sidebar-disclosure'
import { useOpenSettings } from '@/hooks/use-open-settings'
import type { ApiDevice, ApiDeviceSession } from '@/api/devices'
import { cn } from '@/lib/utils'
import { detailKey, listenForDeviceUpdates, useRemoteWork } from '@/store/remote-work'
import { ModeSwitch } from './mode-switch'
import { compactTime } from './work-format'
import { workSidebarItems } from './work-sidebar-items'
import { parseRemoteWorkPath, rememberDevice, rememberedDevice, remoteWorkPath } from './remote-work-paths'

const EXPANSION_KEY = 'aivory.remoteWork.sidebar.expanded'

function expansionKey(deviceId: string, folder?: string): string {
  return JSON.stringify(folder === undefined ? [deviceId] : [deviceId, folder])
}

function readExpansion(): Record<string, boolean> {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(EXPANSION_KEY) ?? 'null')
    if (saved && typeof saved === 'object' && !Array.isArray(saved)) {
      return Object.fromEntries(Object.entries(saved).filter(([, value]) => typeof value === 'boolean'))
    }
    const previous: unknown = JSON.parse(localStorage.getItem('aivory.remoteWork.openDevices') ?? '[]')
    if (Array.isArray(previous)) {
      return Object.fromEntries(previous.filter((id): id is string => typeof id === 'string').map((id) => [expansionKey(id), true]))
    }
  } catch { /* Optional. */ }
  return {}
}

/** Web work mode sidebar: the account's computers, each with its mirrored tasks. */
export function RemoteWorkSidebar({ collapsed, onClose, search }: {
  collapsed: boolean
  onClose?: () => void
  search?: { value: string; onChange: (query: string) => void }
}) {
  const { t } = useTranslation('work')
  const location = useLocation()
  const navigate = useNavigate()
  const openSettings = useOpenSettings()
  const devices = useRemoteWork((s) => s.devices)
  const loaded = useRemoteWork((s) => s.devicesLoaded)
  const failed = useRemoteWork((s) => s.devicesFailed)
  const { deviceId: routeDevice, sessionId: activeSession } = parseRemoteWorkPath(location.pathname)
  const [expansion, setExpansion] = useState(readExpansion)
  const [searchExpansion, setSearchExpansion] = useState<Record<string, boolean>>({})
  const query = search?.value ?? ''
  const term = query.trim()
  const visibleExpansion = term ? searchExpansion : expansion
  const selected = routeDevice ?? rememberedDevice(devices)?.id ?? null

  useEffect(() => {
    listenForDeviceUpdates()
    void useRemoteWork.getState().loadDevices().catch(() => {})
  }, [])

  useEffect(() => { if (routeDevice) rememberDevice(routeDevice) }, [routeDevice])
  useEffect(() => {
    try { localStorage.setItem(EXPANSION_KEY, JSON.stringify(expansion)) } catch { /* Optional. */ }
  }, [expansion])

  const sorted = useMemo(
    () => [...devices].sort((a, b) => Number(b.online) - Number(a.online) || b.last_seen_at - a.last_seen_at),
    [devices],
  )
  const changeQuery = (value: string) => {
    if (value.trim() !== term) setSearchExpansion({})
    search?.onChange(value)
  }
  const setExpanded = (key: string, expanded: boolean) => {
    const update = term ? setSearchExpansion : setExpansion
    update((previous) => ({ ...previous, [key]: expanded }))
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col" data-work-sidebar="remote">
      <div className="flex shrink-0 flex-col gap-px px-2">
        <div className={cn('mb-1.5', collapsed && 'flex justify-center')}>
          <ModeSwitch mode="work" variant="sidebar" collapsed={collapsed} onNavigate={onClose} />
        </div>
        <SidebarNavItem
          icon={Plus}
          iconClassName="text-[var(--color-accent)]"
          label={t('sidebar.newTask')}
          collapsed={collapsed}
          active={!activeSession}
          to={selected ? remoteWorkPath(selected) : '/work'}
          onClick={onClose}
        />
        {!collapsed && search && (
          <label className="group/search mt-px flex h-8 items-center gap-2 rounded-[8px] px-2.5 text-[13px] text-[var(--color-fg-muted)] hover:bg-[var(--color-sidebar-hover)] focus-within:bg-[var(--color-sidebar-active)] focus-within:shadow-[var(--shadow-xs)] max-lg:h-[var(--tap-min)] max-sm:!h-9">
            <Search size={15} aria-hidden className="shrink-0" />
            <input type="search" autoFocus value={query} maxLength={120} onChange={(event) => changeQuery(event.target.value)}
              onKeyDown={(event) => { if (event.key === 'Escape' && query) { event.stopPropagation(); changeQuery('') } }}
              placeholder={t('sidebar.search')} aria-label={t('sidebar.search')}
              className="h-full min-w-0 flex-1 bg-transparent text-[var(--color-fg)] outline-none placeholder:text-[var(--color-fg-muted)] [&::-webkit-search-cancel-button]:hidden" />
            {query && (
              <button type="button" aria-label={t('sidebar.clearSearch')} onClick={() => changeQuery('')}
                className="inline-flex size-5 shrink-0 items-center justify-center rounded-full text-[var(--color-fg-subtle)] hover:bg-[var(--color-bg-muted)] hover:text-[var(--color-fg)]">
                <X size={12} aria-hidden />
              </button>
            )}
          </label>
        )}
      </div>

      {!collapsed ? (
        <div className="relative mt-2 min-h-0 flex-1 overflow-y-auto pb-2 scrollbar-thin">
          <h2 className="px-[18px] pb-1 pt-1.5 text-[12px] font-medium text-[var(--color-fg-subtle)]">{t('remote.devices')}</h2>
          {!loaded ? (
            <p className="inline-flex items-center gap-2 px-[18px] py-2 text-[12.5px] text-[var(--color-fg-subtle)]">
              <Loader2 size={12} aria-hidden className="animate-spin" />
              {t('sidebar.loading')}
            </p>
          ) : failed ? (
            <p className="px-[18px] py-2 text-[12.5px] text-[var(--color-fg-subtle)]">{t('remote.loadFailed')}</p>
          ) : sorted.length === 0 ? (
            <p className="px-[18px] py-2 text-[12.5px] leading-relaxed text-[var(--color-fg-subtle)]">{t('remote.noDevicesShort')}</p>
          ) : (
            sorted.map((device) => (
              <DeviceGroup
                key={device.id}
                device={device}
                selected={device.id === selected}
                activeSession={device.id === routeDevice ? activeSession : null}
                query={term}
                expansion={visibleExpansion}
                setExpanded={setExpanded}
                onSelect={() => { navigate(remoteWorkPath(device.id)); onClose?.() }}
                onNavigate={onClose}
              />
            ))
          )}
        </div>
      ) : <div className="flex-1" />}

      <div className="shrink-0 px-2 pb-1 pt-1">
        <SidebarNavItem icon={Settings2} label={t('remote.manageDevices')} collapsed={collapsed}
          onClick={() => { onClose?.(); openSettings('devices') }} />
      </div>
    </div>
  )
}

function DeviceGroup({ device, selected, activeSession, query, expansion, setExpanded, onSelect, onNavigate }: {
  device: ApiDevice
  selected: boolean
  activeSession: string | null
  query: string
  expansion: Record<string, boolean>
  setExpanded: (key: string, expanded: boolean) => void
  onSelect: () => void
  onNavigate?: () => void
}) {
  const { t } = useTranslation('work')
  const sessions = useRemoteWork((s) => s.sessions[device.id])
  const [failed, setFailed] = useState(false)
  const groupId = useId()
  const deviceKey = expansionKey(device.id)
  const expanded = expansion[deviceKey] ?? (selected || Boolean(query))

  useEffect(() => {
    if (!expanded) return
    useRemoteWork.getState().loadSessions(device.id).then(() => setFailed(false), () => setFailed(true))
  }, [expanded, device.id])

  const items = useMemo(() => {
    const term = query.toLowerCase()
    const matching = (sessions ?? []).filter((session) => !term || session.title.toLowerCase().includes(term) || session.workspace.toLowerCase().includes(term))
    return workSidebarItems(matching, (session) => session.scratch ? '' : session.workspace)
  }, [sessions, query])

  const renderSession = (session: ApiDeviceSession, inFolder = false) => (
    <RemoteSessionRow key={`session:${session.id}`} deviceId={device.id} session={session}
      inFolder={inFolder} active={session.id === activeSession} onSelect={onNavigate} />
  )

  const status = device.online ? t('remote.online') : t('remote.offline')
  return (
    <section className="pb-1" aria-label={device.name} data-remote-device={device.id}>
      <div className={cn(
        'group/device relative mx-2 my-px flex items-center rounded-[8px] interactive hover:bg-[var(--color-sidebar-hover)]',
      )}>
        <button type="button" onClick={onSelect} aria-current={selected ? 'true' : undefined}
          className="flex min-h-8 min-w-0 flex-1 items-center gap-2 rounded-[8px] py-1.5 pl-2.5 pr-8 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)] max-lg:min-h-[var(--tap-min)] max-sm:!min-h-9">
          <span className="relative inline-flex size-4 shrink-0 items-center justify-center text-[var(--color-fg-muted)]">
            <Laptop size={15} aria-hidden />
            <span aria-hidden className={cn('absolute -bottom-px -right-0.5 size-[7px] rounded-full ring-[1.5px] ring-[var(--color-sidebar-bg)]',
              device.online ? 'bg-[var(--color-success)]' : 'bg-[var(--color-fg-faint)]')} />
          </span>
          <span className={cn('min-w-0 flex-1 truncate text-[13px]', selected ? 'font-semibold text-[var(--color-fg)]' : 'font-medium text-[var(--color-fg-muted)] group-hover/device:text-[var(--color-fg)]')} title={device.name}>{device.name}</span>
          <span className="sr-only">{status}</span>
          {!expanded && device.session_count > 0 && <span className="shrink-0 text-[11.5px] tabular-nums text-[var(--color-fg-faint)]">{device.session_count}</span>}
        </button>
        <button type="button" onClick={() => setExpanded(deviceKey, !expanded)} aria-expanded={expanded} aria-controls={groupId} aria-label={t(expanded ? 'remote.collapse' : 'remote.expand', { name: device.name })}
          className="absolute right-1 top-1/2 inline-flex size-6 -translate-y-1/2 items-center justify-center rounded-[6px] text-[var(--color-fg-subtle)] hover:bg-[var(--color-bg-muted)] hover:text-[var(--color-fg)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)]">
          <ChevronRight size={13} aria-hidden className={cn('transition-transform duration-150 motion-reduce:transition-none', expanded && 'rotate-90')} />
        </button>
      </div>
      <SidebarDisclosure id={groupId} expanded={expanded}>
        {() => failed ? (
          <p className="py-1.5 pl-[38px] pr-3 text-[12px] text-[var(--color-fg-subtle)]">{t('remote.loadFailed')}</p>
        ) : !sessions ? (
          <p className="inline-flex items-center gap-2 py-1.5 pl-[38px] text-[12px] text-[var(--color-fg-subtle)]">
            <Loader2 size={11} aria-hidden className="animate-spin" />{t('sidebar.loading')}
          </p>
        ) : items.length === 0 ? (
          <p className="py-1.5 pl-[38px] pr-3 text-[12px] text-[var(--color-fg-subtle)]">{query ? t('sidebar.noMatch') : t('remote.noTasks')}</p>
        ) : items.map((item) => {
          if (item.kind === 'session') return renderSession(item.session)
          const { folder, sessions: rows } = item
          const key = expansionKey(device.id, folder)
          const folderExpanded = expansion[key] ?? true
          const folderId = `${groupId}-folder-${encodeURIComponent(folder)}`
          const FolderIcon = folderExpanded ? FolderOpen : Folder
          return (
            <div key={`folder:${folder}`} className="pt-0.5">
              <div className="mx-2">
                <button type="button" aria-expanded={folderExpanded} aria-controls={folderId} title={folder}
                  onClick={() => setExpanded(key, !folderExpanded)}
                  className="flex h-7 w-full items-center gap-1.5 rounded-[8px] pl-[22px] pr-2.5 text-left text-[11.5px] font-medium text-[var(--color-fg-subtle)] hover:bg-[var(--color-sidebar-hover)] hover:text-[var(--color-fg-muted)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)] max-lg:min-h-9">
                  <FolderIcon size={12} aria-hidden className="shrink-0" />
                  <span className="min-w-0 truncate">{folder}</span>
                  <ChevronRight size={12} aria-hidden className={cn('ml-auto shrink-0 transition-transform duration-150 motion-reduce:transition-none', folderExpanded && 'rotate-90')} />
                </button>
              </div>
              <SidebarDisclosure id={folderId} expanded={folderExpanded}>
                {() => rows.map((session) => renderSession(session, true))}
              </SidebarDisclosure>
            </div>
          )
        })}
      </SidebarDisclosure>
    </section>
  )
}

function RemoteSessionRow({ deviceId, session, inFolder, active, onSelect }: { deviceId: string; session: ApiDeviceSession; inFolder: boolean; active: boolean; onSelect?: () => void }) {
  const { t, i18n } = useTranslation('work')
  const title = session.title || t('session.untitled')
  const modified = new Date(session.modified_at || session.synced_at * 1000).toISOString()
  const unread = useRemoteWork((s) => Boolean(s.unread[detailKey(deviceId, session.id)])) && !active && !session.running
  return (
    <Link
      to={remoteWorkPath(deviceId, session.id)}
      onClick={onSelect}
      aria-current={active ? 'page' : undefined}
      className={cn(
        'group/work mx-2 my-px flex min-h-8 items-center gap-2 rounded-[8px] py-1.5 pr-2.5 interactive focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)] max-lg:min-h-[var(--tap-min)] max-sm:!min-h-9',
        inFolder ? 'pl-[38px]' : 'pl-[30px]',
        active ? 'bg-[var(--color-sidebar-active)] shadow-[var(--shadow-xs)]' : 'hover:bg-[var(--color-sidebar-hover)]',
      )}
    >
      <span title={title} className={cn('min-w-0 flex-1 truncate text-[13px] leading-5',
        active ? 'font-medium text-[var(--color-fg)]' : unread ? 'font-semibold text-[var(--color-fg)]' : 'text-[var(--color-fg-muted)] group-hover/work:text-[var(--color-fg)]')}>
        {title}
      </span>
      {session.running ? (
        <span role="status" aria-label={t('sidebar.running')} title={t('sidebar.running')} className="inline-flex size-4 shrink-0 items-center justify-center text-[var(--color-accent)]">
          <Loader2 size={12} aria-hidden className="animate-spin motion-reduce:animate-none" />
        </span>
      ) : unread ? (
        <span role="status" data-work-unread aria-label={t('sidebar.unread')} title={t('sidebar.unread')} className="inline-flex size-4 shrink-0 items-center justify-center">
          <span aria-hidden className="size-2 rounded-full bg-[var(--color-accent)]" />
        </span>
      ) : (
        <time dateTime={modified} className="shrink-0 text-[11.5px] tabular-nums text-[var(--color-fg-faint)] max-lg:hidden">
          {compactTime(modified, i18n.language)}
        </time>
      )}
    </Link>
  )
}

export default RemoteWorkSidebar
