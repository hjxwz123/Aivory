import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Navigate, useNavigate, useParams } from 'react-router-dom'
import { useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'
import '@/i18n/work-resources'
import '@/components/work/work.css'
import {
  ArrowDown, Check, ChevronDown, Code2, Download, FileText, Folder, Globe, Laptop, Loader2, Menu, Settings2, ShieldCheck, type IconComponent,
} from '@/components/icons'
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Tooltip } from '@/components/ui/tooltip'
import { ModeSwitch } from '@/components/work/mode-switch'
import { QueuedMessages, WorkComposer } from '@/components/work/work-composer'
import { COMPOSER_CHIP, compactTime } from '@/components/work/work-format'
import { WorkSessionShare } from '@/components/work/work-session-share'
import { WorkTranscript } from '@/components/work/work-transcript'
import { WorkNotice } from '@/components/work/work-ui'
import { rememberDevice, rememberedDevice, remoteWorkPath } from '@/components/work/remote-work-paths'
import { ApiError } from '@/api/client'
import { desktopDownloadConfig } from '@/api/desktop-update'
import type { ApiDevice } from '@/api/devices'
import { useOpenSettings } from '@/hooks/use-open-settings'
import { toast } from '@/hooks/use-toast'
import type { WorkMessage, WorkSessionView, WorkStream } from '@/lib/desktop-agent'
import type { MirrorView } from '@/lib/device-mirror'
import { cn } from '@/lib/utils'
import { useAuth } from '@/store/auth'
import { detailKey, listenForDeviceUpdates, useRemoteWork } from '@/store/remote-work'
import { useUI } from '@/store/ui'
import { useWorkspaces } from '@/store/workspaces'

const EMPTY_STREAM: WorkStream = { message: null, tools: [] }
const REMOTE_ERRORS = new Set([
  'device_offline', 'device_timeout', 'device_rejected', 'session_busy', 'session_read_only', 'session_not_found',
  'session_not_open', 'model_not_found', 'cwd_missing', 'unavailable', 'device_not_found',
])

function remoteErrorMessage(t: TFunction, error: unknown): string {
  if (error instanceof ApiError) {
    if (REMOTE_ERRORS.has(error.message)) return t(`remote.errors.${error.message}`)
    if (error.status === 429) return t('remote.errors.rate_limited')
  }
  return t('remote.errors.generic')
}

/** /work, /work/:deviceId and /work/:deviceId/:sessionId on the web. */
export default function RemoteWorkRoute() {
  const { deviceId, sessionId } = useParams()
  const personal = useWorkspaces((s) => !s.activeId && !s.lockedWorkspaceId)

  useEffect(() => {
    listenForDeviceUpdates()
    void useRemoteWork.getState().loadDevices().catch(() => {})
  }, [])

  useEffect(() => {
    if (deviceId) rememberDevice(deviceId)
    useRemoteWork.getState().setActive(deviceId ? { deviceId, sessionId: sessionId ?? null } : null)
    return () => useRemoteWork.getState().setActive(null)
  }, [deviceId, sessionId])

  // Both pages render one combined mobile bar (menu + title), so the layout drops its own.
  useEffect(() => {
    useUI.getState().setPageOwnsTopBar(true)
    return () => useUI.getState().setPageOwnsTopBar(false)
  }, [])

  if (!personal) return <Navigate to="/" replace />
  return deviceId && sessionId
    ? <RemoteSessionPage key={`${deviceId}/${sessionId}`} deviceId={deviceId} sessionId={sessionId} />
    : <RemoteHome deviceId={deviceId ?? null} />
}

function MenuButton() {
  const { t } = useTranslation('chat')
  return (
    <button
      type="button"
      aria-label={t('commandMenu.actions.toggleSidebar')}
      onClick={() => useUI.getState().setNavOpen(true)}
      className="interactive inline-flex size-[var(--tap-min)] shrink-0 items-center justify-center rounded-[10px] text-[var(--color-fg-muted)] hover:bg-[var(--color-bg-muted)] hover:text-[var(--color-fg)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)] lg:hidden max-sm:size-10 max-sm:rounded-[8px]"
    >
      <Menu size={17} aria-hidden />
    </button>
  )
}

function StatusDot({ online, className }: { online: boolean; className?: string }) {
  return <span aria-hidden className={cn('size-1.5 shrink-0 rounded-full', online ? 'bg-[var(--color-success)]' : 'bg-[var(--color-fg-faint)]', className)} />
}

