// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  api: vi.fn(),
  user: { id: 'u1' } as { id: string } | null,
}))
vi.mock('@/api/client', () => ({ api: mocks.api }))
vi.mock('@/i18n', () => ({
  default: { resolvedLanguage: 'zh' },
  normalizeLanguage: (language: string) => language,
}))
vi.mock('@/store/auth', () => ({
  useAuth: { getState: () => ({ user: mocks.user }), subscribe: () => () => {} },
}))

describe('work tools', () => {
  it('syncs the shared catalog without switched-off items, stages skill files, and relays calls through the server', async () => {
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
        return method === 'tools.sync' ? { ok: true, result: { needFiles: params.skills && (params.skills as unknown[]).length ? ['sk1'] : [] } } : { ok: true, result: { ok: true } }
      }),
      subscribe: vi.fn((fn: (message: unknown) => void) => { listener = fn; return () => {} }),
    }
    vi.stubGlobal('aivoryDesktop', { agent })
    Object.assign(window, { aivoryDesktop: { agent } })
    mocks.api.mockImplementation(async (path: string, options?: { body?: unknown }) => {
      if (path === '/work/tools') {
        return {
          servers: [
            { id: 'umcp_1', kind: 'usermcp', name: '腾讯文档', icon: 'FileText', description: 'Docs', connector_id: 'builtin-tencent-docs', tools: [{ name: 'mcp_fetch-doc_a', title: 'fetch-doc', description: 'Fetch', input_schema: { type: 'object' } }],
              connection: { url: 'https://docs.example/mcp', fields: [{ kind: 'header', name: 'Authorization' }] } },
            { id: 'mcp_2', kind: 'mcp', name: 'Search', icon: '', description: '', tools: [{ name: 'mcp_search_b', title: 'search', description: '', input_schema: { type: 'object' } }] },
          ],
          skills: [{ id: 'sk1', source: 'admin', name: 'Report', description: 'Weekly', icon: '', instructions: 'Do it', files: 1, version: 3 }],
          features: { image_generation: true, image_inputs: true },
        }
      }
      if (path === '/work/skills/sk1/files') return { files: [{ path: 'a.md', data: 'IyBB' }] }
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
    const synced = calls.find(({ method }) => method === 'tools.sync')!.params as {
      servers: { id: string; connectorId: string; tools: { inputSchema: unknown }[]; connection?: unknown }[]; features: Record<string, unknown>
    }
    expect(synced.features).toMatchObject({ imageGeneration: true, imageInputs: true })
    expect(synced.servers.map(({ id }) => id)).toEqual(['umcp_1', 'mcp_2'])
    expect(synced.servers[0].connectorId).toBe('builtin-tencent-docs')
    expect(synced.servers[0].tools[0].inputSchema).toEqual({ type: 'object' })
    // The desktop runs the service itself: address and credential names only.
    expect(synced.servers[0].connection).toEqual({ url: 'https://docs.example/mcp', fields: [{ kind: 'header', name: 'Authorization' }] })
    expect(calls.find(({ method }) => method === 'tools.putSkillFiles')?.params).toEqual({ id: 'sk1', files: [{ path: 'a.md', data: 'IyBB' }] })
    expect(tools.workToolsSnapshot().catalog.servers).toHaveLength(2)

    calls.length = 0
    tools.setWorkToolEnabled(tools.serverKey('mcp_2'), false)
    tools.setWorkToolEnabled(tools.skillKey('sk1'), false)
    await tools.syncWorkTools()
    await new Promise((resolve) => setTimeout(resolve, 0))
    const last = calls.filter(({ method }) => method === 'tools.sync').at(-1)!.params as { servers: { id: string }[]; skills: unknown[] }
    expect(last.servers.map(({ id }) => id)).toEqual(['umcp_1'])
    expect(last.skills).toEqual([])
    expect(JSON.parse(store['aivory.work.toolsOff'])).toEqual(['server:mcp_2', 'skill:sk1'])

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
})
