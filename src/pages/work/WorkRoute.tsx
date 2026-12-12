import { lazy, Suspense, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent } from 'react'
import { Navigate, useLocation, useNavigate, useParams } from 'react-router-dom'
import { useTranslation } from 'react-i18next'
import '@/i18n/work-resources'
import '@/components/work/work.css'
import { HomeSceneCanvas } from '@/components/chat/home-scene'
import {
  ArrowDown, BookOpen, Bug, Files, Folder, FolderOpen, GitBranch, Globe, ListChecks, Loader2, ShieldCheck, Terminal, Wand2, X, type IconComponent,
} from '@/components/icons'
import { Button } from '@/components/ui/button'
import { Tooltip } from '@/components/ui/tooltip'
import { ModeSwitch } from '@/components/work/mode-switch'
import { ContextMeter, FolderChip, ModelPicker, QueuedMessages, ThinkingPicker, WorkComposer } from '@/components/work/work-composer'
import { workErrorMessage } from '@/components/work/work-errors'
import { modelKey, visibleTodo } from '@/components/work/work-model'
import { WorkExtensionBar } from '@/components/work/work-extensions'
import { WorkApprovalRequest, WorkPermissionPicker } from '@/components/work/work-permission'
import { WorkQuestionCard } from '@/components/work/work-question'
import { WorkPlanReview, WorkTodoPanel } from '@/components/work/work-plan'
import { WorkSessionShare } from '@/components/work/work-session-share'
import { PresetPicker } from '@/components/work/work-presets'
import { HandoffDialog } from '@/components/work/work-handoff-dialog'
import { saveDraft } from '@/components/work/work-drafts'
import { WorkTimer } from '@/components/work/work-timer'
import { activateWorkTools } from '@/lib/work-tools'
import { activateWorkAccount, onWorkAccountModelsChanged } from '@/lib/work-account'
import { WorkTranscript } from '@/components/work/work-transcript'
import { WorkIconButton, WorkMenuButton, WorkNotice } from '@/components/work/work-ui'
import type { WorkspaceTab } from '@/components/work/workspace/workspace-panel'
import { workspaceCall, type FileSearch, type GitStatus } from '@/components/work/workspace/workspace-api'
import { isWorkspaceFileLink } from '@/components/work/workspace/workspace-links'
import { SceneAppearanceContext } from '@/contexts/scene-appearance'
import { useOpenSettings } from '@/hooks/use-open-settings'
import { toast } from '@/hooks/use-toast'
import {
  AgentError, rememberMode, subscribeAgent, workModeAvailable, workspaceName,
  type WorkImage, type WorkModel, type WorkPermission, type WorkQuestionAnswer, type WithdrawnWorkQueue, type WorkThinkingLevel,
} from '@/lib/desktop-agent'
import { listenForWorkNotificationClicks } from '@/lib/work-notifications'
import { isLocalPreviewAddress, requestWorkPreview, workPreviewBridge } from '@/lib/work-preview'
import { useAuth } from '@/store/auth'
import { isLocalDesktop } from '@/lib/desktop'
import { PENDING_ID, rememberModel, rememberedModel, useWork } from '@/store/work'
import { useWorkspaces } from '@/store/workspaces'

const CWD_KEY = 'aivory.work.cwd'
const TAB_KEY = 'aivory.work.panel.tab'
const WorkspacePanel = lazy(() => import('@/components/work/workspace/workspace-panel'))
const EMPTY_STREAM = { message: null, tools: [] }

