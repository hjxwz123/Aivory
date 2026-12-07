// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import type { VoiceStreamHandlers } from '@/lib/audio-stream'
import type { BrowserSpeechHandlers } from '@/lib/browser-speech'

const voice = vi.hoisted(() => ({
  user: null as { id: string; role: string; settings?: Record<string, unknown>; permissions?: { allow_voice_transcription: boolean } } | null,
  capabilities: vi.fn(), transcribe: vi.fn(), encodeWav: vi.fn(), startStream: vi.fn(), startBrowser: vi.fn(), browserSupported: false,
  agentCall: vi.fn(),
}))

vi.mock('react-i18next', async (load) => ({
  ...await load<typeof import('react-i18next')>(),
  useTranslation: () => ({ t: (key: string, values?: Record<string, unknown>) => values?.count !== undefined ? `${key}:${values.count}` : key }),
}))
vi.mock('@/hooks/use-toast', () => ({ toast: { error: vi.fn() } }))
vi.mock('@/store/auth', () => ({
  useAuth: Object.assign((select: (state: { user: typeof voice.user }) => unknown) => select({ user: voice.user }), {
    getState: () => ({ user: voice.user }), subscribe: () => () => {},
  }),
}))
vi.mock('@/api/endpoints', async (load) => ({
  ...await load<typeof import('@/api/endpoints')>(),
  audioApi: { capabilities: voice.capabilities, transcribe: voice.transcribe },
}))
vi.mock('@/lib/audio', () => ({ encodeWavFromBlob: voice.encodeWav }))
vi.mock('@/lib/audio-stream', () => ({ startVoiceStream: voice.startStream }))
vi.mock('@/lib/browser-speech', async (load) => ({
  ...await load<typeof import('@/lib/browser-speech')>(),
  browserSpeechSupported: () => voice.browserSupported,
  startBrowserSpeech: voice.startBrowser,
}))

vi.mock('@/lib/desktop-agent', async (load) => ({
  ...await load<typeof import('@/lib/desktop-agent')>(),
  agentCall: voice.agentCall,
}))

const { WorkComposer, QueuedMessages, ContextMeter } = await import('@/components/work/work-composer')

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  voice.user = null
  voice.browserSupported = false
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
  vi.unstubAllGlobals()
})

const render = (element: React.ReactElement) => act(async () => root.render(createElement(TooltipProvider, null, element)))
const textarea = () => container.querySelector('textarea')!
async function type(value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!
  await act(async () => {
    setter.call(textarea(), value)
    textarea().dispatchEvent(new Event('input', { bubbles: true }))
  })
}
const action = (name: string) => container.querySelector<HTMLButtonElement>(`[data-work-action="${name}"]`)

