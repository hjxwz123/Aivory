// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  api: vi.fn(),
  online: true,
  user: { id: 'u1' } as { id: string } | null,
  listeners: [] as ((state: { user: { id: string } | null }) => void)[],
}))
vi.mock('@/api/client', () => ({
  api: mocks.api,
  isNetworkOnline: () => mocks.online,
  authenticatedRequestHeaders: async (_path: string, _method: string, body: string) => ({ 'x-req-token': body }),
  captureAccountRequestGuard: () => {
    const current = mocks.user
    return () => current === mocks.user
  },
}))
vi.mock('@/store/auth', () => ({
  useAuth: {
    getState: () => ({ user: mocks.user }),
    subscribe: (listener: (state: { user: { id: string } | null }) => void) => { mocks.listeners.push(listener); return () => {} },
  },
}))

import {
  activateWorkAccount, formatContextWindow, formatWorkCredits, onWorkAccountModelsChanged,
  resetWorkAccountForTests, syncWorkAccount, workAccountSnapshot,
} from '@/lib/work-account'
import { turnUsage } from '@/components/work/work-model'
import type { WorkMessage } from '@/lib/desktop-agent'

const catalogModel = (overrides: Record<string, unknown> = {}) => ({
  id: 'glm-4.6', label: 'GLM 4.6', description: '', icon: '', api: 'openai-completions', reasoning: true, thinking_levels: ['off', 'high'],
  vision: false, context_window: 200000, max_output_tokens: 32000,
  price: { input: 30, output: 110, cache_read: 5, cache_write: 0 }, base_price: { input: 60, output: 220, cache_read: 11, cache_write: 0 },
  periods: [{ label: '夜间', start: '00:30', end: '08:30', price: { input: 30, output: 110, cache_read: 5, cache_write: 0 } }],
  current_period: '00:30-08:30', next_change_at: Math.floor(Date.now() / 1000) + 3600, free: false,
  ...overrides,
})

function installAgent() {
  const calls: { method: string; params: Record<string, unknown> }[] = []
  const agent = {
    call: vi.fn(async (method: string, params: Record<string, unknown>) => {
      calls.push({ method, params })
      if (method === 'account.binding') return { ok: true, result: { publicKey: 'native-public-key' } }
      return { ok: true, result: { ok: true, expiresAt: Math.floor(Date.now() / 1000) + 900 } }
    }),
    subscribe: vi.fn(() => () => {}),
  }
  Object.assign(window, { aivoryDesktop: { agent } })
  return calls
}

afterEach(() => {
  resetWorkAccountForTests()
  mocks.api.mockReset()
  mocks.listeners.length = 0
  mocks.online = true
  mocks.user = { id: 'u1' }
  vi.useRealTimers()
})