function greetingKey(): 'morning' | 'afternoon' | 'evening' | 'stillUp' {
  const hour = new Date().getHours()
  if (hour < 5) return 'stillUp'
  if (hour < 12) return 'morning'
  if (hour < 18) return 'afternoon'
  if (hour < 22) return 'evening'
  return 'stillUp'
}

const SUGGESTIONS: ReadonlyArray<{ id: string; icon: IconComponent }> = [
  { id: 'script', icon: Code2 },
  { id: 'page', icon: Globe },
  { id: 'report', icon: FileText },
]

function DeviceChip({ devices, current, onSelect }: { devices: ApiDevice[]; current: ApiDevice; onSelect: (id: string) => void }) {
  const { t } = useTranslation('work')
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button type="button" aria-label={t('remote.chooseDevice')} data-remote-device-chip
          className={cn(COMPOSER_CHIP, 'bg-[var(--color-tool-selection-soft)] text-[var(--color-tool-selection-text)] hover:bg-[var(--color-tool-selection)]/15')}>
          <Laptop size={14} aria-hidden className="shrink-0" />
          <span className="min-w-0 truncate">{current.name}</span>
          <StatusDot online={current.online} />
          <ChevronDown size={12} aria-hidden className="shrink-0 opacity-70" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent side="top" align="start" collisionPadding={12} className="w-[18rem] max-w-[calc(100vw-2rem)]">
        <DropdownMenuLabel>{t('remote.devices')}</DropdownMenuLabel>
        <div className="max-h-64 overflow-y-auto">
          {devices.map((device) => (
            <DropdownMenuItem key={device.id} onSelect={() => onSelect(device.id)}>
              <Laptop size={14} aria-hidden />
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="truncate">{device.name}</span>
                <span className="inline-flex items-center gap-1.5 text-[12px] text-[var(--color-fg-subtle)]">
                  <StatusDot online={device.online} />
                  {device.online ? t('remote.online') : t('remote.offline')}
                </span>
              </span>
              {device.id === current.id && <Check size={14} aria-hidden className="shrink-0" />}
            </DropdownMenuItem>
          ))}
        </div>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

function RemoteHome({ deviceId }: { deviceId: string | null }) {
  const { t } = useTranslation(['work', 'chat'])
  const navigate = useNavigate()
  const openSettings = useOpenSettings()
  const user = useAuth((s) => s.user)
  const devices = useRemoteWork((s) => s.devices)
  const loaded = useRemoteWork((s) => s.devicesLoaded)
  const failed = useRemoteWork((s) => s.devicesFailed)
  const [prefill, setPrefill] = useState<{ text: string; key: number }>()
  const device = devices.find((item) => item.id === deviceId) ?? (deviceId ? null : rememberedDevice(devices))

  const firstName = (user?.name || user?.email?.split('@')[0] || 'friend').split(' ')[0]
  const greeting = useMemo(
    () => t('chat:greeting.format', { greeting: t(`chat:greeting.${greetingKey()}`), name: firstName, defaultValue: '{{greeting}}, {{name}}.' }),
    [t, firstName],
  )

  const submit = async (text: string) => {
    if (!device) return false
    try {
      const sessionId = await useRemoteWork.getState().send(device.id, text)
      if (sessionId) navigate(remoteWorkPath(device.id, sessionId))
      void useRemoteWork.getState().loadSessions(device.id).catch(() => {})
      return true
    } catch (error) {
      toast.error(remoteErrorMessage(t, error))
      if (error instanceof ApiError && error.message === 'device_offline') void useRemoteWork.getState().loadDevices().catch(() => {})
      return false
    }
  }

  let body
  if (!loaded) {
    body = <div className="flex justify-center py-10 text-[var(--color-fg-subtle)]"><Loader2 size={18} aria-hidden className="animate-spin" /></div>
  } else if (failed) {
    body = <WorkNotice tone="danger">{t('remote.loadFailed')}</WorkNotice>
  } else if (devices.length === 0) {
    body = <NoDevices onManage={() => openSettings('devices')} />
  } else if (!device) {
    body = <WorkNotice>{t('remote.deviceMissing')}</WorkNotice>
  } else {
    body = (
      <>
        {!device.online && <WorkNotice tone="warning" className="mb-2.5">{t('remote.home.offline', { name: device.name })}</WorkNotice>}
        <WorkComposer
          autoFocus
          attachments={false}
          draftKey={`remote:${device.id}`}
          prefill={prefill}
          disabled={!device.online}
          placeholder={device.online ? t('remote.home.placeholder', { name: device.name }) : t('remote.home.offlinePlaceholder')}
          onSubmit={submit}
          leading={<>
            <DeviceChip devices={devices} current={device} onSelect={(id) => navigate(remoteWorkPath(id))} />
            <Tooltip content={t('remote.home.emptyFolderHint')}>
              <span className={cn(COMPOSER_CHIP, 'cursor-default bg-[var(--color-tool-idle)] text-[var(--color-fg-muted)]')} data-remote-folder>
                <Folder size={14} aria-hidden className="shrink-0" />
                <span className="min-w-0 truncate">{t('remote.home.emptyFolder')}</span>
              </span>
            </Tooltip>
          </>}
        />
        <div className="mt-5 flex flex-wrap items-center justify-center gap-2">
          {SUGGESTIONS.map(({ id, icon: Icon }) => (
            <button key={id} type="button" disabled={!device.online}
              onClick={() => setPrefill({ text: t(`remote.home.suggestions.${id}.prompt`), key: Date.now() })}
              className="home-suggestion group/suggestion inline-flex h-9 shrink-0 items-center gap-2 rounded-full bg-[var(--color-surface)] pl-3 pr-3.5 text-[13px] text-[var(--color-fg-muted)] transition-[color,background-color] duration-[var(--duration-fast)] ease-[var(--ease-out)] hover:text-[var(--color-fg)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)] disabled:pointer-events-none disabled:opacity-50">
              <Icon size={14} aria-hidden className="shrink-0 text-[var(--color-fg-subtle)] transition-colors duration-[var(--duration-fast)] group-hover/suggestion:text-[var(--color-accent)]" />
              <span className="whitespace-nowrap">{t(`remote.home.suggestions.${id}.title`)}</span>
            </button>
          ))}
        </div>
        <DeviceRecentTasks device={device} />
      </>
    )
  }

  return (
    <div className="relative flex min-h-0 flex-1 flex-col overflow-y-auto overflow-x-hidden" data-work-home="remote">
      <div className="relative z-10 flex h-12 shrink-0 items-center justify-center px-3">
        <div className="absolute left-3 top-1/2 -translate-y-1/2"><MenuButton /></div>
      </div>
      <div aria-hidden
        className="pointer-events-none absolute left-1/2 top-[14%] hidden size-[34rem] max-w-[88vw] -translate-x-1/2 rounded-full bg-[var(--color-accent)] opacity-[0.06] blur-[90px] sm:block" />
      <div className="relative z-[1] mx-auto flex w-full max-w-[var(--layout-message-max-w)] flex-1 flex-col justify-center px-[var(--layout-gutter-mobile)] pb-12 pt-4 sm:px-8">
        <header className="text-center">
          <div className="mb-4 flex justify-center sm:mb-5"><ModeSwitch mode="work" /></div>
          <h1 className="text-balance font-sans text-[1.6rem] font-semibold leading-[1.14] tracking-tight text-[var(--color-fg)] sm:text-[2.5rem] sm:leading-[1.12]">
            {greeting}{' '}
            <span className="font-normal text-[var(--color-fg-muted)]">{t('remote.home.prompt')}</span>
          </h1>
        </header>
        <div className="mx-auto mt-7 w-full max-w-[44rem] sm:mt-10">{body}</div>
        <p className="mx-auto mt-8 flex max-w-[34rem] items-center justify-center gap-1.5 text-center text-xs text-[var(--color-fg-subtle)]">
          <ShieldCheck size={13} aria-hidden className="shrink-0" />
          <span>{t('remote.home.footnote')}</span>
        </p>
      </div>
    </div>
  )
}

function NoDevices({ onManage }: { onManage: () => void }) {
  const { t } = useTranslation('work')
  const [downloadUrl, setDownloadUrl] = useState<string | null>(null)
  useEffect(() => {
    let alive = true
    void desktopDownloadConfig().then((config) => { if (alive && config.enabled && config.url) setDownloadUrl(config.url) }).catch(() => {})
    return () => { alive = false }
  }, [])
  return (
    <div className="flex flex-col items-center rounded-popup bg-[var(--color-surface)] px-6 py-9 text-center" data-remote-empty>
      <span className="inline-flex size-12 items-center justify-center rounded-[14px] bg-[var(--color-bg-muted)] text-[var(--color-fg-muted)]">
        <Laptop size={22} aria-hidden />
      </span>
      <h2 className="mt-4 text-[15px] font-semibold text-[var(--color-fg)]">{t('remote.noDevices')}</h2>
      <p className="mt-1.5 max-w-[26rem] text-[13px] leading-relaxed text-[var(--color-fg-muted)]">{t('remote.noDevicesBody')}</p>
      <div className="mt-5 flex flex-wrap items-center justify-center gap-2">
        {downloadUrl ? (
          <Button asChild size="sm">
            <a href={downloadUrl} target="_blank" rel="noreferrer noopener"><Download size={14} aria-hidden />{t('remote.download')}</a>
          </Button>
        ) : null}
        <Button variant="secondary" size="sm" onClick={onManage}><Settings2 size={14} aria-hidden />{t('remote.manageDevices')}</Button>
      </div>
    </div>
  )
}

function DeviceRecentTasks({ device }: { device: ApiDevice }) {
  const { t, i18n } = useTranslation('work')
  const navigate = useNavigate()
  const sessions = useRemoteWork((s) => s.sessions[device.id])
  useEffect(() => { void useRemoteWork.getState().loadSessions(device.id).catch(() => {}) }, [device.id])
  const recent = (sessions ?? []).slice(0, 4)
  if (!recent.length) return null
  return (
    <section aria-label={t('home.recent')} className="mx-auto mt-8 w-full max-w-[34rem]">
      <h2 className="mb-1.5 px-3 text-[12px] font-medium text-[var(--color-fg-subtle)]">{t('remote.home.recent', { name: device.name })}</h2>
      <ul className="flex flex-col gap-px">
        {recent.map((session) => (
          <li key={session.id}>
            <button type="button" onClick={() => navigate(remoteWorkPath(device.id, session.id))}
              className="interactive flex w-full min-w-0 items-center gap-3 rounded-[12px] px-3 py-2 text-left hover:bg-[var(--color-bg-muted)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)]">
              <span className="min-w-0 flex-1 truncate text-[13.5px] text-[var(--color-fg)]">{session.title || t('session.untitled')}</span>
              <span className="inline-flex max-w-[45%] shrink-0 items-center gap-1 text-[12px] text-[var(--color-fg-subtle)]">
                {session.running ? <Loader2 size={12} aria-label={t('sidebar.running')} className="animate-spin text-[var(--color-accent)]" />
                  : <Folder size={12} aria-hidden className="shrink-0" />}
                <span className="truncate">{session.scratch ? t('home.noWorkspace') : session.workspace}</span>
                <span aria-hidden>·</span>
                <span className="shrink-0">{compactTime(new Date(session.modified_at).toISOString(), i18n.language)}</span>
              </span>
            </button>
          </li>
        ))}
      </ul>
    </section>
  )
}

/** The mirrored transcript as the shared transcript component expects it. */
function transcriptView(mirror: MirrorView, running: boolean, pending: string | null): WorkSessionView {
  const messages: WorkMessage[] = pending
    ? [...mirror.messages, { id: 'pending-user', role: 'user', timestamp: new Date().toISOString(), blocks: [{ kind: 'text', text: pending }] }]
    : mirror.messages
  return {
    sessionId: mirror.sessionId, name: mirror.name, path: '', cwd: mirror.cwd, scratch: mirror.scratch,
    model: null, thinkingLevel: mirror.thinkingLevel, thinkingLevels: [], contextUsage: mirror.contextUsage,
    permission: mirror.permission, approvals: [], running, messages,
    // Branch switching, editing and retry act on the device, so the web shows the current branch only.
    retry: mirror.retry ?? null, stream: EMPTY_STREAM, readOnly: true, notice: null,
  }
}

function RemoteSessionPage({ deviceId, sessionId }: { deviceId: string; sessionId: string }) {
  const { t, i18n } = useTranslation('work')
  const navigate = useNavigate()
  const device = useRemoteWork((s) => s.devices.find((item) => item.id === deviceId))
  const detail = useRemoteWork((s) => s.details[detailKey(deviceId, sessionId)])
  const [status, setStatus] = useState<'loading' | 'ready' | 'missing' | 'failed'>(detail ? 'ready' : 'loading')
  const [pending, setPending] = useState<{ text: string; rev: number } | null>(null)
  const [atBottom, setAtBottom] = useState(true)
  const scrollRef = useRef<HTMLDivElement>(null)
  const stick = useRef(true)

  useEffect(() => {
    useRemoteWork.getState().loadSession(deviceId, sessionId).then(
      () => setStatus('ready'),
      (error) => setStatus(error instanceof ApiError && error.status === 404 ? 'missing' : 'failed'),
    )
  }, [deviceId, sessionId])

  // A transcript that was never mirrored arrives once the device uploads it.
  const waiting = Boolean(detail?.pending && !detail.view)
  useEffect(() => {
    if (!waiting) return
    const timer = setInterval(() => { void useRemoteWork.getState().loadSession(deviceId, sessionId).catch(() => {}) }, 4_000)
    return () => clearInterval(timer)
  }, [waiting, deviceId, sessionId])

  const rev = detail?.session.view_rev ?? 0
  useEffect(() => { if (pending && rev > pending.rev) setPending(null) }, [rev, pending])

  const online = Boolean(device?.online)
  const mirror = detail?.view ?? null
  const live = online ? detail?.live ?? null : null
  const running = online && Boolean(live?.running ?? mirror?.running)
  const view = useMemo(() => (mirror ? transcriptView(mirror, running, pending?.text ?? null) : null), [mirror, running, pending])
  const liveStream = live?.stream
  const stream = useMemo(() => (running && liveStream ? { message: liveStream.message, tools: liveStream.tools } : EMPTY_STREAM), [running, liveStream])

  useLayoutEffect(() => {
    const node = scrollRef.current
    if (node && stick.current) node.scrollTop = node.scrollHeight
  }, [view?.messages, stream])

  if (status !== 'ready' || !detail) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-3 p-8 text-center text-sm text-[var(--color-fg-muted)]">
        {status === 'loading' ? <Loader2 size={18} aria-hidden className="animate-spin" /> : <p>{status === 'missing' ? t('session.notFound') : t('remote.errors.generic')}</p>}
        {status !== 'loading' ? <Button variant="secondary" size="sm" onClick={() => navigate(remoteWorkPath(deviceId))}>{t('session.backHome')}</Button> : null}
      </div>
    )
  }

  const deviceName = device?.name ?? t('remote.unknownDevice')
  const title = mirror?.name || detail.session.title || t('session.untitled')
  const readOnly = Boolean(mirror?.readOnly)
  const approvals = live?.approvals ?? []
  const questions = live?.questions ?? []
  const queued = [...(live?.queue.steering ?? []), ...(live?.queue.followUp ?? [])]
  const folder = detail.session.scratch ? t('home.noWorkspace') : detail.session.workspace

  const submit = async (text: string) => {
    try {
      await useRemoteWork.getState().send(deviceId, text, sessionId)
      setPending({ text, rev })
      stick.current = true
      return true
    } catch (error) {
      toast.error(remoteErrorMessage(t, error))
      if (error instanceof ApiError && error.message === 'device_offline') void useRemoteWork.getState().loadDevices().catch(() => {})
      return false
    }
  }
  const scrollToBottom = () => {
    const node = scrollRef.current
    if (!node) return
    stick.current = true
    node.scrollTo({ top: node.scrollHeight, behavior: 'smooth' })
  }

  return (
    <div className="relative flex min-h-0 min-w-0 flex-1" data-work-session="remote">
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <header className="flex h-12 shrink-0 items-center gap-2 pl-3 pr-3 sm:pl-5">
          <MenuButton />
          <div className="flex min-w-0 flex-1 items-center gap-2">
            <h1 className="min-w-0 truncate text-[14px] font-medium text-[var(--color-fg)]" title={title}>{title}</h1>
            <span className="inline-flex min-w-0 max-w-[30%] shrink items-center gap-1.5 rounded-full bg-[var(--color-bg-muted)] px-2.5 py-1 text-[12px] text-[var(--color-fg-muted)] max-sm:hidden" title={deviceName}>
              <Laptop size={12} aria-hidden className="shrink-0" />
              <span className="truncate">{deviceName}</span>
              <StatusDot online={online} />
            </span>
            <span className="inline-flex min-w-0 max-w-[30%] shrink items-center gap-1.5 rounded-full bg-[var(--color-bg-muted)] px-2.5 py-1 text-[12px] text-[var(--color-fg-muted)] max-md:hidden" title={folder}>
              <Folder size={12} aria-hidden className="shrink-0" />
              <span className="truncate">{folder}</span>
            </span>
          </div>
          <span role="status" className="inline-flex shrink-0 items-center gap-1.5 text-[12px] text-[var(--color-fg-subtle)]">
            {running ? (
              <><Loader2 size={12} aria-hidden className="animate-spin text-[var(--color-accent)] motion-reduce:animate-none" />{t('remote.session.running')}</>
            ) : detail.session.synced_at ? (
              t('remote.session.synced', { time: compactTime(new Date(detail.session.synced_at * 1000).toISOString(), i18n.language) })
            ) : null}
          </span>
          <WorkSessionShare sessionId={sessionId} title={title} messages={mirror?.messages ?? []} />
        </header>

        <div
          ref={scrollRef}
          onScroll={(event) => {
            const node = event.currentTarget
            const near = node.scrollHeight - node.scrollTop - node.clientHeight < 120
            stick.current = near
            if (near !== atBottom) setAtBottom(near)
          }}
          className="min-h-0 flex-1 overflow-y-auto overscroll-contain"
        >
          <div className="mx-auto w-full max-w-[var(--layout-message-max-w)] px-[var(--layout-gutter-mobile)] pb-8 pt-4 sm:px-8">
            {mirror?.truncatedBefore ? <WorkNotice className="mb-6">{t('remote.session.truncated', { count: mirror.truncatedBefore })}</WorkNotice> : null}
            {readOnly ? <WorkNotice tone="warning" className="mb-6">{t('remote.session.readOnly')}</WorkNotice> : null}
            {view ? (
              <WorkTranscript view={view} stream={stream} />
            ) : (
              <div className="flex flex-col items-center gap-3 py-16 text-center text-sm text-[var(--color-fg-muted)]">
                {online ? <Loader2 size={18} aria-hidden className="animate-spin" /> : null}
                <p>{online ? t('remote.session.syncing', { name: deviceName }) : t('remote.session.notSynced', { name: deviceName })}</p>
              </div>
            )}
          </div>
        </div>

        <div className="relative mx-auto w-full max-w-[var(--layout-message-max-w)] shrink-0 px-[var(--layout-gutter-mobile)] pb-4 sm:px-8">
          {!atBottom && (
            <button type="button" onClick={scrollToBottom} aria-label={t('session.scrollToBottom')}
              className="interactive absolute -top-11 left-1/2 z-10 inline-flex size-8 -translate-x-1/2 items-center justify-center rounded-full bg-[var(--color-surface)] text-[var(--color-fg-muted)] shadow-[var(--shadow-md)] hover:text-[var(--color-fg)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)]">
              <ArrowDown size={15} aria-hidden />
            </button>
          )}
          {!online && <WorkNotice tone="warning" className="mb-2.5">{t('remote.session.offline', { name: deviceName })}</WorkNotice>}
          {online && questions.length > 0 && (
            <WorkNotice tone="warning" className="mb-2.5">
              {t('remote.session.question', { name: deviceName })}
              {questions[0] ? <span className="mt-1 block font-medium text-[var(--color-fg)]">{questions[0]}</span> : null}
            </WorkNotice>
          )}
          {online && approvals.length > 0 && (
            <WorkNotice tone="warning" className="mb-2.5">{t('remote.session.approvals', { count: approvals.length, name: deviceName })}</WorkNotice>
          )}
          {online && queued.length > 0 && <div className="mb-2.5"><QueuedMessages items={queued} idle={!running} /></div>}
          <WorkComposer
            attachments={false}
            draftKey={`remote:${deviceId}:${sessionId}`}
            disabled={!online || readOnly}
            placeholder={!online ? t('remote.session.offlinePlaceholder') : readOnly ? t('session.readOnly')
              : running ? t('remote.session.runningPlaceholder') : t('remote.session.placeholder', { name: deviceName })}
            onSubmit={submit}
            trailing={mirror?.model ? (
              <span className="inline-flex h-8 max-w-[11rem] items-center truncate rounded-full px-2.5 text-[12.5px] text-[var(--color-fg-subtle)]" title={mirror.model.name}>
                {mirror.model.name}
              </span>
            ) : null}
          />
        </div>
      </div>
    </div>
  )
}