describe('work composer', () => {
  it('queues a draft while the agent runs and keeps the stop button', async () => {
    const onQueue = vi.fn(async () => true)
    const onSubmit = vi.fn(async () => true)
    const onStop = vi.fn()
    await render(createElement(WorkComposer, { placeholder: 'p', running: true, onSubmit, onQueue, onStop }))
    expect(action('queue')).toBeNull()
    expect(action('stop')).not.toBeNull()
    await type('  also check tests  ')
    expect(action('queue')).not.toBeNull()
    await act(async () => action('queue')!.click())
    expect(onQueue).toHaveBeenCalledWith('also check tests', [], [])
    expect(onSubmit).not.toHaveBeenCalled()
    expect(textarea().value).toBe('')

    await type('second')
    await act(async () => textarea().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })))
    expect(onQueue).toHaveBeenLastCalledWith('second', [], [])
    await act(async () => action('stop')!.click())
    expect(onStop).toHaveBeenCalledTimes(1)
  })

  it('does not send while running without a queue handler', async () => {
    const onSubmit = vi.fn(async () => true)
    await render(createElement(WorkComposer, { placeholder: 'p', running: true, onSubmit }))
    await type('hello')
    expect(action('queue')).toBeNull()
    await act(async () => textarea().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })))
    expect(onSubmit).not.toHaveBeenCalled()
    expect(textarea().value).toBe('hello')
  })

  it('restores withdrawn image-only messages alongside the draft and sends their original bytes once', async () => {
    const props = { placeholder: 'p', onSubmit: vi.fn(async () => true) }
    const image = { mimeType: 'image/png', data: 'iVBORw0KGgo=' }
    await render(createElement(WorkComposer, props))
    await type('draft')
    const prefill = { text: '', key: 1, append: true, images: [image, image] }
    await render(createElement(WorkComposer, { ...props, prefill }))
    await render(createElement(WorkComposer, { ...props, prefill: { ...prefill } }))
    expect(textarea().value).toBe('draft')
    await act(async () => textarea().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })))
    expect(props.onSubmit).toHaveBeenCalledWith('draft', [image, image], [])
  })

  it('keeps every restored image when the combined queue exceeds the limit and allows removing one', async () => {
    const onSubmit = vi.fn(async () => true)
    const image = { mimeType: 'image/png', data: 'iVBORw0KGgo=' }
    const images = Array.from({ length: 11 }, () => image)
    await render(createElement(WorkComposer, { placeholder: 'p', onSubmit, prefill: { text: '', key: 1, images } }))
    await act(async () => textarea().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })))
    expect(onSubmit).not.toHaveBeenCalled()
    expect(container.querySelectorAll('img')).toHaveLength(11)
    await act(async () => container.querySelector<HTMLButtonElement>('button[aria-label="composer.removeAttachment"]')!.click())
    await act(async () => textarea().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })))
    expect(onSubmit).toHaveBeenCalledWith('', images.slice(1), [])
  })

  it('puts restored messages in front of the current draft', async () => {
    const props = { placeholder: 'p', onSubmit: vi.fn(async () => true) }
    await render(createElement(WorkComposer, props))
    await type('draft')
    await render(createElement(WorkComposer, { ...props, prefill: { text: 'queued one', key: 1, append: true } }))
    expect(textarea().value).toBe('queued one\n\ndraft')
    await render(createElement(WorkComposer, { ...props, prefill: { text: 'replace', key: 2 } }))
    expect(textarea().value).toBe('replace')
  })
})

describe('work composer dictation', () => {
  it('records a clip with the server voice model and appends the transcription to a draft', async () => {
    voice.user = { id: 'clip-user', role: 'user' }
    voice.capabilities.mockResolvedValue({ provider: 'gpt', enabled: true })
    const release = vi.fn()
    const getUserMedia = vi.fn(async () => ({ getTracks: () => [{ stop: release }] }))
    vi.stubGlobal('navigator', Object.create(navigator, { mediaDevices: { value: { getUserMedia } } }))
    vi.stubGlobal('MediaRecorder', class {
      mimeType = 'audio/webm'
      state = 'inactive'
      ondataavailable?: (event: { data: Blob }) => void
      onstop?: () => void
      start() { this.state = 'recording' }
      stop() {
        this.state = 'inactive'
        this.ondataavailable?.({ data: new Blob(['audio']) })
        this.onstop?.()
      }
    })
    const wav = new Blob(['wave'], { type: 'audio/wav' })
    voice.encodeWav.mockResolvedValue(wav)
    voice.transcribe.mockResolvedValue({ text: 'run the tests' })
    const onSubmit = vi.fn(async () => true)
    await render(createElement(WorkComposer, { placeholder: 'p', onSubmit }))
    await type('please')
    await act(async () => action('voice')!.click())
    expect(getUserMedia).toHaveBeenCalledWith({ audio: true })
    expect(action('voice')?.getAttribute('aria-label')).toBe('voice.stop')
    expect(action('send')?.disabled).toBe(true)
    await act(async () => action('voice')!.click())
    expect(release).toHaveBeenCalledOnce()
    expect(voice.transcribe).toHaveBeenCalledWith(wav, 'audio.wav', expect.any(Number), expect.any(AbortSignal))
    expect(textarea().value).toBe('please run the tests')
    expect(onSubmit).not.toHaveBeenCalled()
  })

  it('previews live speech and cancels it when switching to a different task', async () => {
    voice.user = { id: 'stream-user', role: 'user' }
    voice.capabilities.mockResolvedValue({ provider: 'volcano', enabled: true })
    let handlers!: VoiceStreamHandlers
    const cancel = vi.fn()
    voice.startStream.mockImplementationOnce(async (callbacks: VoiceStreamHandlers) => {
      handlers = callbacks
      handlers.onReady?.()
      return { cancel, stop: vi.fn() }
    })
    const props = { placeholder: 'p', onSubmit: vi.fn(async () => true) }
    await render(createElement(WorkComposer, { ...props, draftKey: 'voice-task-a' }))
    await type('existing draft')
    await act(async () => action('voice')!.click())
    await act(async () => handlers.onPartial?.('live speech'))
    expect(container.querySelector('[data-work-voice-preview]')?.textContent).toBe('live speech')
    expect(textarea().value).toBe('existing draft')
    await render(createElement(WorkComposer, { ...props, draftKey: 'voice-task-b' }))
    expect(cancel).toHaveBeenCalledOnce()
    await act(async () => handlers.onFinal?.('late speech'))
    expect(textarea().value).toBe('')
    expect(container.querySelector('[data-work-voice-preview]')).toBeNull()
  })

  it('uses the browser recognition preference even when the server model is available', async () => {
    voice.user = { id: 'browser-user', role: 'user', settings: { speech_recognition: 'browser' } }
    voice.browserSupported = true
    voice.capabilities.mockResolvedValue({ provider: 'gpt', enabled: true })
    voice.startBrowser.mockImplementationOnce((_language, handlers: BrowserSpeechHandlers) => {
      handlers.onStart?.()
      return { cancel: vi.fn(), stop: () => { handlers.onFinal?.('识别成功'); handlers.onEnd?.() } }
    })
    await render(createElement(WorkComposer, { placeholder: 'p', onSubmit: vi.fn(async () => true) }))
    await type('语音')
    await act(async () => action('voice')!.click())
    await act(async () => action('voice')!.click())
    expect(textarea().value).toBe('语音识别成功')
  })
})