describe('work account models', () => {
  it('authorizes a native credential without handling it in the renderer and prices free models at zero', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const calls = installAgent()
    mocks.api.mockImplementation(async (path: string) => {
      if (path === '/work/models') {
        return { models: [catalogModel(), catalogModel({ id: 'free-mini', label: 'Mini', api: 'anthropic-messages', free: true, reasoning: false, thinking_levels: [] })], time_zone: 'Asia/Shanghai', credits_enabled: true }
      }
      throw new Error(`unexpected ${path}`)
    })
    const changed = vi.fn()
    onWorkAccountModelsChanged(changed)

    // Nothing happens before work mode opens.
    await syncWorkAccount()
    expect(calls).toHaveLength(0)

    await activateWorkAccount()
    expect(calls.map((call) => call.method)).toEqual(['account.binding', 'account.sync'])
    const { method, params } = calls[1]
    expect(method).toBe('account.sync')
    expect(params.headers).toEqual({ 'x-req-token': '{"public_key":"native-public-key"}' })
    expect(params.models).toEqual([
      { id: 'glm-4.6', name: 'GLM 4.6', api: 'openai-completions', reasoning: true, thinkingLevels: ['off', 'high'], vision: false, contextWindow: 200000, maxTokens: 32000, cost: { input: 30, output: 110, cacheRead: 5, cacheWrite: 0 } },
      { id: 'free-mini', name: 'Mini', api: 'anthropic-messages', reasoning: false, thinkingLevels: [], vision: false, contextWindow: 200000, maxTokens: 32000, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } },
    ])
    expect(changed).toHaveBeenCalledTimes(1)
    expect(workAccountSnapshot().byId.get('glm-4.6')?.current_period).toBe('00:30-08:30')

    // Renew a minute before expiration without calling the issuer from the renderer.
    await vi.advanceTimersByTimeAsync(14 * 60 * 1000)
    expect(calls.map((call) => call.method)).toEqual(['account.binding', 'account.sync', 'account.binding', 'account.sync'])
    expect(mocks.api.mock.calls.map(([route]) => route)).toEqual(['/work/models', '/work/models'])

    // Signing out clears the account's models from the agent.
    mocks.user = null
    for (const listener of mocks.listeners) listener({ user: null })
    await vi.waitFor(() => expect(calls.at(-1)?.method).toBe('account.clear'))
    expect(workAccountSnapshot().loaded).toBe(false)
  })

  it('clears the agent when the server offers no account models', async () => {
    const calls = installAgent()
    mocks.api.mockImplementation(async (path: string) => {
      if (path === '/work/models') return { models: [], time_zone: 'UTC', credits_enabled: true }
      throw new Error(`unexpected ${path}`)
    })
    await activateWorkAccount()
    expect(calls.map((call) => call.method)).toEqual(['account.clear'])
    expect(mocks.api).toHaveBeenCalledTimes(1)
  })

  it('renews the credential when an in-flight model request is rejected', async () => {
    const calls = installAgent()
    mocks.api.mockResolvedValue({ models: [catalogModel()], time_zone: 'UTC', credits_enabled: true })
    await activateWorkAccount()
    const [listener] = vi.mocked(window.aivoryDesktop!.agent!.subscribe).mock.calls[0]
    listener({ event: 'account.renew', data: { id: 'renew-1' } })
    await vi.waitFor(() => expect(calls.slice(2)).toEqual([
      { method: 'account.binding', params: {} },
      { method: 'account.sync', params: expect.any(Object) },
      { method: 'account.renewFinished', params: { id: 'renew-1' } },
    ]))

    mocks.api.mockRejectedValueOnce(new Error('sign-in unavailable'))
    listener({ event: 'account.renew', data: { id: 'renew-2' } })
    await vi.waitFor(() => expect(calls.slice(5)).toEqual([
      { method: 'account.renewFinished', params: { id: 'renew-2' } },
    ]))
  })

  it('refreshes after wake or reconnection, waiting for the connection when offline', async () => {
    const calls = installAgent()
    mocks.api.mockResolvedValue({ models: [catalogModel()], time_zone: 'UTC', credits_enabled: true })
    await activateWorkAccount()

    mocks.online = false
    window.dispatchEvent(new Event('aivory:desktop-resumed'))
    expect(calls).toHaveLength(2)

    mocks.online = true
    window.dispatchEvent(new Event('online'))
    await vi.waitFor(() => expect(calls.slice(2).map(({ method }) => method)).toEqual(['account.refresh', 'account.binding', 'account.sync']))

    vi.mocked(window.aivoryDesktop!.agent!.call).mockImplementationOnce(async (method, params) => {
      expect(method).toBe('account.refresh')
      expect(params).toEqual({})
      return { ok: true, result: { requested: true } }
    })
    window.dispatchEvent(new Event('aivory:desktop-resumed'))
    await Promise.resolve()
    expect(mocks.api).toHaveBeenCalledTimes(2)
    const [listener] = vi.mocked(window.aivoryDesktop!.agent!.subscribe).mock.calls[0]
    listener({ event: 'account.renew', data: { id: 'wake' } })
    await vi.waitFor(() => expect(calls.at(-1)).toEqual({ method: 'account.renewFinished', params: { id: 'wake' } }))
    expect(mocks.api).toHaveBeenCalledTimes(3)
  })

  it('reports a failed first load instead of loading forever, and clears it once a retry succeeds', async () => {
    installAgent()
    mocks.api.mockRejectedValueOnce(new Error('offline'))
    await activateWorkAccount()
    expect(workAccountSnapshot()).toMatchObject({ loaded: false, failed: true })
    // An unexpected reply (an older server) also counts as a failure.
    mocks.api.mockResolvedValueOnce({ total: 0, items: [] })
    await syncWorkAccount()
    expect(workAccountSnapshot()).toMatchObject({ loaded: false, failed: true })
    mocks.api.mockResolvedValueOnce({ models: [], time_zone: 'UTC', credits_enabled: true })
    await syncWorkAccount()
    expect(workAccountSnapshot().loaded).toBe(true)
    expect(workAccountSnapshot().failed).toBeUndefined()
  })

  it('syncs the Gemini format and native model name while preserving the public alias', async () => {
    const calls = installAgent()
    const model = catalogModel({ id: 'studio-pro', label: 'Gemini Pro', api: 'google-generative-ai',
      gemini_model: 'gemini-3.1-pro-preview', thinking_levels: ['low', 'medium', 'high'], vision: true })
    mocks.api.mockResolvedValue({ models: [model], time_zone: 'UTC', credits_enabled: true })
    await activateWorkAccount()
    expect(calls[1].params.models).toEqual([expect.objectContaining({
      id: model.id, api: 'google-generative-ai', geminiModel: 'gemini-3.1-pro-preview', thinkingLevels: ['low', 'medium', 'high'], vision: true,
    })])
    expect(workAccountSnapshot().byId.get('studio-pro')).toEqual(model)
  })

  it('formats context windows and credits compactly', () => {
    expect(formatContextWindow(128000)).toBe('128K')
    expect(formatContextWindow(131072)).toBe('128K')
    expect(formatContextWindow(200000)).toBe('200K')
    expect(formatContextWindow(1048576)).toBe('1M')
    expect(formatContextWindow(1_000_000)).toBe('1M')
    expect(formatContextWindow(400000)).toBe('400K')
    expect(formatContextWindow(0)).toBe('')
    expect(formatWorkCredits(0)).toBe('0')
    expect(formatWorkCredits(0.012345)).toBe('0.0123')
    expect(formatWorkCredits(3.456)).toBe('3.46')
    expect(formatWorkCredits(1234.5)).toBe('1,235')
  })

  it('totals a turn\'s tokens and the credits of account-model calls, the streaming call included', () => {
    // Fresh input, cache reads and writes and output stay apart for the footer's usage tooltip.
    const message = (model: string, totalTokens: number, cost: number): WorkMessage => ({
      id: `${model}-${totalTokens}`, role: 'assistant', timestamp: '', blocks: [], model,
      usage: { input: totalTokens * 0.6, output: totalTokens * 0.3, cacheRead: totalTokens * 0.1, cacheWrite: 0, totalTokens, cost },
    })
    expect(turnUsage([message('aivory/glm-4.6', 1000, 0.25), message('openai/gpt-5', 500, 0.9)], message('aivory/glm-4.6', 200, 0.05)))
      .toEqual({ tokens: 1700, input: 1020, cacheRead: 170, cacheWrite: 0, output: 510, calls: 3, credits: 0.3, account: true })
    expect(turnUsage([message('openai/gpt-5', 500, 0.9)], null)).toEqual({ tokens: 500, input: 300, cacheRead: 50, cacheWrite: 0, output: 150, calls: 1, credits: 0, account: false })
  })
})