/** /work and /work/:sessionId — the desktop work mode. */
export default function WorkRoute() {
  const { sessionId } = useParams()
  const { t } = useTranslation('work')
  const navigate = useNavigate()
  const personal = useWorkspaces((s) => !s.activeId && !s.lockedWorkspaceId)
  const available = personal && workModeAvailable()

  useEffect(() => {
    if (!available) return
    rememberMode('work')
    useWork.getState().init()
    // Built-in tools and the account catalog for optional imports.
    void activateWorkTools()
    // The account's models (the default), billed in credits through the server.
    const stop = onWorkAccountModelsChanged(() => void useWork.getState().loadModels().catch(() => {}))
    void activateWorkAccount()
    return stop
  }, [available])

  useEffect(() => {
    if (available) listenForWorkNotificationClicks((id) => navigate(`/work/${encodeURIComponent(id)}`))
  }, [available, navigate])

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

function readCwd(): string | null {
  try { return localStorage.getItem(CWD_KEY) } catch { return null }
}
function storeCwd(path: string | null) {
  try {
    if (path) localStorage.setItem(CWD_KEY, path)
    else localStorage.removeItem(CWD_KEY)
  } catch { /* Best effort. */ }
}

/** Provider display names for the model picker's group headings. */
function useProviderNames(): Record<string, string> {
  const providers = useWork((s) => s.providers)
  const custom = useWork((s) => s.customProviders)
  return useMemo(() => Object.fromEntries([
    ...providers.map((provider) => [provider.id, provider.name] as const),
    ...custom.map((provider) => [provider.id, provider.name] as const),
  ]), [providers, custom])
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

function greetingKey(): 'morning' | 'afternoon' | 'evening' | 'stillUp' {
  const hour = new Date().getHours()
  if (hour < 5) return 'stillUp'
  if (hour < 12) return 'morning'
  if (hour < 18) return 'afternoon'
  if (hour < 22) return 'evening'
  return 'stillUp'
}

const SUGGESTIONS: ReadonlyArray<{ id: string; icon: IconComponent }> = [
  { id: 'explain', icon: BookOpen },
  { id: 'fix', icon: Bug },
  { id: 'tests', icon: ListChecks },
  { id: 'refactor', icon: Wand2 },
  { id: 'commit', icon: GitBranch },
]

function WorkHome() {
  const { t } = useTranslation(['work', 'chat'])
  const { scene } = useContext(SceneAppearanceContext)
  const navigate = useNavigate()
  const location = useLocation()
  const openSettings = useOpenSettings()
  const user = useAuth((s) => s.user)
  const workspaces = useWork((s) => s.workspaces)
  const models = useWork((s) => s.models)
  const modelsLoaded = useWork((s) => s.modelsLoaded)
  const providerNames = useProviderNames()
  const [cwd, setCwd] = useState<string | null>(readCwd)
  const [defaultModel, chooseModel] = useModelChoice(models)
  const [thinking, setThinking] = useState<WorkThinkingLevel>('medium')
  const [permission, setPermission] = useState<WorkPermission>('ask')
  const [prefill, setPrefill] = useState<{ text: string; key: number }>()
  const presets = useWork((s) => s.presets)
  const [preset, setPreset] = useState<string | null>(null)
  const activePreset = presets.find((item) => item.name === preset)
  const currentPreset = activePreset?.name ?? null
  const [presetModelOverride, setPresetModelOverride] = useState<WorkModel | null>(null)
  const requestedModel = activePreset?.provider && activePreset.model
    ? presetModelOverride ?? { provider: activePreset.provider, id: activePreset.model }
    : defaultModel
  const model = models.find((item) => modelKey(item) === modelKey(requestedModel)) ?? null
  const thinkingLevels = model?.thinkingLevels ?? []
  const selectedThinking = thinkingLevels.includes(thinking) ? thinking : thinkingLevels.find((level) => level !== 'off') ?? thinkingLevels[0]

  const firstName = (user?.name || user?.email?.split('@')[0] || 'friend').split(' ')[0]
  // Local use has no account, so the greeting carries no name.
  const named = Boolean(user) || !isLocalDesktop()
  const greeting = useMemo(
    () => named
      ? t('chat:greeting.format', { greeting: t(`chat:greeting.${greetingKey()}`), name: firstName, defaultValue: '{{greeting}}, {{name}}.' })
      : t('chat:greeting.alone', { greeting: t(`chat:greeting.${greetingKey()}`), defaultValue: '{{greeting}}.' }),
    [t, firstName, named],
  )

  useEffect(() => {
    const store = useWork.getState()
    void store.loadWorkspaces().catch(() => {})
    void store.loadModels().catch((error) => toast.error(workErrorMessage(t, error)))
    void store.loadProviders().catch(() => {})
    void store.loadPresets().catch(() => {})
  }, [t])

  /** A preset sets the composer's model, thinking and permission; its instructions apply once the task starts. */
  const applyPreset = (name: string | null) => {
    setPreset(name)
    setPresetModelOverride(null)
    const chosen = presets.find((item) => item.name === name)
    if (!chosen) return
    if (chosen.provider && chosen.model) {
      const found = models.find((item) => item.provider === chosen.provider && item.id === chosen.model)
      if (found) chooseModel(found)
      else toast.warning(t('errors.model_not_found'))
    }
    if (chosen.thinkingLevel) setThinking(chosen.thinkingLevel)
    if (chosen.permission) setPermission(chosen.permission)
  }

  const selectCwd = (path: string | null) => {
    setCwd(path)
    storeCwd(path)
  }

  // "New task in this folder" from the sidebar arrives as router state.
  const requested = (location.state as { cwd?: unknown } | null)?.cwd
  useEffect(() => {
    if (typeof requested !== 'string' || !requested) return
    setCwd(requested)
    storeCwd(requested)
    navigate('.', { replace: true, state: null })
  }, [requested, navigate])

  const current = workspaces.find((workspace) => workspace.path === cwd && workspace.exists) ?? null
  const noModels = modelsLoaded && models.length === 0

  const pick = async () => {
    try {
      const picked = await useWork.getState().pickWorkspace()
      if (picked) selectCwd(picked.path)
    } catch (error) {
      toast.error(workErrorMessage(t, error))
    }
  }

  const submit = async (text: string, images: WorkImage[], files: string[]) => {
    try {
      if (requestedModel && !model) {
        toast.error(t('errors.model_not_found'))
        return false
      }
      let opened = false
      const open = (id: string) => {
        opened = true
        navigate(`/work/${encodeURIComponent(id)}`)
      }
      const id = await useWork.getState().startSession({
        onCreated: open,
        cwd: current?.path,
        permission,
        text,
        images,
        files,
        ...(requestedModel ? { provider: requestedModel.provider, modelId: requestedModel.id } : {}),
        ...(selectedThinking ? { thinkingLevel: selectedThinking } : {}),
        ...(currentPreset ? { preset: currentPreset } : {}),
      })
      if (!opened) open(id)
      return true
    } catch (error) {
      toast.error(workErrorMessage(t, error))
      return false
    }
  }

  return (
    <div className="relative flex min-h-0 flex-1 flex-col overflow-y-auto overflow-x-hidden" data-work-home data-window-home data-home-scene={scene}>
      {scene !== 'plain' && <HomeSceneCanvas scene={scene} />}
      <div data-window-home-bar className="relative z-10 flex h-12 shrink-0 items-center justify-center px-3">
        <div className="absolute left-3 top-1/2 -translate-y-1/2"><WorkMenuButton /></div>
      </div>
      {scene === 'plain' && <div aria-hidden
        className="pointer-events-none absolute left-1/2 top-[14%] hidden size-[34rem] max-w-[88vw] -translate-x-1/2 rounded-full bg-[var(--color-accent)] opacity-[0.06] blur-[90px] sm:block" />}
      <div className="relative z-[1] mx-auto flex w-full max-w-[var(--layout-message-max-w)] flex-1 flex-col justify-center px-[var(--layout-gutter-mobile)] pb-12 pt-4 sm:px-8">
        <header className="text-center">
          <div className="mb-4 flex justify-center sm:mb-5"><ModeSwitch mode="work" /></div>
          <h1 className="text-balance font-sans text-[1.6rem] font-semibold leading-[1.14] tracking-tight text-[var(--color-fg)] sm:text-[2.5rem] sm:leading-[1.12]">
            {greeting}{' '}
            <span className="font-normal text-[var(--color-fg-muted)]">{t('home.prompt')}</span>
          </h1>
        </header>

        <div className="mx-auto mt-7 w-full max-w-[44rem] sm:mt-10">
          {noModels && (
            <WorkNotice tone="warning" className="mb-2.5"
              action={<Button size="xs" variant="secondary" onClick={() => openSettings('models')}>{t('home.configureModels')}</Button>}>
              {t('home.noModels')}
            </WorkNotice>
          )}
          <WorkComposer
            draftKey="new"
            autoFocus
            illustrated
            prefill={prefill}
            placeholder={current ? t('home.placeholderIn', { name: current.name }) : t('home.placeholder')}
            disabled={noModels}
            onSubmit={submit}
            files
            connectors
            leading={<>
              <FolderChip current={current} workspaces={workspaces} onSelect={selectCwd} onPick={() => void pick()} />
              <WorkPermissionPicker value={permission} onChange={setPermission} />
              <PresetPicker presets={presets} models={models} value={currentPreset} onChange={applyPreset} />
            </>}
            trailing={<>
              <ThinkingPicker levels={thinkingLevels} value={selectedThinking ?? null} onChange={setThinking} />
              <ModelPicker models={models} value={model} onChange={(item) => { setPresetModelOverride(item); chooseModel(item) }} providerNames={providerNames} />
            </>}
          />
        </div>

        <div className="mx-auto mt-5 w-full max-w-[44rem]">
          <div className="flex flex-wrap items-center justify-center gap-2">
            {SUGGESTIONS.map(({ id, icon: Icon }) => (
              <button key={id} type="button" disabled={noModels}
                onClick={() => setPrefill({ text: t(`home.suggestions.${id}.prompt`), key: Date.now() })}
                className="home-suggestion group/suggestion inline-flex h-9 shrink-0 items-center gap-2 rounded-full bg-[var(--color-surface)] pl-3 pr-3.5 text-[13px] text-[var(--color-fg-muted)] transition-[color,background-color] duration-[var(--duration-fast)] ease-[var(--ease-out)] hover:text-[var(--color-fg)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)] disabled:pointer-events-none disabled:opacity-50">
                <Icon size={14} aria-hidden className="shrink-0 text-[var(--color-fg-subtle)] transition-colors duration-[var(--duration-fast)] group-hover/suggestion:text-[var(--color-accent)]" />
                <span className="whitespace-nowrap">{t(`home.suggestions.${id}.title`)}</span>
              </button>
            ))}
          </div>
          <RecentTasks />
          <p className="home-disclaimer mt-8 text-center text-xs text-[var(--color-fg-subtle)]">
            <span><ShieldCheck size={13} aria-hidden className="mr-1.5 inline-block align-text-bottom" />{t('home.footnote')}</span>
          </p>
        </div>
      </div>
    </div>
  )
}

function RecentTasks() {
  const { t, i18n } = useTranslation('work')
  const navigate = useNavigate()
  const sessions = useWork((s) => s.sessions)
  const recent = useMemo(() => [...sessions].sort((a, b) => Date.parse(b.modified) - Date.parse(a.modified)).slice(0, 3), [sessions])
  if (!recent.length) return null
  return (
    <div className="home-recent-slot mx-auto mt-8 w-full max-w-[34rem]">
      <section aria-label={t('home.recent')}>
        <h2 className="mb-1.5 px-3 text-[12px] font-medium text-[var(--color-fg-subtle)]">{t('home.recent')}</h2>
        <ul className="flex flex-col gap-px">
          {recent.map((session) => (
            <li key={session.id}>
              <button type="button" onClick={() => navigate(`/work/${encodeURIComponent(session.id)}`)}
                className="interactive flex w-full min-w-0 items-center gap-3 rounded-[12px] px-3 py-2 text-left hover:bg-[var(--color-bg-muted)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)]">
                <span className="min-w-0 flex-1 truncate text-[13.5px] text-[var(--color-fg)]">{session.title || t('session.untitled')}</span>
                <span className="inline-flex max-w-[40%] shrink-0 items-center gap-1 text-[12px] text-[var(--color-fg-subtle)]">
                  {session.running ? <Loader2 size={12} aria-label={t('sidebar.running')} className="animate-spin text-[var(--color-accent)]" />
                    : <Folder size={12} aria-hidden className="shrink-0" />}
                  <span className="truncate">{session.scratch ? t('home.noWorkspace') : workspaceName(session.cwd)}</span>
                  <span aria-hidden>·</span>
                  <time dateTime={session.modified} className="shrink-0">{new Date(session.modified).toLocaleDateString(i18n.language, { month: 'numeric', day: 'numeric' })}</time>
                </span>
              </button>
            </li>
          ))}
        </ul>
      </section>
    </div>
  )
}

function readTab(): WorkspaceTab {
  try {
    const value = localStorage.getItem(TAB_KEY)
    return value === 'files' || value === 'terminal' || (value === 'preview' && workPreviewBridge()) ? value : 'changes'
  } catch { return 'changes' }
}

/** Uncommitted change count and branch, kept fresh while the task runs. */
function useGitSummary(sessionId: string, enabled: boolean) {
  const [summary, setSummary] = useState<{ count: number; branch: string | null } | null>(null)
  useEffect(() => {
    if (!enabled) { setSummary(null); return }
    let valid = true
    let timer: ReturnType<typeof setTimeout> | undefined
    let inFlight = false
    let again = false
    const load = async () => {
      if (inFlight) { again = true; return }
      inFlight = true
      try {
        const status = await workspaceCall<GitStatus>(sessionId, 'git.status')
        if (valid) setSummary(status.kind === 'repository' ? { count: status.entries.length, branch: status.branch } : null)
      } catch {
        if (valid) setSummary(null)
      } finally {
        inFlight = false
        if (again && valid) { again = false; void load() }
      }
    }
    const schedule = () => {
      clearTimeout(timer)
      timer = setTimeout(() => { if (document.visibilityState !== 'hidden') void load() }, 600)
    }
    void load()
    const unsubscribe = subscribeAgent(({ event, data }) => {
      if ((event === 'session.view' || event === 'workspace.changed') && data.sessionId === sessionId) schedule()
    })
    window.addEventListener('focus', schedule)
    return () => {
      valid = false
      clearTimeout(timer)
      unsubscribe()
      window.removeEventListener('focus', schedule)
    }
  }, [sessionId, enabled])
  return summary
}

function WorkSessionPage({ sessionId }: { sessionId: string }) {
  const { t } = useTranslation('work')
  const navigate = useNavigate()
  const view = useWork((s) => s.views[sessionId])
  const stream = useWork((s) => s.streams[sessionId]) ?? EMPTY_STREAM
  const notice = useWork((s) => s.notices[sessionId])
  const error = useWork((s) => s.errors[sessionId])
  const providerNames = useProviderNames()
  const models = useWork((s) => s.models)
  const presets = useWork((s) => s.presets)
  const [handingOff, setHandingOff] = useState(false)
  const [status, setStatus] = useState<'loading' | 'ready' | 'missing' | 'failed'>(view ? 'ready' : 'loading')
  useEffect(() => {
    if (!useWork.getState().presetsLoaded) void useWork.getState().loadPresets().catch(() => {})
  }, [])
  const [panel, setPanel] = useState<{ open: boolean; tab: WorkspaceTab; visited: boolean }>(() => ({ open: false, tab: readTab(), visited: false }))
  const [atBottom, setAtBottom] = useState(true)
  const scrollRef = useRef<HTMLDivElement>(null)
  const stick = useRef(true)
  const ready = Boolean(view) && !view?.readOnly
  const git = useGitSummary(sessionId, ready && !view?.scratch)
  const [restore, setRestore] = useState<{ text: string; key: number; append?: boolean; images?: WorkImage[] }>()
  const loadImage = useCallback((messageId: string, index: number) => useWork.getState().loadImage(sessionId, messageId, index), [sessionId])
  const loadFile = useCallback(async (path: string) => {
    const file = await workspaceCall<{ kind: string; mimeType?: string; data?: string }>(sessionId, 'files.read', { path })
    if (file.kind !== 'image' || !file.data) throw new Error('not an image')
    return { mimeType: file.mimeType ?? 'image/png', data: file.data }
  }, [sessionId])
  const searchFiles = useCallback(
    async (query: string) => (await workspaceCall<FileSearch>(sessionId, 'files.search', { query, mode: 'name' })).results.map((result) => result.path),
    [sessionId],
  )
  const searchIssues = useCallback((query: string) => useWork.getState().searchIssues(sessionId, query), [sessionId])
  const previewRewind = useCallback(async (userId: string) => {
    try {
      return await useWork.getState().previewRewind(sessionId, userId)
    } catch (failure) { throw new Error(workErrorMessage(t, failure)) }
  }, [sessionId, t])
  const rewind = useCallback(async (userId: string) => {
    try {
      const count = await useWork.getState().rewind(sessionId, userId)
      toast.success(t('rewind.done', { count }))
    } catch (failure) { toast.error(workErrorMessage(t, failure)) }
  }, [sessionId, t])
  const undoRewind = useCallback(async (entryId: string) => {
    try {
      await useWork.getState().undoRewind(sessionId, entryId)
    } catch (failure) { toast.error(workErrorMessage(t, failure)) }
  }, [sessionId, t])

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

  // What extensions say (ctx.ui.notify) and put in the composer (setEditorText).
  useEffect(() => subscribeAgent(({ event, data }) => {
    if (event === 'session.extensionNotice' && data.sessionId === sessionId) {
      if (data.unsupported) toast.warning(t('extensions.unsupported.title'), t(`extensions.unsupported.${data.unsupported}`))
      else if (data.reload) toast.info(t('extensions.reloadRequested'))
      else if (data.message) {
        const title = data.extension ? t('extensions.fromExtension', { name: data.extension }) : t('extensions.notice')
        if (data.level === 'error') toast.error(title, data.message)
        else if (data.level === 'warning') toast.warning(title, data.message)
        else toast.info(data.message)
      }
    } else if (event === 'session.editorText' && data.sessionId === sessionId) {
      setRestore((previous) => ({ text: data.text, key: (previous?.key ?? 0) + 1 }))
    }
  }), [sessionId, t])

  useEffect(() => {
    useWork.getState().setViewing(sessionId)
    return () => { if (useWork.getState().viewing === sessionId) useWork.getState().setViewing(null) }
  }, [sessionId])

  useLayoutEffect(() => {
    const node = scrollRef.current
    if (node && stick.current) node.scrollTop = node.scrollHeight
  }, [view?.messages, stream, view?.approvals])

  if (status === 'missing' || status === 'failed' || !view) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-3 p-8 text-center text-sm text-[var(--color-fg-muted)]">
        {status === 'loading' ? <Loader2 size={18} aria-hidden className="animate-spin" /> : <p>{status === 'missing' ? t('session.notFound') : t('errors.generic')}</p>}
        {status !== 'loading' ? <Button variant="secondary" size="sm" onClick={() => navigate('/work')}>{t('session.backHome')}</Button> : null}
      </div>
    )
  }

  const submit = async (text: string, images: WorkImage[], files: string[]) => {
    try {
      await useWork.getState().prompt(sessionId, text, images, files)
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
  /** Opens a new task with the conversation before `userId`, that message waiting in its composer. */
  const forkAt = (userId: string) => run(async () => {
    const name = t('session.forkName', { name: view?.name || t('session.untitled') }).slice(0, 120)
    const { sessionId: id, draft } = await useWork.getState().forkSession(sessionId, { userId, name })
    saveDraft(id, draft)
    navigate(`/work/${encodeURIComponent(id)}`)
  })
  /** Puts withdrawn queued messages back into the composer. */
  const restoreQueue = (queue: WithdrawnWorkQueue) => {
    const text = [...queue.steering, ...queue.followUp].filter(Boolean).join('\n\n')
    if (text || queue.images?.length) {
      setRestore((previous) => ({ text, images: queue.images, key: (previous?.key ?? 0) + 1, append: true }))
    }
  }
  const queueMessage = async (text: string, images: WorkImage[], files: string[]) => {
    try {
      await useWork.getState().steer(sessionId, text, images, files)
      stick.current = true
      return true
    } catch (failure) {
      toast.error(workErrorMessage(t, failure))
      return false
    }
  }
  const queued = [...(view.queue?.steering ?? []), ...(view.queue?.followUp ?? [])]
  const showTab = (tab: WorkspaceTab, toggle = true) => {
    try { localStorage.setItem(TAB_KEY, tab) } catch { /* Preferences are optional. */ }
    setPanel((previous) => ({ open: toggle && previous.open && previous.tab === tab ? false : true, tab, visited: true }))
  }
  const scrollToBottom = () => {
    const node = scrollRef.current
    if (!node) return
    stick.current = true
    node.scrollTo({ top: node.scrollHeight, behavior: 'smooth' })
  }
  const approvals = view.approvals ?? []
  const questions = view.questions ?? []
  const todo = view.readOnly ? null : visibleTodo(view.messages, view.running)
  const checkpoints = !view.readOnly && !view.scratch
  const toggles: ReadonlyArray<{ tab: WorkspaceTab; icon: IconComponent; badge?: number }> = [
    ...(view.scratch ? [] : [{ tab: 'changes' as const, icon: GitBranch, badge: git?.count }]),
    { tab: 'files', icon: Files },
    { tab: 'terminal', icon: Terminal },
    ...(workPreviewBridge() ? [{ tab: 'preview' as const, icon: Globe }] : []),
  ]
  const followReplyLink = (event: ReactMouseEvent<HTMLDivElement>) => {
    if (event.defaultPrevented || event.button !== 0) return
    const link = (event.target as Element | null)?.closest?.('a[href]')
    if (!(link instanceof HTMLAnchorElement)) return
    const href = link.getAttribute('href') ?? ''
    if (link.closest('.prose-aivory') && isWorkspaceFileLink(href)) {
      event.preventDefault()
      if (view.readOnly) toast.error(t('errors.cwd_missing'))
      else run(async () => { await workspaceCall(sessionId, 'files.reveal', { path: href, markdownLink: true }) })
      return
    }
    // Local dev servers still open in the web preview on unmodified clicks.
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || view.readOnly || !workPreviewBridge() || !isLocalPreviewAddress(link.href)) return
    event.preventDefault()
    requestWorkPreview(link.href)
    showTab('preview', false)
  }

  return (
    <div className="relative flex min-h-0 min-w-0 flex-1" data-work-session>
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <header data-window-main-title className="flex h-12 shrink-0 items-center gap-2 pl-3 pr-2 sm:pl-5 [--aivory-header-padding:1.25rem]">
          <WorkMenuButton />
          <div className="flex min-w-0 flex-1 items-center gap-2">
            <h1 className="min-w-0 truncate text-[14px] font-medium text-[var(--color-fg)]" title={view.name || undefined}>{view.name || t('session.untitled')}</h1>
            {view.scratch || view.readOnly ? (
              <span className="inline-flex min-w-0 max-w-[45%] shrink items-center gap-1.5 rounded-full bg-[var(--color-bg-muted)] px-2.5 py-1 text-[12px] text-[var(--color-fg-muted)] max-sm:hidden"
                title={view.scratch ? t('home.noWorkspaceHint') : view.cwd}>
                <Folder size={12} aria-hidden className="shrink-0" />
                <span className="truncate">{view.scratch ? t('home.noWorkspace') : workspaceName(view.cwd)}</span>
              </span>
            ) : (
              <Tooltip content={`${t('session.revealFolder')} · ${view.cwd}`}>
                <button type="button" aria-label={`${t('session.revealFolder')}: ${workspaceName(view.cwd)}`} data-work-reveal
                  onClick={() => run(() => useWork.getState().revealWorkspace(view.cwd))}
                  className="interactive inline-flex min-w-0 max-w-[45%] shrink items-center gap-1.5 rounded-full bg-[var(--color-bg-muted)] px-2.5 py-1 text-[12px] text-[var(--color-fg-muted)] hover:bg-[var(--color-tool-idle)] hover:text-[var(--color-fg)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)] max-sm:hidden">
                  <FolderOpen size={12} aria-hidden className="shrink-0" />
                  <span className="truncate">{workspaceName(view.cwd)}</span>
                  {git?.branch && <>
                    <span aria-hidden className="text-[var(--color-fg-faint)]">·</span>
                    <GitBranch size={11} aria-hidden className="shrink-0" />
                    <span className="truncate font-mono text-[11.5px]">{git.branch}</span>
                  </>}
                </button>
              </Tooltip>
            )}
          </div>
          <WorkTimer workMs={view.workMs} runStartedAt={view.runStartedAt} className="max-sm:hidden" />
          <WorkSessionShare sessionId={sessionId} title={view.name || t('session.untitled')}
            messages={view.messages} pendingMessageId={PENDING_ID} />
          {!view.readOnly && (
            <div role="group" aria-label={t('workspace.title')} className="flex shrink-0 items-center gap-0.5">
              {toggles.map(({ tab, icon: Icon, badge }) => {
                const active = panel.open && panel.tab === tab
                return (
                  <WorkIconButton key={tab} label={t(`workspace.tabs.${tab}`)} active={active} aria-pressed={active}
                    onClick={() => showTab(tab)} className="relative">
                    <Icon size={16} aria-hidden />
                    {badge ? (
                      <span className="absolute -right-0.5 -top-0.5 min-w-4 rounded-full bg-[var(--color-accent)] px-1 text-center text-[10px] font-semibold tabular-nums leading-4 text-[var(--color-fg-inverted)]">
                        {badge > 99 ? '99+' : badge}
                      </span>
                    ) : null}
                  </WorkIconButton>
                )
              })}
            </div>
          )}
        </header>

        <div
          ref={scrollRef}
          onClick={followReplyLink}
          onScroll={(event) => {
            const node = event.currentTarget
            const near = node.scrollHeight - node.scrollTop - node.clientHeight < 120
            stick.current = near
            if (near !== atBottom) setAtBottom(near)
          }}
          className="min-h-0 flex-1 overflow-y-auto overscroll-contain"
        >
          <div className="mx-auto w-full max-w-[var(--layout-message-max-w)] px-[var(--layout-gutter-mobile)] pb-8 pt-4 sm:px-8">
            {view.readOnly ? <WorkNotice tone="warning" className="mb-6">{t('session.readOnly')}</WorkNotice> : null}
            {view.notice ? <WorkNotice className="mb-6">{view.notice}</WorkNotice> : null}
            <WorkTranscript view={view} stream={stream} models={models}
              onSwitchBranch={(userId) => run(() => useWork.getState().switchBranch(sessionId, userId))}
              onEdit={(userId, text) => perform(() => useWork.getState().editPrompt(sessionId, userId, text))}
              onFork={view.readOnly ? undefined : forkAt}
              onRetry={() => run(() => useWork.getState().retry(sessionId))}
              onOpenChanges={view.readOnly || view.scratch ? undefined : () => showTab('changes', false)}
              onPreviewRewind={checkpoints ? previewRewind : undefined} onRewind={checkpoints ? rewind : undefined} onUndoRewind={checkpoints ? undoRewind : undefined}
              onLoadImage={loadImage} onLoadFile={loadFile} />
            {notice ? (
              <p role="status" className="mt-5 inline-flex items-center gap-2 rounded-full bg-[var(--color-bg-muted)] px-3 py-1 text-[12.5px] text-[var(--color-fg-muted)]">
                {notice.kind === 'retry' || notice.kind === 'compacting' ? <Loader2 size={12} aria-hidden className="animate-spin" /> : null}
                {notice.kind === 'retry' ? t('session.retry', { attempt: notice.attempt, max: notice.maxAttempts })
                  : notice.kind === 'compacting' ? t('session.compacting') : t('session.compactionFailed')}
              </p>
            ) : null}
            {error ? (
              <WorkNotice tone="danger" className="mt-5"
                action={<WorkIconButton size="sm" tooltip={false} label={t('session.dismiss')} onClick={() => useWork.getState().dismissError(sessionId)}
                  className="size-6 text-[var(--color-danger)] hover:bg-transparent hover:text-[var(--color-danger)] hover:opacity-80"><X size={13} aria-hidden /></WorkIconButton>}>
                {error}
              </WorkNotice>
            ) : null}
          </div>
        </div>

        <div className="relative mx-auto w-full max-w-[var(--layout-message-max-w)] shrink-0 px-[var(--layout-gutter-mobile)] pb-4 sm:px-8">
          {!atBottom && (
            <button type="button" onClick={scrollToBottom} aria-label={t('session.scrollToBottom')}
              className="interactive absolute -top-11 left-1/2 z-10 inline-flex size-8 -translate-x-1/2 items-center justify-center rounded-full bg-[var(--color-surface)] text-[var(--color-fg-muted)] shadow-[var(--shadow-md)] hover:text-[var(--color-fg)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)]">
              <ArrowDown size={15} aria-hidden />
            </button>
          )}
          {queued.length > 0 && !view.readOnly && (
            <div className="mb-2.5">
              <QueuedMessages items={queued} idle={!view.running}
                onWithdraw={() => run(async () => restoreQueue(await useWork.getState().clearQueue(sessionId)))} />
            </div>
          )}
          {!view.readOnly && (
            <WorkExtensionBar extensions={view.extensions} running={view.running} onReload={async () => {
              try {
                await useWork.getState().reloadExtensions(sessionId)
              } catch (failure) { toast.error(workErrorMessage(t, failure)) }
            }} />
          )}
          {todo && <WorkTodoPanel todo={todo} running={view.running} />}
          {questions.length > 0 && !view.readOnly && (
            <div className="mb-2.5 flex max-h-[55vh] flex-col gap-2 overflow-y-auto">
              {questions.map((request) => {
                const answer = async (id: string, answers: WorkQuestionAnswer[] | null) => {
                  try {
                    await useWork.getState().answerQuestion(sessionId, id, answers)
                  } catch (failure) { toast.error(workErrorMessage(t, failure)) }
                }
                return request.source === 'plan'
                  ? <WorkPlanReview key={request.id} request={request} onAnswer={answer} />
                  : <WorkQuestionCard key={request.id} request={request} onAnswer={answer} />
              })}
            </div>
          )}
          {approvals.length > 0 && (
            <div className="mb-2.5 flex max-h-[40vh] flex-col gap-2 overflow-y-auto">
              {approvals.map((request) => (
                <WorkApprovalRequest key={request.id} request={request} onRespond={async (id, decision) => {
                  try {
                    await useWork.getState().respondPermission(sessionId, id, decision)
                  } catch (failure) { toast.error(workErrorMessage(t, failure)) }
                }} />
              ))}
            </div>
          )}
          <WorkComposer
            draftKey={sessionId}
            searchFiles={ready ? searchFiles : undefined}
            searchIssues={ready && view.github && !view.readOnly ? searchIssues : undefined}
            commands={view.readOnly ? undefined : view.commands}
            placeholder={view.readOnly ? t('session.readOnly') : view.running ? t('session.placeholderRunning') : t('session.placeholder')}
            running={view.running}
            disabled={view.readOnly}
            onSubmit={submit}
            onQueue={queueMessage}
            files={!view.readOnly}
            connectors={!view.readOnly}
            prefill={restore}
            onStop={() => run(async () => restoreQueue(await useWork.getState().abort(sessionId)))}
            leading={view.readOnly ? null : (
              <>
                <WorkPermissionPicker value={view.permission ?? 'ask'} disabled={view.running}
                  onChange={(permission) => run(() => useWork.getState().setPermission(sessionId, permission))} />
                <PresetPicker presets={presets} models={models} value={view.preset ?? null} disabled={view.running}
                  onChange={(name) => run(async () => {
                    const { modelMissing } = await useWork.getState().setPreset(sessionId, name)
                    if (modelMissing) toast.warning(t('presets.modelMissing'))
                  })} />
              </>
            )}
            trailing={view.readOnly ? null : (
              <>
                <ContextMeter percent={view.contextUsage?.percent} tokens={view.contextUsage?.tokens} contextWindow={view.contextUsage?.contextWindow}
                  limit={view.contextUsage?.limit} disabled={view.running} onCompact={() => run(() => useWork.getState().compact(sessionId))} onHandoff={() => setHandingOff(true)} />
                <ThinkingPicker levels={view.thinkingLevels} value={view.thinkingLevel} disabled={view.running}
                  onChange={(level) => run(() => useWork.getState().setThinkingLevel(sessionId, level))} />
                <ModelPicker models={models} value={view.model} disabled={view.running} providerNames={providerNames}
                  onChange={(model) => run(() => useWork.getState().setModel(sessionId, model))} />
              </>
            )}
          />
        </div>
      </div>
      <HandoffDialog task={handingOff ? { id: sessionId, title: view.name } : null} onClose={() => setHandingOff(false)} />
      {panel.visited && !view.readOnly && (
        <Suspense fallback={null}>
          <WorkspacePanel sessionId={sessionId} running={view.running} open={panel.open} tab={panel.tab}
            changeCount={git?.count ?? null}
            onTabChange={(tab) => showTab(tab, false)}
            onClose={() => setPanel((previous) => ({ ...previous, open: false }))} />
        </Suspense>
      )}
    </div>
  )
}
