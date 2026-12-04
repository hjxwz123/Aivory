// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  api: vi.fn(),
  user: { id: 'u1' } as { id: string } | null,
  listeners: [] as ((state: { user: { id: string } | null }) => void)[],
}))
vi.mock('@/api/client', () => ({ api: mocks.api }))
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
      return { ok: true, result: { ok: true } }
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
  mocks.user = { id: 'u1' }
  vi.useRealTimers()
})

describe('work account models', () => {
  it('syncs the catalog and a relay key into the agent, reusing the key and pricing free models at zero', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const calls = installAgent()
    let keys = 0
    mocks.api.mockImplementation(async (path: string) => {
      if (path === '/work/models') {
        return { models: [catalogModel(), catalogModel({ id: 'free-mini', label: 'Mini', api: 'anthropic-messages', free: true, reasoning: false, thinking_levels: [] })], time_zone: 'Asia/Shanghai', credits_enabled: true }
      }
      if (path === '/work/key') return { key: `key-${++keys}`, expires_at: Math.floor(Date.now() / 1000) + 7 * 86400 }
      throw new Error(`unexpected ${path}`)
    })
    const changed = vi.fn()
    onWorkAccountModelsChanged(changed)

    // Nothing happens before work mode opens.
    await syncWorkAccount()
    expect(calls).toHaveLength(0)

    await activateWorkAccount()
    expect(calls).toHaveLength(1)
    const [{ method, params }] = calls
    expect(method).toBe('account.sync')
    expect(params.key).toBe('key-1')
    expect(params.models).toEqual([
      { id: 'glm-4.6', name: 'GLM 4.6', api: 'openai-completions', reasoning: true, thinkingLevels: ['off', 'high'], vision: false, contextWindow: 200000, maxTokens: 32000, cost: { input: 30, output: 110, cacheRead: 5, cacheWrite: 0 } },
      { id: 'free-mini', name: 'Mini', api: 'anthropic-messages', reasoning: false, thinkingLevels: [], vision: false, contextWindow: 200000, maxTokens: 32000, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } },
    ])
    expect(changed).toHaveBeenCalledTimes(1)
    expect(workAccountSnapshot().byId.get('glm-4.6')?.current_period).toBe('00:30-08:30')

    // A resync (for example at the next price change) keeps the still-valid key.
    await syncWorkAccount()
    expect(calls).toHaveLength(2)
    expect(calls[1].params.key).toBe('key-1')
    expect(keys).toBe(1)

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
    const message = (model: string, totalTokens: number, cost: number): WorkMessage => ({
      id: `${model}-${totalTokens}`, role: 'assistant', timestamp: '', blocks: [], model,
      usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens, cost },
    })
    expect(turnUsage([message('aivory/glm-4.6', 1000, 0.25), message('openai/gpt-5', 500, 0.9)], message('aivory/glm-4.6', 200, 0.05)))
      .toEqual({ tokens: 1700, credits: 0.3, account: true })
    expect(turnUsage([message('openai/gpt-5', 500, 0.9)], null)).toEqual({ tokens: 500, credits: 0, account: false })
  })
})