describe('queued messages', () => {
  it('lists up to three messages, counts the rest and withdraws them', async () => {
    const onWithdraw = vi.fn()
    await render(createElement(QueuedMessages, { items: ['one', 'two', '', 'four'], onWithdraw }))
    const items = Array.from(container.querySelectorAll('[data-work-queue] li'), (item) => item.textContent)
    expect(items).toEqual(['one', 'two', 'session.imagePlaceholder', 'session.queuedMore:1'])
    expect(container.textContent).toContain('session.queuedHint')
    await act(async () => container.querySelector<HTMLButtonElement>('[data-work-queue] button')!.click())
    expect(onWithdraw).toHaveBeenCalledTimes(1)
    await render(createElement(QueuedMessages, { items: ['one'], idle: true }))
    expect(container.textContent).toContain('session.queuedIdleHint')
    expect(container.querySelector('[data-work-queue] button')).toBeNull()
    await render(createElement(QueuedMessages, { items: [] }))
    expect(container.querySelector('[data-work-queue]')).toBeNull()
  })
})

describe('context meter', () => {
  it('is a plain indicator without a compaction handler and a menu trigger with one', async () => {
    await render(createElement(ContextMeter, { percent: 82.4 }))
    expect(container.querySelector('[role="img"]')?.getAttribute('aria-label')).toBe('session.context')
    expect(container.textContent).toContain('82%')
    await render(createElement(ContextMeter, { percent: 82.4, tokens: 105_000, contextWindow: 128_000, onCompact: vi.fn() }))
    const trigger = container.querySelector('button[aria-haspopup="menu"]')
    expect(trigger?.getAttribute('aria-label')).toBe('session.context')
    await render(createElement(ContextMeter, { percent: null, onCompact: vi.fn() }))
    expect(container.innerHTML).toBe('')
  })

  it('names the member compaction limit in its menu only when one applies', async () => {
    const open = async () => {
      const trigger = container.querySelector<HTMLButtonElement>('button[aria-haspopup="menu"]')!
      await act(async () => trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })))
    }
    await render(createElement(ContextMeter, { percent: 25, tokens: 32_000, contextWindow: 1_000_000, limit: 128_000, onCompact: vi.fn() }))
    await open()
    expect(document.body.querySelector('[data-work-context-limit]')?.textContent).toBe('session.contextLimit')
    // Unmount the open menu before the next case.
    await render(createElement('div'))
    await render(createElement(ContextMeter, { percent: 3.2, tokens: 32_000, contextWindow: 1_000_000, limit: null, onCompact: vi.fn() }))
    await open()
    expect(document.body.querySelector('[data-work-context-limit]')).toBeNull()
  })
})

