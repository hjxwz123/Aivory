import { afterEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ api: vi.fn() }))
vi.mock('@/api/client', async (load) => ({ ...await load<typeof import('@/api/client')>(), api: mocks.api }))

const { authApi } = await import('@/api/endpoints')

afterEach(() => mocks.api.mockReset())

describe('account replies shown in Settings', () => {
  it('turn unexpected shapes into empty lists instead of crashing the page', async () => {
    for (const reply of [null, { total: 0, items: [] }, { sessions: 'x', current: 3 }]) {
      mocks.api.mockResolvedValueOnce(reply)
      expect(await authApi.sessions()).toEqual({ sessions: [], current: '' })
      mocks.api.mockResolvedValueOnce(reply)
      expect(await authApi.identities()).toEqual([])
      mocks.api.mockResolvedValueOnce(reply)
      expect(await authApi.passkeys()).toEqual([])
    }
    const session = { id: 's1' }
    mocks.api.mockResolvedValueOnce({ sessions: [session], current: 's1' })
    expect(await authApi.sessions()).toEqual({ sessions: [session], current: 's1' })
    mocks.api.mockResolvedValueOnce([{ provider: 'github' }])
    expect(await authApi.identities()).toEqual([{ provider: 'github' }])
  })
})
