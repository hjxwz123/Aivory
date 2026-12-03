import { lazy, Suspense, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { Navigate, useNavigate, useParams } from 'react-router-dom'
import { useTranslation } from 'react-i18next'
import '@/i18n/work-resources'
import { AlertTriangle, ChevronDown, Folder, FolderOpen, Files, Loader2, Menu, X } from '@/components/icons'
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { ModeSwitch } from '@/components/work/mode-switch'
import { ModelPicker, ThinkingPicker, WorkComposer } from '@/components/work/work-composer'
import { modelKey } from '@/components/work/work-model'
import { workErrorMessage } from '@/components/work/work-errors'
import { WorkApprovalRequest, WorkPermissionPicker } from '@/components/work/work-permission'
import { WorkTranscript } from '@/components/work/work-transcript'
import { toast } from '@/hooks/use-toast'
import { AgentError, rememberMode, workModeAvailable, workspaceName, type WorkImage, type WorkModel, type WorkPermission, type WorkThinkingLevel } from '@/lib/desktop-agent'
import { cn } from '@/lib/utils'
import { useOpenSettings } from '@/hooks/use-open-settings'
import { useWorkspaces } from '@/store/workspaces'
import { useUI } from '@/store/ui'
import { rememberModel, rememberedModel, useWork } from '@/store/work'

const CWD_KEY = 'aivory.work.cwd'
const WorkspacePanel = lazy(() => import('@/components/work/workspace/workspace-panel'))
const EMPTY_STREAM = { message: null, tools: [] }

/** /work and /work/:sessionId — the desktop work mode. */
export default function WorkRoute() {
  const { sessionId } = useParams()
  const { t } = useTranslation('work')
  const personal = useWorkspaces((s) => !s.activeId && !s.lockedWorkspaceId)
  const available = personal && workModeAvailable()

  useEffect(() => {
    if (!available) return
    rememberMode('work')
    useWork.getState().init()
  }, [available])

  if (!personal) return <Navigate to="/" replace />

  if (!available) {
    return (
      <div className="flex flex-1 items-center justify-center p-8 text-center text-sm text-[var(--color-fg-muted)]">
        {t('errors.unavailable')}
      </div>
    )
  }
  return sessionId ? <WorkSessionPage key={sessionId} sessionId={sessionId} /> : <WorkHome />
}

function MenuButton() {
  const { t } = useTranslation('chat')
  return (
    <button
      type="button"
      aria-label={t('commandMenu.actions.toggleSidebar')}
      onClick={() => useUI.getState().setNavOpen(true)}
      className="inline-flex size-[var(--tap-min)] shrink-0 items-center justify-center rounded-[10px] text-[var(--color-fg-muted)] hover:bg-[var(--color-bg-muted)] hover:text-[var(--color-fg)] lg:hidden"
    >
      <Menu size={17} aria-hidden />
    </button>
  )
}

function readCwd(): string | null {
  try { return localStorage.getItem(CWD_KEY) } catch { return null }
}

function useModelChoice(models: WorkModel[]) {
  const [choice, setChoice] = useState(rememberedModel)
  const selected = models.find((model) => modelKey(model) === modelKey(choice)) ?? models[0] ?? null
  const choose = (model: WorkModel) => {
    setChoice(model)
    rememberModel(model)
  }
  return [selected, choose] as const
}

function WorkHome() {
  const { t } = useTranslation('work')
  const navigate = useNavigate()
  const openSettings = useOpenSettings()
  const workspaces = useWork((s) => s.workspaces)
  const models = useWork((s) => s.models)
  const modelsLoaded = useWork((s) => s.modelsLoaded)
  const [cwd, setCwd] = useState<string | null>(readCwd)
  const [model, chooseModel] = useModelChoice(models)
  const [thinking, setThinking] = useState<WorkThinkingLevel>('medium')
  const thinkingLevels = model?.thinkingLevels ?? []
  const selectedThinking = thinkingLevels.includes(thinking) ? thinking : thinkingLevels.find((level) => level !== 'off') ?? thinkingLevels[0]
  const [permission, setPermission] = useState<WorkPermission>('ask')

  useEffect(() => {
    const store = useWork.getState()
    void store.loadWorkspaces().catch(() => {})
    void store.loadModels().catch((error) => toast.error(workErrorMessage(t, error)))
  }, [t])

  const current = workspaces.find((workspace) => workspace.path === cwd && workspace.exists) ?? null

  const selectCwd = (path: string | null) => {
    setCwd(path)
    try {
      if (path) localStorage.setItem(CWD_KEY, path)
      else localStorage.removeItem(CWD_KEY)
    } catch { /* Best effort. */ }
  }

  const pick = async () => {
    try {
      const picked = await useWork.getState().pickWorkspace()
      if (picked) selectCwd(picked.path)
    } catch (error) {
      toast.error(workErrorMessage(t, error))
    }
  }

  const submit = async (text: string, images: WorkImage[]) => {
    try {
      const id = await useWork.getState().startSession({
        cwd: current?.path,
        permission,
        text,
        images,
        ...(model ? { provider: model.provider, modelId: model.id } : {}),
        ...(selectedThinking ? { thinkingLevel: selectedThinking } : {}),
      })
      navigate(`/work/${encodeURIComponent(id)}`)
      return true
    } catch (error) {
      toast.error(workErrorMessage(t, error))
      return false
    }
  }

  return (
    <div className="relative flex min-h-0 flex-1 flex-col overflow-y-auto overflow-x-hidden" data-work-home>
      <div className="relative z-10 flex h-12 shrink-0 items-center justify-center px-3">
        <div className="absolute left-3 top-1/2 -translate-y-1/2"><MenuButton /></div>
        <ModeSwitch mode="work" />
      </div>
      <div className="mx-auto flex w-full max-w-[44rem] flex-1 flex-col justify-center px-[var(--layout-gutter-mobile)] pb-16 pt-6 sm:px-8">
        <header className="text-center">
          <h1 className="font-sans text-[1.6rem] font-semibold leading-[1.14] tracking-tight text-[var(--color-fg)] text-balance sm:text-[2.25rem]">{t('home.title')}</h1>
          <p className="mx-auto mt-3 max-w-xl text-pretty text-sm text-[var(--color-fg-muted)] sm:text-[15px]">{t('home.lead')}</p>
        </header>
        <div className="mb-2 mt-8 flex justify-start sm:mt-10">
          <WorkspacePicker current={current} workspaces={workspaces} onSelect={selectCwd} onPick={() => void pick()} />
        </div>
        <div>
          <WorkComposer
            autoFocus
            placeholder={t('home.placeholder')}
            disabled={modelsLoaded && models.length === 0}
            onSubmit={submit}
            accessories={(
              <>
                <ModelPicker models={models} value={model} onChange={chooseModel} onConfigure={() => openSettings('models')} />
                <ThinkingPicker levels={thinkingLevels} value={selectedThinking ?? null} onChange={setThinking} />
              </>
            )}
          />
          <div className="mt-1.5">
            <WorkPermissionPicker value={permission} onChange={setPermission} />
          </div>
          {modelsLoaded && models.length === 0 ? (
            <p className="mt-4 text-center text-[13px] text-[var(--color-fg-muted)]">
              {t('home.noModels')}{' '}
              <button type="button" className="font-medium text-[var(--color-accent)] hover:underline" onClick={() => openSettings('models')}>
                {t('home.configureModels')}
              </button>
            </p>
          ) : null}
        </div>
      </div>
    </div>
  )
}

function WorkspacePicker({ current, workspaces, onSelect, onPick }: {
  current: { path: string; name: string } | null
  workspaces: Array<{ path: string; name: string; exists: boolean }>
  onSelect: (path: string | null) => void
  onPick: () => void
}) {
  const { t } = useTranslation('work')
  const recent = workspaces.filter((workspace) => workspace.exists)
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          aria-label={t('home.chooseWorkspace')}
          title={current?.path ?? t('home.noWorkspace')}
          className="inline-flex h-8 max-w-[14rem] items-center gap-1.5 rounded-[8px] px-2.5 text-[12.5px] text-[var(--color-fg-muted)] hover:bg-[var(--color-bg-muted)] hover:text-[var(--color-fg)]"
        >
          {current ? <FolderOpen size={14} aria-hidden className="shrink-0" /> : <Folder size={14} aria-hidden className="shrink-0" />}
          <span className="truncate">{current?.name ?? t('home.noWorkspace')}</span>
          <ChevronDown size={12} aria-hidden className="shrink-0" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="max-w-[22rem]">
        <DropdownMenuItem onSelect={() => onSelect(null)} className={cn(!current && 'font-medium')}>
          <Folder size={14} aria-hidden />{t('home.noWorkspace')}
        </DropdownMenuItem>
        {recent.length > 0 && <DropdownMenuLabel>{t('home.recentWorkspaces')}</DropdownMenuLabel>}
        {recent.map((workspace) => (
          <DropdownMenuItem key={workspace.path} onSelect={() => onSelect(workspace.path)} className={cn(workspace.path === current?.path && 'font-medium')}>
            <Folder size={14} aria-hidden />
            <span className="flex min-w-0 flex-col">
              <span className="truncate">{workspace.name}</span>
              <span className="truncate text-[12px] text-[var(--color-fg-subtle)]">{workspace.path}</span>
            </span>
          </DropdownMenuItem>
        ))}
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={onPick}>
          <FolderOpen size={14} aria-hidden />
          {t(recent.length ? 'home.otherWorkspace' : 'home.chooseWorkspace')}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

function WorkSessionPage({ sessionId }: { sessionId: string }) {
  const { t } = useTranslation('work')
  const navigate = useNavigate()
  const openSettings = useOpenSettings()
  const view = useWork((s) => s.views[sessionId])
  const stream = useWork((s) => s.streams[sessionId]) ?? EMPTY_STREAM
  const notice = useWork((s) => s.notices[sessionId])
  const error = useWork((s) => s.errors[sessionId])
  const models = useWork((s) => s.models)
  const [status, setStatus] = useState<'loading' | 'ready' | 'missing' | 'failed'>(view ? 'ready' : 'loading')
  const [workspaceOpen, setWorkspaceOpen] = useState(false)
  const [workspaceVisited, setWorkspaceVisited] = useState(false)
  const scrollRef = useRef<HTMLDivElement>(null)
  const stick = useRef(true)

  useEffect(() => {
    const store = useWork.getState()
    void store.loadModels().catch(() => {})
    if (store.views[sessionId] && !store.hostStopped) return
    store.openSession(sessionId).then(
      () => setStatus('ready'),
      (failure) => setStatus(failure instanceof AgentError && failure.code === 'session_not_found' ? 'missing' : 'failed'),
    )
  }, [sessionId])

  useEffect(() => { if (view && status === 'loading') setStatus('ready') }, [view, status])

  useLayoutEffect(() => {
    const node = scrollRef.current
    if (node && stick.current) node.scrollTop = node.scrollHeight
  }, [view?.messages, stream])

  if (status === 'missing' || status === 'failed' || !view) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-3 p-8 text-center text-sm text-[var(--color-fg-muted)]">
        {status === 'loading' ? <Loader2 size={18} aria-hidden className="animate-spin" /> : <p>{status === 'missing' ? t('session.notFound') : t('errors.generic')}</p>}
        {status !== 'loading' ? <Button variant="secondary" size="sm" onClick={() => navigate('/work')}>{t('session.backHome')}</Button> : null}
      </div>
    )
  }

  const submit = async (text: string, images: WorkImage[]) => {
    try {
      await useWork.getState().prompt(sessionId, text, images)
      stick.current = true
      return true
    } catch (failure) {
      toast.error(workErrorMessage(t, failure))
      return false
    }
  }
  const perform = async (task: () => Promise<void>) => {
    try {
      await task()
      return true
    } catch (failure) {
      toast.error(workErrorMessage(t, failure))
      return false
    }
  }
  const run = (task: () => Promise<void>) => { void perform(task) }
  const percent = view.contextUsage?.percent

  return (
    <div className="relative flex min-h-0 min-w-0 flex-1" data-work-session>
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <header className="flex h-12 shrink-0 items-center gap-2 px-3 sm:px-5">
          <MenuButton />
          <h1 className="min-w-0 flex-1 truncate text-[14px] font-medium text-[var(--color-fg)]" title={view.name || undefined}>{view.name || t('session.untitled')}</h1>
          <span className="inline-flex max-w-[40%] items-center gap-1.5 rounded-[8px] bg-[var(--color-bg-muted)] px-2 py-1 text-[12px] text-[var(--color-fg-muted)]" title={view.scratch ? undefined : view.cwd}>
            <Folder size={12} aria-hidden className="shrink-0" />
            <span className="truncate">{view.scratch ? t('home.noWorkspace') : workspaceName(view.cwd)}</span>
          </span>
          {!view.readOnly && <Button size="icon-sm" variant="ghost"
            className="text-[var(--color-fg-muted)] aria-expanded:bg-[var(--color-bg-muted)] aria-expanded:text-[var(--color-fg)]"
            aria-label={t('workspace.title')} title={t('workspace.title')} aria-expanded={workspaceOpen}
            onClick={() => { setWorkspaceVisited(true); setWorkspaceOpen(!workspaceOpen) }}>
            <Files size={16} aria-hidden />
          </Button>}
        </header>

        <div
          ref={scrollRef}
          onScroll={(event) => {
            const node = event.currentTarget
            stick.current = node.scrollHeight - node.scrollTop - node.clientHeight < 120
          }}
          className="min-h-0 flex-1 overflow-y-auto overscroll-contain"
        >
          <div className="mx-auto w-full max-w-[var(--layout-message-max-w)] px-[var(--layout-gutter-mobile)] py-6 sm:px-8">
            {view.readOnly ? <Banner>{t('session.readOnly')}</Banner> : null}
            {view.notice ? <Banner>{view.notice}</Banner> : null}
            <WorkTranscript view={view} stream={stream}
              onSwitchBranch={(userId) => run(() => useWork.getState().switchBranch(sessionId, userId))}
              onEdit={(userId, text) => perform(() => useWork.getState().editPrompt(sessionId, userId, text))}
              onRetry={() => run(() => useWork.getState().retry(sessionId))} />
            {notice ? (
              <p className="mt-4 inline-flex items-center gap-2 text-[12.5px] text-[var(--color-fg-muted)]">
                {notice.kind === 'retry' || notice.kind === 'compacting' ? <Loader2 size={12} aria-hidden className="animate-spin" /> : null}
                {notice.kind === 'retry' ? t('session.retry', { attempt: notice.attempt, max: notice.maxAttempts })
                  : notice.kind === 'compacting' ? t('session.compacting') : t('session.compactionFailed')}
              </p>
            ) : null}
            {error ? (
              <div role="alert" className="mt-4 flex items-start gap-2 rounded-[10px] bg-[var(--color-danger-soft,var(--color-bg-muted))] px-3 py-2 text-[13px] text-[var(--color-danger)]">
                <AlertTriangle size={14} aria-hidden className="mt-0.5 shrink-0" />
                <span className="min-w-0 flex-1 break-words">{error}</span>
                <button type="button" aria-label={t('settings.cancel')} onClick={() => useWork.getState().dismissError(sessionId)} className="shrink-0 opacity-70 hover:opacity-100">
                  <X size={13} aria-hidden />
                </button>
              </div>
            ) : null}
          </div>
        </div>

        <div className="mx-auto w-full max-w-[var(--layout-message-max-w)] shrink-0 px-[var(--layout-gutter-mobile)] pb-4 pt-1 sm:px-8">
          <WorkComposer
            placeholder={view.readOnly ? t('session.readOnly') : t('session.placeholder')}
            running={view.running}
            disabled={view.readOnly}
            onSubmit={submit}
            onStop={() => run(() => useWork.getState().abort(sessionId))}
            accessories={view.readOnly ? null : (
              <>
                <ModelPicker
                  models={models}
                  value={view.model}
                  disabled={view.running}
                  onChange={(model) => run(() => useWork.getState().setModel(sessionId, model))}
                  onConfigure={() => openSettings('models')}
                />
                <ThinkingPicker
                  levels={view.thinkingLevels}
                  value={view.thinkingLevel}
                  disabled={view.running}
                  onChange={(level) => run(() => useWork.getState().setThinkingLevel(sessionId, level))}
                />
              </>
            )}
          />
          <div className="mt-1.5 flex min-w-0 items-center justify-between gap-2">
            {!view.readOnly && <WorkPermissionPicker value={view.permission ?? 'ask'} disabled={view.running}
              onChange={(permission) => run(() => useWork.getState().setPermission(sessionId, permission))} />}
            {typeof percent === 'number' && (
              <p className="ml-auto text-right text-[12px] tabular-nums text-[var(--color-fg-subtle)]">{t('session.context', { percent: Math.round(percent) })}</p>
            )}
          </div>
          {view.approvals && view.approvals.length > 0 && (
            <div className="mt-2 flex max-h-[38vh] flex-col gap-2 overflow-y-auto">
              {view.approvals.map((request) => (
                <WorkApprovalRequest key={request.id} request={request} onRespond={async (id, allow) => {
                  try {
                    await useWork.getState().respondPermission(sessionId, id, allow)
                  } catch (failure) { toast.error(workErrorMessage(t, failure)) }
                }} />
              ))}
            </div>
          )}
        </div>
      </div>
      {workspaceVisited && !view.readOnly && (
        <Suspense fallback={null}>
          <WorkspacePanel sessionId={sessionId} running={view.running} open={workspaceOpen} onClose={() => setWorkspaceOpen(false)} />
        </Suspense>
      )}
    </div>
  )
}

function Banner({ children }: { children: ReactNode }) {
  return (
    <p className="mb-5 flex items-start gap-2 rounded-[10px] bg-[var(--color-bg-muted)] px-3 py-2 text-[13px] text-[var(--color-fg-muted)]">
      <AlertTriangle size={14} aria-hidden className="mt-0.5 shrink-0" />
      <span className="min-w-0">{children}</span>
    </p>
  )
}
