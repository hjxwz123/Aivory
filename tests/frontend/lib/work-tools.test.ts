// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  api: vi.fn(),
  user: { id: 'u1' } as { id: string } | null,
}))
vi.mock('@/store/workspaces', () => ({ useWorkspaces: { getState: () => ({}) } }))
vi.mock('@/api/client', () => ({ api: mocks.api }))
vi.mock('@/i18n', () => ({
  default: { resolvedLanguage: 'zh' },
  normalizeLanguage: (language: string) => language,
}))
vi.mock('@/store/auth', () => ({
  useAuth: { getState: () => ({ user: mocks.user }), subscribe: () => () => {} },
}))

describe('work tools', () => {
  it('takes only server features, never account connectors or skills, and keeps the server tool relay', async () => {
    const store: Record<string, string> = {}
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => store[key] ?? null,
      setItem: (key: string, value: string) => { store[key] = value },
    })
    let listener: ((message: unknown) => void) | null = null
    const calls: { method: string; params: Record<string, unknown> }[] = []
    const agent = {
      call: vi.fn(async (method: string, params: Record<string, unknown>) => {
        calls.push({ method, params })
        return { ok: true, result: {} }
      }),
      subscribe: vi.fn((fn: (message: unknown) => void) => { listener = fn; return () => {} }),
    }
    vi.stubGlobal('aivoryDesktop', { agent })
    Object.assign(window, { aivoryDesktop: { agent } })
    mocks.api.mockImplementation(async (path: string, options?: { body?: unknown }) => {
      if (path === '/work/tools') {
        // An older server still sending its connectors and skills: work mode ignores them.
        return {
          servers: [{ id: 'umcp_1', kind: 'usermcp', name: '腾讯文档', tools: [] }],
          skills: [{ id: 'sk1', source: 'admin', name: 'Report', instructions: 'Do it', files: 1 }],
          features: { image_generation: true, image_inputs: true },
        }
      }
      if (path === '/work/title') return { title: '季度计划' }
      if (path === '/work/images') {
        const body = options?.body as { action?: string; images?: unknown[] }
        return { ok: true, credits: 0.2, action: body.action, inputs: body.images?.length ?? 0, images: [{ id: 'f1', name: 'image-1.png', mime_type: 'image/png', size_bytes: 3, data: 'b3V0' }] }
      }
      throw new Error(`unexpected ${path}`)
    })
    const tools = await import('@/lib/work-tools')
    tools.startWorkTools()
    // Nothing reaches the agent until work mode opens.
    await tools.syncWorkTools()
    expect(calls).toEqual([])

    await tools.activateWorkTools()
    expect(calls).toEqual([{ method: 'tools.sync', params: { features: expect.objectContaining({ imageGeneration: true, imageInputs: true }) } }])
    expect(tools.workToolsSnapshot().catalog).toEqual({ features: { image_generation: true, image_inputs: true } })
    expect(Object.keys(tools).filter((name) => /^importWork/.test(name))).toEqual([])
    expect(mocks.api.mock.calls.map(([path]) => path)).toEqual(['/work/tools'])
    tools.setWorkToolEnabled(tools.builtinKey('image_generation'), false)
    await tools.syncWorkTools()
    expect(calls.filter(({ method }) => method === 'tools.sync').at(-1)?.params)
      .toEqual({ features: expect.objectContaining({ imageGeneration: false }) })
    expect(JSON.parse(store['aivory.work.toolsOff'])).toEqual(['builtin:image_generation'])

    calls.length = 0
    listener!({ event: 'tool.call', data: { requestId: 'r1', name: 'mcp_fetch-doc_a', arguments: { id: 'doc-7' } } })
    listener!({ event: 'tool.call', data: { requestId: 'r2', name: 'mcp_search_b', arguments: {} } })
    await vi.waitFor(() => expect(calls.filter(({ method }) => method === 'tools.respond')).toHaveLength(2))
    // MCP calls are no longer relayed through the server.
    expect(mocks.api).not.toHaveBeenCalledWith('/work/tools/call', expect.anything())
    expect(calls.find(({ params }) => params.requestId === 'r1')?.params).toEqual({ requestId: 'r1', ok: false, error: 'Unknown request' })

    listener!({ event: 'tool.call', data: { requestId: 'title', name: 'aivory:generate_title', arguments: { text: 'Summarize the plan', model: 'ignored' } } })
    await vi.waitFor(() => expect(calls.find(({ params }) => params.requestId === 'title')?.params)
      .toEqual({ requestId: 'title', ok: true, result: { title: '季度计划' } }))
    expect(mocks.api).toHaveBeenCalledWith('/work/title', expect.objectContaining({
      method: 'POST', body: { text: 'Summarize the plan', locale: 'zh' },
    }))

    // Input images go to the server in its snake_case shape; its echo comes back for the desktop's check.
    listener!({ event: 'tool.call', data: { requestId: 'img', name: 'aivory:generate_image', arguments: {
      prompt: 'make it blue', action: 'edit', images: [{ data: 'iVBORw0KGgo=', mimeType: 'image/png' }],
    } } })
    await vi.waitFor(() => expect(calls.find(({ params }) => params.requestId === 'img')?.params).toEqual({
      requestId: 'img', ok: true,
      result: { images: [{ name: 'image-1.png', mimeType: 'image/png', data: 'b3V0' }], credits: 0.2, action: 'edit', inputs: 1 },
    }))
    expect(mocks.api).toHaveBeenCalledWith('/work/images', {
      method: 'POST', body: { prompt: 'make it blue', n: undefined, size: undefined, action: 'edit', images: [{ data: 'iVBORw0KGgo=', mime_type: 'image/png' }] },
    })
  })

  it('keeps the compaction limit on this computer, offers only listed sizes and sends it with the local features', async () => {
    vi.resetModules()
    mocks.user = null
    const store: Record<string, string> = { 'aivory.work.compactionLimit': '1000' }
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => store[key] ?? null,
      setItem: (key: string, value: string) => { store[key] = value },
      removeItem: (key: string) => { delete store[key] },
    })
    const calls: { method: string; params: Record<string, unknown> }[] = []
    const agent = {
      call: vi.fn(async (method: string, params: Record<string, unknown>) => { calls.push({ method, params }); return { ok: true } }),
      subscribe: vi.fn(() => () => {}),
    }
    Object.assign(window, { aivoryDesktop: { agent } })
    const tools = await import('@/lib/work-tools')
    // A stored value outside the list follows the model.
    expect(tools.workToolsSnapshot().compactionLimit).toBeNull()

    await tools.activateWorkTools()
    expect(calls.at(-1)?.params).toEqual({ features: expect.objectContaining({ compactionLimit: null }) })

    tools.setWorkCompactionLimit(128_000)
    expect(tools.workToolsSnapshot().compactionLimit).toBe(128_000)
    expect(store['aivory.work.compactionLimit']).toBe('128000')
    await tools.syncWorkTools()
    expect(calls.at(-1)?.params).toEqual({ features: expect.objectContaining({ compactionLimit: 128_000 }) })

    tools.setWorkCompactionLimit(100_000)
    expect(tools.workToolsSnapshot().compactionLimit).toBeNull()
    expect(store).not.toHaveProperty('aivory.work.compactionLimit')
    await tools.syncWorkTools()
    expect(calls.at(-1)?.params).toEqual({ features: expect.objectContaining({ compactionLimit: null }) })
    mocks.user = { id: 'u1' }
  })
})