describe('work composer drafts and mentions', () => {
  const wait = (ms: number) => act(async () => { await new Promise((resolve) => setTimeout(resolve, ms)) })
  /** Polls until the debounced search has rendered, so a busy machine cannot fail the test. */
  const until = async (ready: () => boolean, timeout = 3000) => {
    const started = Date.now()
    while (!ready() && Date.now() - started < timeout) await wait(20)
    expect(ready()).toBe(true)
  }

  it('keeps an unsent draft per task and clears it once sent', async () => {
    const stored = new Map<string, string>()
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => stored.get(key) ?? null,
      setItem: (key: string, value: string) => { stored.set(key, value) },
      removeItem: (key: string) => { stored.delete(key) },
    })
    const onSubmit = vi.fn(async () => true)
    await render(createElement(WorkComposer, { placeholder: 'p', onSubmit, draftKey: 'task-a' }))
    await type('half a thought')
    await render(createElement(WorkComposer, { placeholder: 'p', onSubmit, draftKey: 'task-b' }))
    expect(textarea().value).toBe('')
    await type('other task')
    await render(createElement(WorkComposer, { placeholder: 'p', onSubmit, draftKey: 'task-a' }))
    expect(textarea().value).toBe('half a thought')
    await render(createElement(WorkComposer, { placeholder: 'p', onSubmit, draftKey: 'task-b' }))
    expect(textarea().value).toBe('other task')
    await act(async () => textarea().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })))
    expect(onSubmit).toHaveBeenCalledWith('other task', [], [])
    await wait(350)
    expect(JSON.parse(localStorage.getItem('aivory.work.drafts') ?? '{}')).toEqual({ 'task-a': expect.objectContaining({ text: 'half a thought' }) })
    vi.unstubAllGlobals()
  })

  it('suggests workspace files after @ and inserts the chosen path', async () => {
    const searchFiles = vi.fn(async () => ['src/app.ts', 'docs/read me.md'])
    const onSubmit = vi.fn(async () => true)
    await render(createElement(WorkComposer, { placeholder: 'p', onSubmit, searchFiles }))
    await type('check @')
    expect(container.querySelector('[data-work-mentions]')?.textContent).toBe('mentions.hint')
    await type('check @rea')
    await until(() => container.querySelectorAll('[role="option"]').length === 2)
    expect(searchFiles).toHaveBeenLastCalledWith('rea')
    await act(async () => textarea().dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })))
    await act(async () => textarea().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })))
    expect(textarea().value).toBe('check @"docs/read me.md" ')
    expect(container.querySelector('[data-work-mentions]')).toBeNull()
    expect(onSubmit).not.toHaveBeenCalled()

    // Escape closes the list without sending; email-like text never opens it.
    await type('mail a@b')
    expect(container.querySelector('[data-work-mentions]')).toBeNull()
    await type('see @x')
    await act(async () => textarea().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
    expect(container.querySelector('[data-work-mentions]')).toBeNull()
  })

  it('lists open GitHub issues after # and inserts the chosen number', async () => {
    const searchIssues = vi.fn(async (query: string) => ({
      available: true, repo: 'owner/app',
      issues: [{ number: 12, title: 'Crash when saving', labels: ['bug'] }, { number: 120, title: 'Save drafts', labels: [] }]
        .filter((issue) => !query || String(issue.number).startsWith(query)),
    }))
    const onSubmit = vi.fn(async () => true)
    await render(createElement(WorkComposer, { placeholder: 'p', onSubmit, searchIssues }))
    await type('fix #')
    await until(() => container.querySelectorAll('[data-work-issue-option]').length === 2)
    expect(searchIssues).toHaveBeenLastCalledWith('')
    expect(container.querySelector('[data-work-issues]')?.textContent).toContain('issues.openIn')
    expect([...container.querySelectorAll('[data-work-issue-option]')].map((node) => node.getAttribute('data-work-issue-option'))).toEqual(['12', '120'])
    await type('fix #12')
    await until(() => searchIssues.mock.lastCall?.[0] === '12')
    await until(() => container.querySelectorAll('[data-work-issue-option]').length === 2)
    await act(async () => textarea().dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })))
    await act(async () => textarea().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })))
    expect(textarea().value).toBe('fix #120 ')
    expect(container.querySelector('[data-work-issues]')).toBeNull()
    expect(onSubmit).not.toHaveBeenCalled()

    // Without the GitHub CLI the list says how to get it; "#" inside a word never opens it.
    searchIssues.mockResolvedValueOnce({ available: false, reason: 'gh_missing', issues: [] } as never)
    await type('see #')
    await until(() => container.querySelector('[data-work-issues-unavailable="gh_missing"]') !== null)
    expect(container.querySelector('[data-work-issues-unavailable="gh_missing"]')?.textContent).toBe('issues.unavailable.gh_missing')
    await act(async () => textarea().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
    expect(container.querySelector('[data-work-issues]')).toBeNull()
    await type('C#')
    expect(container.querySelector('[data-work-issues]')).toBeNull()
  })

  it('offers extension commands and workflows after "/" at the start, and completes or sends them', async () => {
    const commands = [
      { name: 'implement', description: 'Scout, plan, build', kind: 'prompt' as const },
      { name: 'wave', description: 'Wave at someone', kind: 'extension' as const },
      { name: 'scout-and-plan', description: 'Plan only', kind: 'prompt' as const },
    ]
    const onSubmit = vi.fn(async () => true)
    await render(createElement(WorkComposer, { placeholder: 'p', onSubmit, commands }))
    await type('/')
    expect([...container.querySelectorAll('[data-work-command-option]')].map((node) => node.getAttribute('data-work-command-option'))).toEqual(['implement', 'wave', 'scout-and-plan'])
    await type('/pl')
    // Names containing the text are listed; those starting with it would come first.
    expect([...container.querySelectorAll('[data-work-command-option]')].map((node) => node.getAttribute('data-work-command-option'))).toEqual(['implement', 'scout-and-plan'])
    await act(async () => textarea().dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })))
    await act(async () => textarea().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })))
    expect(textarea().value).toBe('/scout-and-plan ')
    expect(container.querySelector('[data-work-commands]')).toBeNull()
    expect(onSubmit).not.toHaveBeenCalled()

    // A command typed out in full sends on Enter; Escape closes the list; "/" mid-text never opens it.
    await type('/wave')
    await act(async () => textarea().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })))
    expect(onSubmit).toHaveBeenCalledWith('/wave', [], [])
    await type('/w')
    await act(async () => textarea().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
    expect(container.querySelector('[data-work-commands]')).toBeNull()
    await type('a /w')
    expect(container.querySelector('[data-work-commands]')).toBeNull()
  })

  it.skipIf(!__AIVORY_DESKTOP_AGENT__)('keeps images, files and connectors behind the "+" and sends attached files with the message', async () => {
    voice.agentCall.mockResolvedValue([{ path: '/Users/me/Reports/q3 plan.pdf', name: 'q3 plan.pdf', size: 2048 }])
    const onSubmit = vi.fn(async () => true)
    await render(createElement(WorkComposer, { placeholder: 'p', onSubmit, files: true }))
    expect(container.querySelector('[aria-label="attachments.add"]')).toBeNull()
    const plus = container.querySelector<HTMLButtonElement>('[data-work-add-menu]')!
    await act(async () => { plus.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 })); plus.click() })
    const menu = document.querySelector('[data-work-add-panel]')!
    expect([...menu.querySelectorAll('[data-work-add]')].map((item) => item.getAttribute('data-work-add'))).toEqual(['image', 'file'])
    await act(async () => document.querySelector<HTMLButtonElement>('[data-work-add="file"]')!.click())
    expect(voice.agentCall).toHaveBeenCalledWith('files.pickAttachments')
    expect(container.textContent).toContain('q3 plan.pdf')
    await type('summarize it')
    await act(async () => action('send')!.click())
    expect(onSubmit).toHaveBeenCalledWith(
      'summarize it\n\n<attached_files>\n- /Users/me/Reports/q3 plan.pdf\n</attached_files>', [], ['/Users/me/Reports/q3 plan.pdf'],
    )
  })

  it('hides the "+" for targets that take only text', async () => {
    await render(createElement(WorkComposer, { placeholder: 'p', onSubmit: vi.fn(async () => true), attachments: false }))
    expect(container.querySelector('[data-work-add-menu]')).toBeNull()
  })
})
