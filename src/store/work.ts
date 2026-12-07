import { create } from 'zustand'
import {
  AgentError,
  agentCall,
  subscribeAgent,
  type WorkApprovalDecision,
  type WorkQuestionAnswer,
  type WorkCustomProvider,
  type WorkEvent,
  type WorkFileChange,
  type WorkImage,
  type WorkIssueList,
  type WorkModel,
  type WorkNotice,
  type WorkPermission,
  type WorkPreset,
  type WorkPresetList,
  type WorkProvider,
  type WithdrawnWorkQueue,
  type WorkSessionRow,
  type WorkSessionState,
  type WorkSessionView,
  type WorkStartedSession,
  type WorkStream,
  type WorkThinkingLevel,
  type WorkWorkspace,
} from '@/lib/desktop-agent'
import { notifyApprovals, notifyQuestions, notifyTaskFinished } from '@/lib/work-notifications'
import { ACCOUNT_PROVIDER } from '@/lib/work-account-state'

/**
 * Work mode state (desktop only). The agent host owns sessions; this store
 * mirrors what the renderer shows: the session list, the open sessions'
 * transcripts and their live stream.
 */
interface WorkState {
  sessions: WorkSessionRow[]
  sessionsLoaded: boolean
  workspaces: WorkWorkspace[]
  models: WorkModel[]
  modelsLoaded: boolean
  providers: WorkProvider[]
  customProviders: WorkCustomProvider[]
  views: Record<string, WorkSessionView>
  streams: Record<string, WorkStream>
  notices: Record<string, WorkNotice | null>
  errors: Record<string, string | null>
  hostStopped: boolean
  /** Tasks that finished while another task (or none) was on screen. */
  unread: Record<string, true>
  /** The task on screen; finishing it does not mark it unread. */
  viewing: string | null
  presets: WorkPreset[]
  presetsLoaded: boolean
  loadPresets: () => Promise<void>
  /** Adds or replaces a preset (renaming `previous`). */
  savePreset: (name: string, preset: Omit<WorkPreset, 'name'>, previous?: string) => Promise<void>
  removePreset: (name: string) => Promise<void>
  /** Switches a task to a preset (null: none); `modelMissing` when its model is not available. */
  setPreset: (sessionId: string, name: string | null) => Promise<{ modelMissing: boolean }>
  /** A new task with this one's conversation, or what came before `userId` (then its text is the draft). */
  forkSession: (sessionId: string, options?: { userId?: string; name?: string }) => Promise<{ sessionId: string; draft: string }>
  /** A new task that starts from a summary the model writes for `goal` (the draft). */
  handoff: (sessionId: string, goal: string) => Promise<{ sessionId: string; draft: string }>
  setViewing: (sessionId: string | null) => void
  init: () => void
  loadSessions: () => Promise<void>
  loadWorkspaces: () => Promise<void>
  loadModels: () => Promise<void>
  loadProviders: () => Promise<void>
  pickWorkspace: () => Promise<WorkWorkspace | null>
  forgetWorkspace: (path: string) => Promise<void>
  revealWorkspace: (path: string) => Promise<void>
  openSession: (sessionId: string) => Promise<WorkSessionView>
  /**
   * Creates a task and sends its first message. `onCreated` runs as soon as the
   * task exists, before the message is sent, so the page can open it and its
   * stop button works while the first request is still starting.
   */
  startSession: (input: { cwd?: string; permission: WorkPermission; text: string; images?: WorkImage[]; files?: string[]; provider?: string; modelId?: string; thinkingLevel?: WorkThinkingLevel; preset?: string; onCreated?: (sessionId: string) => void }) => Promise<string>
  /** `files`: paths the user attached from the computer, readable by the agent. */
  prompt: (sessionId: string, text: string, images?: WorkImage[], files?: string[]) => Promise<void>
  /** Sends a message while the agent works; it joins the queue for the next model call. */
  steer: (sessionId: string, text: string, images?: WorkImage[], files?: string[]) => Promise<void>
  clearQueue: (sessionId: string) => Promise<WithdrawnWorkQueue>
  compact: (sessionId: string) => Promise<void>
  /** Opens the task again so newly approved (or withdrawn) extensions apply. */
  reloadExtensions: (sessionId: string) => Promise<void>
  loadImage: (sessionId: string, messageId: string, index: number) => Promise<WorkImage>
  /** Stops the agent and returns the messages that were still queued. */
  abort: (sessionId: string) => Promise<WithdrawnWorkQueue>
  switchBranch: (sessionId: string, userId: string) => Promise<void>
  editPrompt: (sessionId: string, userId: string, text: string) => Promise<void>
  retry: (sessionId: string) => Promise<void>
  /** The files that would change if the folder went back to before `userId`. */
  previewRewind: (sessionId: string, userId: string) => Promise<{ files: WorkFileChange[]; total: number }>
  /** Puts the folder's files back as they were before `userId`; returns how many changed. */
  rewind: (sessionId: string, userId: string) => Promise<number>
  /** Undoes a rewind (the restore notice `entryId`). */
  undoRewind: (sessionId: string, entryId: string) => Promise<void>
  /** Open GitHub issues for "#" in the composer. */
  searchIssues: (sessionId: string, query: string) => Promise<WorkIssueList>
  setModel: (sessionId: string, model: Pick<WorkModel, 'provider' | 'id'>) => Promise<void>
  setThinkingLevel: (sessionId: string, level: WorkThinkingLevel) => Promise<void>
  setPermission: (sessionId: string, permission: WorkPermission) => Promise<void>
  respondPermission: (sessionId: string, id: string, decision: WorkApprovalDecision) => Promise<void>
  /** Answers a question the agent asked; null dismisses it. */
  answerQuestion: (sessionId: string, id: string, answers: WorkQuestionAnswer[] | null) => Promise<void>
  rename: (sessionId: string, name: string) => Promise<void>
  remove: (sessionId: string) => Promise<void>
  dismissError: (sessionId: string) => void
  saveKey: (providerId: string, apiKey: string) => Promise<void>
  deleteKey: (providerId: string) => Promise<void>
  saveCustomProvider: (input: Omit<WorkCustomProvider, 'hasKey'> & { apiKey?: string }) => Promise<void>
  deleteCustomProvider: (id: string) => Promise<void>
}

const UNREAD_KEY = 'aivory.work.unread'
const MAX_UNREAD = 100

function readUnread(): Record<string, true> {
  try {
    const ids: unknown = JSON.parse(localStorage.getItem(UNREAD_KEY) ?? '[]')
    return Array.isArray(ids) ? Object.fromEntries(ids.filter((id): id is string => typeof id === 'string').slice(-MAX_UNREAD).map((id) => [id, true as const])) : {}
  } catch {
    return {}
  }
}

function saveUnread(unread: Record<string, true>) {
  try { localStorage.setItem(UNREAD_KEY, JSON.stringify(Object.keys(unread).slice(-MAX_UNREAD))) } catch { /* storage full or unavailable */ }
}

function withoutKey(unread: Record<string, true>, sessionId: string): Record<string, true> {
  const next = { ...unread }
  delete next[sessionId]
  return next
}

const EMPTY_STREAM: WorkStream = { message: null, tools: [] }
const EMPTY_QUEUE: WithdrawnWorkQueue = { steering: [], followUp: [] }
/** Id of the user message shown optimistically until the host appends it. */
export const PENDING_ID = 'pending-user'
let unsubscribe: (() => void) | null = null
let sessionsTimer: ReturnType<typeof setTimeout> | null = null

function mergeState(view: WorkSessionView, state: WorkSessionState): WorkSessionView {
  return {
    ...view,
    model: state.model,
    thinkingLevel: state.thinkingLevel,
    thinkingLevels: state.thinkingLevels,
    running: state.running,
    permission: state.permission ?? view.permission,
    preset: state.preset !== undefined ? state.preset : view.preset,
    approvals: state.approvals ?? view.approvals,
    questions: state.questions ?? view.questions,
    contextUsage: state.contextUsage,
    queue: state.queue ?? view.queue,
    extensions: state.extensions ?? view.extensions,
    workMs: state.workMs ?? view.workMs,
    runStartedAt: state.runStartedAt !== undefined ? state.runStartedAt : view.runStartedAt,
    name: state.name || view.name,
  }
}

export const useWork = create<WorkState>((set, get) => {
  /** Run a session request, reopening the session once if the host restarted. */
  async function withSession<T>(sessionId: string, run: () => Promise<T>): Promise<T> {
    try {
      return await run()
    } catch (error) {
      if (!(error instanceof AgentError) || error.code !== 'session_not_open') throw error
      await get().openSession(sessionId)
      return run()
    }
  }

  /** Keeps a task the host just opened (a fork or a handoff); returns its id and composer draft. */
  function opened({ draft, ...view }: WorkStartedSession) {
    set((s) => ({
      views: { ...s.views, [view.sessionId]: view },
      streams: { ...s.streams, [view.sessionId]: view.stream ?? EMPTY_STREAM },
    }))
    return { sessionId: view.sessionId, draft }
  }

  function handle(event: WorkEvent) {
    switch (event.event) {
      case 'session.view':
        notifyApprovals(event.data.sessionId, event.data.approvals)
        notifyQuestions(event.data.sessionId, event.data.questions)
        set((s) => {
          const { sessionId, running } = event.data
          const notice = s.notices[sessionId]
          return {
            views: { ...s.views, [sessionId]: event.data },
            streams: { ...s.streams, [sessionId]: event.data.stream ?? EMPTY_STREAM },
            ...(!running && (notice?.kind === 'retry' || notice?.kind === 'compacting')
              ? { notices: { ...s.notices, [sessionId]: null } } : {}),
          }
        })
        break
      case 'session.state':
        notifyApprovals(event.data.sessionId, event.data.approvals)
        notifyQuestions(event.data.sessionId, event.data.questions)
        set((s) => {
          const view = s.views[event.data.sessionId]
          return view ? { views: { ...s.views, [event.data.sessionId]: mergeState(view, event.data) } } : {}
        })
        break
      case 'session.append':
        set((s) => {
          const view = s.views[event.data.sessionId]
          if (!view || view.messages.some((message) => message.id === event.data.message.id)) return {}
          // The real user message replaces the optimistic one shown on send.
          const messages = event.data.message.role === 'user' ? view.messages.filter((message) => message.id !== PENDING_ID) : view.messages
          return { views: { ...s.views, [event.data.sessionId]: { ...view, messages: [...messages, event.data.message] } } }
        })
        break
      case 'session.stream': {
        const { sessionId, message, tools } = event.data
        set((s) => ({ streams: { ...s.streams, [sessionId]: { message, tools } } }))
        break
      }
      case 'session.error':
        set((s) => ({ errors: { ...s.errors, [event.data.sessionId]: event.data.message } }))
        break
      case 'session.notice': {
        const { sessionId, ...notice } = event.data
        set((s) => ({ notices: { ...s.notices, [sessionId]: notice } }))
        break
      }
      case 'session.noticeCleared': {
        const { sessionId, kind } = event.data
        set((s) => s.notices[sessionId]?.kind === kind ? { notices: { ...s.notices, [sessionId]: null } } : {})
        break
      }
      case 'session.finished': {
        const { sessionId, runId, status } = event.data
        notifyTaskFinished(sessionId, runId, status)
        if (status !== 'aborted' && get().viewing !== sessionId && !get().unread[sessionId]) {
          const unread = { ...get().unread, [sessionId]: true as const }
          saveUnread(unread)
          set({ unread })
        }
        break
      }
      case 'sessions.changed':
        if (sessionsTimer) clearTimeout(sessionsTimer)
        sessionsTimer = setTimeout(() => { sessionsTimer = null; void get().loadSessions() }, 250)
        break
      case 'host.exit':
        // Open sessions are gone from the host; they reopen on the next action.
        set((s) => ({
          hostStopped: true,
          views: Object.fromEntries(Object.entries(s.views).map(([id, view]) => [id, { ...view, running: false, approvals: [], questions: [], runStartedAt: null }])),
          streams: {},
          notices: {},
        }))
        break
    }
  }

  return {
    unread: readUnread(),
    viewing: null,
    setViewing: (sessionId) => {
      if (sessionId && get().unread[sessionId]) {
        const unread = withoutKey(get().unread, sessionId)
        saveUnread(unread)
        set({ viewing: sessionId, unread })
      } else {
        set({ viewing: sessionId })
      }
    },
    sessions: [],
    sessionsLoaded: false,
    presets: [],
    presetsLoaded: false,

    loadPresets: async () => {
      const { presets } = await agentCall<WorkPresetList>('presets.list')
      set({ presets, presetsLoaded: true })
    },

    savePreset: async (name, preset, previous) => {
      const { presets } = await agentCall<WorkPresetList>('presets.save', { name, preset, ...(previous ? { previous } : {}) })
      set({ presets, presetsLoaded: true })
    },

    removePreset: async (name) => {
      const { presets } = await agentCall<WorkPresetList>('presets.remove', { name })
      set({ presets, presetsLoaded: true })
    },

    setPreset: async (sessionId, name) => {
      const state = await withSession(sessionId, () => agentCall<WorkSessionState & { modelMissing?: boolean }>('session.setPreset', { sessionId, name }))
      return { modelMissing: Boolean(state?.modelMissing) }
    },

    forkSession: async (sessionId, options = {}) => {
      const view = await withSession(sessionId, () => agentCall<WorkStartedSession>('sessions.fork', {
        sessionId, ...(options.userId ? { userId: options.userId } : {}), ...(options.name ? { name: options.name } : {}),
      }))
      return opened(view)
    },

    handoff: async (sessionId, goal) => {
      const view = await withSession(sessionId, () => agentCall<WorkStartedSession>('sessions.handoff', { sessionId, goal }))
      return opened(view)
    },

    workspaces: [],
    models: [],
    modelsLoaded: false,
    providers: [],
    customProviders: [],
    views: {},
    streams: {},
    notices: {},
    errors: {},
    hostStopped: false,

    init: () => {
      if (unsubscribe) return
      unsubscribe = subscribeAgent(handle)
    },

    loadSessions: async () => {
      const sessions = await agentCall<WorkSessionRow[]>('sessions.list')
      // Forget unread marks of tasks that no longer exist.
      const known = new Set(sessions.map((row) => row.id))
      const unread = get().unread
      const kept = Object.keys(unread).filter((id) => known.has(id))
      if (kept.length !== Object.keys(unread).length) {
        const next = Object.fromEntries(kept.map((id) => [id, true as const]))
        saveUnread(next)
        set({ sessions, sessionsLoaded: true, unread: next })
      } else {
        set({ sessions, sessionsLoaded: true })
      }
    },

    loadWorkspaces: async () => {
      set({ workspaces: await agentCall<WorkWorkspace[]>('workspaces.list') })
    },

    loadModels: async () => {
      const listed = await agentCall<WorkModel[]>('models.list')
      // Account models come first: they are the default unless the member
      // picked one of their own providers' models.
      const models = [...listed.filter((model) => model.provider === ACCOUNT_PROVIDER), ...listed.filter((model) => model.provider !== ACCOUNT_PROVIDER)]
      set({ models, modelsLoaded: true })
    },

    loadProviders: async () => {
      const [providers, customProviders] = await Promise.all([
        agentCall<WorkProvider[]>('providers.list'),
        agentCall<WorkCustomProvider[]>('providers.customList'),
      ])
      set({ providers, customProviders })
    },

    pickWorkspace: async () => {
      const picked = await agentCall<WorkWorkspace | null>('workspaces.pick')
      if (picked) await get().loadWorkspaces()
      return picked
    },

    forgetWorkspace: async (path) => {
      await agentCall('workspaces.forget', { path })
      await get().loadWorkspaces()
    },

    revealWorkspace: async (path) => {
      await agentCall('workspaces.reveal', { path })
    },

    openSession: async (sessionId) => {
      const view = await agentCall<WorkSessionView>('sessions.open', { sessionId })
      set((s) => ({
        hostStopped: false,
        views: { ...s.views, [sessionId]: view },
        streams: { ...s.streams, [sessionId]: view.stream ?? EMPTY_STREAM },
      }))
      return view
    },

    startSession: async ({ cwd, permission, text, images, files, provider, modelId, thinkingLevel, preset, onCreated }) => {
      const view = await agentCall<WorkSessionView>('sessions.create', {
        ...(cwd ? { cwd } : {}),
        permission,
        ...(provider && modelId ? { provider, modelId } : {}),
        ...(thinkingLevel ? { thinkingLevel } : {}),
        ...(preset ? { preset } : {}),
      })
      set((s) => ({
        hostStopped: false,
        views: { ...s.views, [view.sessionId]: view },
        streams: { ...s.streams, [view.sessionId]: EMPTY_STREAM },
      }))
      onCreated?.(view.sessionId)
      await get().prompt(view.sessionId, text, images, files)
      return view.sessionId
    },

    prompt: async (sessionId, text, images = [], files = []) => {
      const pending = {
        id: PENDING_ID, role: 'user' as const, timestamp: new Date().toISOString(),
        blocks: [{ kind: 'text' as const, text }, ...images.map(({ mimeType, data }) => ({ kind: 'image' as const, mimeType, data, text: '' }))],
      }
      set((s) => {
        const view = s.views[sessionId]
        return {
          errors: { ...s.errors, [sessionId]: null },
          notices: { ...s.notices, [sessionId]: null },
          ...(view ? { views: { ...s.views, [sessionId]: { ...view, running: true, messages: [...view.messages.filter((message) => message.id !== PENDING_ID), pending] } } } : {}),
        }
      })
      try {
        await withSession(sessionId, () => agentCall('session.prompt', { sessionId, text, images, ...(files.length ? { files } : {}) }))
      } catch (error) {
        set((s) => {
          const view = s.views[sessionId]
          return view ? { views: { ...s.views, [sessionId]: { ...view, running: false, messages: view.messages.filter((message) => message.id !== PENDING_ID) } } } : {}
        })
        throw error
      }
    },

    steer: async (sessionId, text, images = [], files = []) => {
      set((s) => ({ errors: { ...s.errors, [sessionId]: null } }))
      const reply = await withSession(sessionId, () => agentCall<{ accepted: boolean; queued?: boolean }>('session.steer', { sessionId, text, images, ...(files.length ? { files } : {}) }))
      if (reply.queued) return
      // The turn ended before the message arrived, so it started a new one.
      set((s) => {
        const view = s.views[sessionId]
        return view ? { views: { ...s.views, [sessionId]: { ...view, running: true } } } : {}
      })
    },

    clearQueue: async (sessionId) => {
      const queue = await withSession(sessionId, () => agentCall<WithdrawnWorkQueue>('session.clearQueue', { sessionId }))
      return queue ?? EMPTY_QUEUE
    },

    compact: async (sessionId) => {
      set((s) => ({ errors: { ...s.errors, [sessionId]: null } }))
      await withSession(sessionId, () => agentCall('session.compact', { sessionId }))
    },

    reloadExtensions: async (sessionId) => {
      const view = await withSession(sessionId, () => agentCall<WorkSessionView>('session.reloadExtensions', { sessionId }))
      set((s) => ({ views: { ...s.views, [sessionId]: view }, streams: { ...s.streams, [sessionId]: view.stream ?? EMPTY_STREAM } }))
    },

    loadImage: (sessionId, messageId, index) =>
      withSession(sessionId, () => agentCall<WorkImage>('session.image', { sessionId, messageId, index })),

    abort: async (sessionId) => {
      const reply = await withSession(sessionId, () => agentCall<{ ok: boolean; queue?: WithdrawnWorkQueue }>('session.abort', { sessionId }))
      return reply?.queue ?? EMPTY_QUEUE
    },

    switchBranch: async (sessionId, userId) => {
      set((s) => ({ errors: { ...s.errors, [sessionId]: null }, notices: { ...s.notices, [sessionId]: null } }))
      await withSession(sessionId, () => agentCall('session.branch', { sessionId, userId }))
    },

    editPrompt: async (sessionId, userId, text) => {
      set((s) => ({ errors: { ...s.errors, [sessionId]: null }, notices: { ...s.notices, [sessionId]: null } }))
      await withSession(sessionId, () => agentCall('session.editPrompt', { sessionId, userId, text }))
    },

    retry: async (sessionId) => {
      set((s) => ({ errors: { ...s.errors, [sessionId]: null }, notices: { ...s.notices, [sessionId]: null } }))
      await withSession(sessionId, () => agentCall('session.retry', { sessionId }))
    },

    previewRewind: (sessionId, userId) =>
      withSession(sessionId, () => agentCall<{ files: WorkFileChange[]; total: number }>('session.checkpointPreview', { sessionId, userId })),

    rewind: async (sessionId, userId) => {
      const reply = await withSession(sessionId, () => agentCall<{ total: number; view: WorkSessionView }>('session.restoreCheckpoint', { sessionId, userId }))
      return reply.total
    },

    undoRewind: async (sessionId, entryId) => {
      await withSession(sessionId, () => agentCall('session.undoRestore', { sessionId, entryId }))
    },

    searchIssues: (sessionId, query) => agentCall<WorkIssueList>('github.issues', { sessionId, query }),

    setModel: async (sessionId, model) => {
      await withSession(sessionId, () => agentCall('session.setModel', { sessionId, provider: model.provider, modelId: model.id }))
    },

    setThinkingLevel: async (sessionId, level) => {
      await withSession(sessionId, () => agentCall('session.setThinkingLevel', { sessionId, level }))
    },

    setPermission: async (sessionId, permission) => {
      await withSession(sessionId, () => agentCall('session.setPermission', { sessionId, permission }))
    },

    answerQuestion: async (sessionId, id, answers) => {
      await agentCall('session.answer', { sessionId, id, answers })
    },
    respondPermission: async (sessionId, id, { allow, scope, reason }) => {
      await agentCall('session.respondPermission', {
        sessionId, id, allow,
        ...(allow && scope === 'session' ? { scope } : {}),
        ...(!allow && reason?.trim() ? { reason: reason.trim() } : {}),
      })
    },

    rename: async (sessionId, name) => {
      await agentCall('sessions.rename', { sessionId, name })
      set((s) => {
        const view = s.views[sessionId]
        return {
          sessions: s.sessions.map((row) => (row.id === sessionId ? { ...row, title: name } : row)),
          ...(view ? { views: { ...s.views, [sessionId]: { ...view, name } } } : {}),
        }
      })
    },

    remove: async (sessionId) => {
      await agentCall('sessions.delete', { sessionId })
      set((s) => {
        const views = { ...s.views }
        const streams = { ...s.streams }
        delete views[sessionId]
        delete streams[sessionId]
        const unread = s.unread[sessionId] ? withoutKey(s.unread, sessionId) : s.unread
        if (unread !== s.unread) saveUnread(unread)
        return { views, streams, unread, sessions: s.sessions.filter((row) => row.id !== sessionId) }
      })
    },

    dismissError: (sessionId) => set((s) => ({ errors: { ...s.errors, [sessionId]: null } })),

    saveKey: async (providerId, apiKey) => {
      await agentCall('providers.saveKey', { providerId, apiKey })
      await Promise.all([get().loadProviders(), get().loadModels()])
    },

    deleteKey: async (providerId) => {
      await agentCall('providers.deleteKey', { providerId })
      await Promise.all([get().loadProviders(), get().loadModels()])
    },

    saveCustomProvider: async (input) => {
      await agentCall('providers.saveCustom', input)
      await Promise.all([get().loadProviders(), get().loadModels()])
    },

    deleteCustomProvider: async (id) => {
      await agentCall('providers.deleteCustom', { id })
      await Promise.all([get().loadProviders(), get().loadModels()])
    },
  }
})

/** Last model the user picked for new tasks, remembered on this device. */
const MODEL_KEY = 'aivory.work.model'

export function rememberedModel(): { provider: string; id: string } | null {
  try {
    const value = JSON.parse(localStorage.getItem(MODEL_KEY) || 'null')
    return value && typeof value.provider === 'string' && typeof value.id === 'string' ? value : null
  } catch {
    return null
  }
}

export function rememberModel(model: { provider: string; id: string }): void {
  try {
    localStorage.setItem(MODEL_KEY, JSON.stringify({ provider: model.provider, id: model.id }))
  } catch {
    /* Best effort. */
  }
}
