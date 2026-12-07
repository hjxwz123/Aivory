// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import type { WorkMarketItem, WorkMarketPage, WorkMcpView, WorkSkillEntry } from '@/lib/desktop-agent'

const mocks = vi.hoisted(() => ({
  call: vi.fn(),
  personal: true,
}))
vi.mock('react-i18next', async (load) => ({
  ...await load<typeof import('react-i18next')>(),
  useTranslation: () => ({
    t: (key: string, args?: { name?: string }) => args?.name ? `${key} ${args.name}` : key,
    i18n: { resolvedLanguage: 'zh', language: 'zh' },
  }),
}))
vi.mock('@/i18n/work-resources', () => ({}))
vi.mock('@/components/ui/theme-toggle', () => ({ ThemeToggle: () => null }))
vi.mock('@/store/workspaces', () => ({
  useWorkspaces: (select: (state: { activeId: string | null; lockedWorkspaceId: null }) => unknown) =>
    select({ activeId: mocks.personal ? null : 'workspace', lockedWorkspaceId: null }),
}))
vi.mock('@/lib/desktop-agent', async (load) => ({
  ...await load<typeof import('@/lib/desktop-agent')>(),
  agentCall: mocks.call,
  workModeAvailable: () => true,
  subscribeAgent: () => () => {},
}))

const { default: WorkToolsRoute } = await import('@/pages/work/WorkToolsRoute')
const { WorkImportDialog } = await import('@/components/work/work-library-dialog')
const { clearWorkMarketCache } = await import('@/components/work/use-work-market')

const item = (id: string, name: string, extra: Partial<WorkMarketItem> = {}): WorkMarketItem => ({
  id, name, description: `${name} description`, logo: '', author: id.split('/')[0].replace('@', ''), category: '',
  downloads: 1200, views: 34000, url: `https://www.modelscope.cn/skills/${id}`, ...extra,
})
const skillItems = [item('@anthropics/skill-creator', 'skill-creator'), item('iic/fun-denoise', 'fun-denoise')]
const connectorItems = [item('@amap/amap-maps', '高德地图', { verified: true, downloads: 0 }), item('@x/hosted', 'Hosted only', { downloads: 0 })]
const registryItems = [
  item('com.notion/mcp', 'Notion', { source: 'registry', verified: true, downloads: 0, views: 0, author: 'notion.com', url: 'https://mcp.notion.com/' }),
  item('com.logokit/brand-data', 'LogoKit', { source: 'registry', needsValues: true, downloads: 0, views: 0, author: 'logokit.com', url: 'https://logokit.com/' }),
]
const local: WorkSkillEntry = { name: 'weekly-report', title: 'weekly-report', description: 'Write the report', enabled: true }
const installedFromCatalog: WorkSkillEntry = {
  name: 'fun-denoise', title: 'fun-denoise', description: '降噪', enabled: true,
  catalog: { source: 'modelscope', id: 'iic/fun-denoise', title: 'fun-denoise', logo: '' },
}
const emptyConnectors: WorkMcpView = { local: [], errors: [], file: '/agent/mcp.json' }

let host: HTMLDivElement
let root: Root
let skillsInstalled: WorkSkillEntry[]

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: query.includes('prefers-reduced-motion'), addEventListener() {}, removeEventListener() {} }))
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  mocks.personal = true
  clearWorkMarketCache()
  skillsInstalled = [local, installedFromCatalog]
  mocks.call.mockReset().mockImplementation(async (method: string, params: Record<string, unknown> = {}) => {
    if (method === 'mcp.list') return emptyConnectors
    if (method === 'skills.list') return { installed: skillsInstalled, external: [] }
    if (method === 'skills.setEnabled') return skillsInstalled.map((skill) => skill.name === params.name ? { ...skill, enabled: params.enabled } : skill)
    if (method === 'skills.remove') return skillsInstalled.filter((skill) => skill.name !== params.name)
    if (method === 'market.list') {
      const items = params.kind === 'skill' ? skillItems : connectorItems
      const found = params.search ? items.filter((entry) => entry.name.includes(String(params.search))) : items
      return { kind: params.kind, items: found, total: params.kind === 'skill' ? 89311 : 13083, page: params.page, more: !params.search && params.page === 1, capped: params.kind === 'mcp' }
    }
    if (method === 'registry.list') {
      const found = params.search ? registryItems.filter((entry) => entry.name.toLowerCase().includes(String(params.search).toLowerCase())) : registryItems
      return { kind: 'mcp', source: 'registry', items: params.cursor ? [] : found, total: 0, page: 0, more: !params.search && !params.cursor, capped: false, cursor: params.search || params.cursor ? '' : 'c1' }
    }
    if (method === 'market.installSkill') return [...skillsInstalled, { name: 'skill-creator', title: 'skill-creator', description: '', enabled: true,
      catalog: { source: 'modelscope', id: params.id, title: params.title, logo: '' } }]
    return []
  })
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.unstubAllGlobals()
})

const find = (label: string, scope: ParentNode = document) => [...scope.querySelectorAll('button')].find((button) =>
  button.getAttribute('aria-label') === label || button.textContent?.trim() === label)
const click = async (label: string, scope?: ParentNode) => {
  const button = find(label, scope)
  expect(button, label).toBeDefined()
  await act(async () => button!.click())
}
const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]')!
const tab = async (id: string) => {
  const trigger = document.querySelector<HTMLButtonElement>(`[role="tab"][id$="trigger-${id}"]`)
  expect(trigger, id).not.toBeNull()
  await act(async () => trigger!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 })))
}
const type = async (field: HTMLInputElement | HTMLTextAreaElement, value: string) => {
  const prototype = field instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
  await act(async () => {
    Object.getOwnPropertyDescriptor(prototype, 'value')!.set!.call(field, value)
    field.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

async function mountPage() {
  await act(async () => root.render(
    <TooltipProvider>
      <MemoryRouter initialEntries={['/work/tools']}>
        <Routes>
          <Route path="/work/tools" element={<WorkToolsRoute />} />
          <Route path="/" element={<p>Conversation home</p>} />
        </Routes>
      </MemoryRouter>
    </TooltipProvider>,
  ))
}

async function renderPage() {
  await mountPage()
  await vi.waitFor(() => expect(host.querySelector('[data-work-discover] [data-work-market-item]')).not.toBeNull())
}

/** Connectors open on every remote connector in the MCP Registry; ModelScope is one step away. */
async function openCommunity() {
  await click('library.connectorsTab')
  await vi.waitFor(() => expect(host.querySelector('[data-work-market-item="com.notion/mcp"]')).not.toBeNull())
  await click('library.showCommunity')
}

function mockBottomObserver() {
  const observers: Array<{
    root: IntersectionObserverInit['root']
    notify: (isIntersecting: boolean) => void
    disconnect: ReturnType<typeof vi.fn>
  }> = []
  vi.stubGlobal('IntersectionObserver', class {
    observe = vi.fn()
    disconnect = vi.fn()
    constructor(callback: (entries: Pick<IntersectionObserverEntry, 'isIntersecting'>[]) => void, options?: IntersectionObserverInit) {
      observers.push({ root: options?.root, notify: (isIntersecting) => callback([{ isIntersecting }]), disconnect: this.disconnect })
    }
  })
  return observers
}

it('opens on ModelScope skills as cards and installs one into Mine', async () => {
  const logo = 'data:image/png;base64,iVBORw0KGgo='
  skillsInstalled.push({ name: 'frontend-design', title: 'frontend-design', description: 'Design frontends',
    logo, descriptions: { zh: '设计与优化界面' }, enabled: true })
  await renderPage()
  expect(find('tools.skills')?.getAttribute('aria-pressed')).toBe('true')
  expect(mocks.call).toHaveBeenCalledWith('market.list', { kind: 'skill', search: '', page: 1, locale: 'zh' })
  const cards = [...host.querySelectorAll('[data-work-market-item]')]
  expect(cards.map((card) => card.getAttribute('data-work-market-item'))).toEqual(['@anthropics/skill-creator', 'iic/fun-denoise'])
  expect(cards[0].querySelector('h3')?.textContent).toBe('skill-creator')
  expect(cards[0].textContent).toContain('skill-creator description')
  // Already installed from ModelScope: marked instead of offered again.
  expect(cards[1].querySelector('[data-work-market-installed]')).not.toBeNull()
  expect(cards[0].querySelector('a[href="https://www.modelscope.cn/skills/@anthropics/skill-creator"]')).not.toBeNull()

  await click('library.installNamed skill-creator')
  expect(mocks.call).toHaveBeenCalledWith('market.installSkill', { id: '@anthropics/skill-creator', title: 'skill-creator', logo: '' })
  expect(host.querySelector('[data-work-market-item="@anthropics/skill-creator"] [data-work-market-installed]')).not.toBeNull()

  await tab('mine')
  const mine = host.querySelector('[data-work-mine="skill"]')!
  expect([...mine.querySelectorAll('[data-work-skill]')].map((card) => card.getAttribute('data-work-skill'))).toEqual(['weekly-report', 'fun-denoise', 'frontend-design', 'skill-creator'])
  const design = mine.querySelector('[data-work-skill="frontend-design"]')
  expect(design?.querySelector('img')?.getAttribute('src')).toBe(logo)
  expect(design?.querySelector('p')?.textContent).toBe('设计与优化界面')
  expect(mine.textContent).not.toMatch(/library\.(modelScope|localSkill)/)

  await click('library.connectorsTab')
  expect(find('library.connectorsTab')?.getAttribute('aria-pressed')).toBe('true')
  expect(host.textContent).toContain('library.mineEmptyConnectors')
  expect(host.querySelector('[data-work-discover]')).toBeNull()
  // Nothing about the Aivory account is asked for.
  expect(mocks.call.mock.calls.map(([method]) => method)).not.toContain('tools.sync')
})

it('searches ModelScope, loads more pages and notes the MCP window', async () => {
  vi.stubGlobal('IntersectionObserver', undefined)
  await renderPage()
  await openCommunity()
  await vi.waitFor(() => expect(host.querySelector('[data-work-market-item="@amap/amap-maps"]')).not.toBeNull())
  expect(mocks.call).toHaveBeenCalledWith('market.list', { kind: 'mcp', search: '', page: 1, locale: 'zh' })
  expect(host.querySelector('[data-work-market-item="@amap/amap-maps"]')?.textContent).toContain('library.verified')
  await click('library.loadMore')
  expect(mocks.call).toHaveBeenCalledWith('market.list', { kind: 'mcp', search: '', page: 2, locale: 'zh' })
  expect(host.textContent).toContain('library.mcpCapped')

  const search = host.querySelector<HTMLInputElement>('input[type="search"]')!
  expect(search.placeholder).toBe('library.searchMarketConnectors')
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  try {
    await type(search, '高德')
    expect(host.textContent).toContain('tools.loading')
    await act(async () => vi.advanceTimersByTimeAsync(350))
    expect(mocks.call).toHaveBeenCalledWith('market.list', { kind: 'mcp', search: '高德', page: 1, locale: 'zh' })
    expect(host.querySelectorAll('[data-work-market-item]')).toHaveLength(1)
    expect(host.textContent).toContain('library.results')
    await type(search, '')
    expect(host.querySelectorAll('[data-work-market-item]')).toHaveLength(2)
  } finally {
    vi.useRealTimers()
  }
})

it('shows ModelScope loading and appends the next page once when the bottom is reached', async () => {
  const observers = mockBottomObserver()
  let resolveFirst!: (page: WorkMarketPage) => void
  let resolveNext!: (page: WorkMarketPage) => void
  const first = new Promise<WorkMarketPage>((resolve) => { resolveFirst = resolve })
  const next = new Promise<WorkMarketPage>((resolve) => { resolveNext = resolve })
  const base = mocks.call.getMockImplementation()!
  mocks.call.mockImplementation((method: string, params?: Record<string, unknown>) =>
    method === 'market.list' ? params?.page === 1 ? first : next : base(method, params))

  await mountPage()
  expect(host.querySelector('[role="status"][aria-label="tools.loading"]')).not.toBeNull()
  expect(host.textContent).toContain('tools.loading')
  expect(observers).toHaveLength(0)

  await act(async () => resolveFirst({ kind: 'skill', items: skillItems, total: 3, page: 1, more: true, capped: false }))
  expect(observers).toHaveLength(1)
  const bottom = observers[0]
  expect(bottom.root).toBe(host.querySelector('.overflow-y-auto'))
  expect(find('library.loadMore')).toBeUndefined()
  await act(async () => bottom.notify(false))
  expect(mocks.call.mock.calls.filter(([method]) => method === 'market.list')).toHaveLength(1)

  await act(async () => {
    bottom.notify(true)
    bottom.notify(true)
  })
  expect(mocks.call.mock.calls.filter(([method]) => method === 'market.list')).toHaveLength(2)
  expect(mocks.call).toHaveBeenCalledWith('market.list', { kind: 'skill', search: '', page: 2, locale: 'zh' })
  expect(host.querySelector('[role="status"]')?.textContent).toContain('tools.loading')
  const firstCard = host.querySelector('[data-work-market-item]')
  expect(firstCard).not.toBeNull()

  const newSkill = item('example/notes', 'notes')
  await act(async () => resolveNext({ kind: 'skill', items: [skillItems[0], newSkill], total: 3, page: 2, more: false, capped: false }))
  expect(host.querySelector('[data-work-market-item]')).toBe(firstCard)
  expect([...host.querySelectorAll('[data-work-market-item]')].map((card) => card.getAttribute('data-work-market-item')))
    .toEqual([...skillItems.map(({ id }) => id), newSkill.id])
  expect(host.querySelector('[role="status"]')).toBeNull()
  expect(bottom.disconnect).toHaveBeenCalled()
  expect(observers).toHaveLength(1)
})

it('keeps the connector results and retries the failed page without auto-retrying', async () => {
  const observers = mockBottomObserver()
  const base = mocks.call.getMockImplementation()!
  let fail = true
  mocks.call.mockImplementation(async (method: string, params?: Record<string, unknown>) => {
    if (method === 'market.list' && params?.kind === 'mcp' && params?.page === 2 && fail) throw new Error('offline')
    return base(method, params)
  })

  await renderPage()
  await openCommunity()
  await vi.waitFor(() => expect(host.querySelector('[data-work-market-item="@amap/amap-maps"]')).not.toBeNull())
  const bottom = observers.at(-1)!
  await act(async () => bottom.notify(true))
  expect(host.querySelector('[role="alert"]')?.textContent).toContain('library.marketFailed')
  expect(host.querySelectorAll('[data-work-market-item]')).toHaveLength(2)
  await act(async () => bottom.notify(true))

  const pageCalls = () => mocks.call.mock.calls.filter(([method, params]) => method === 'market.list' && params.kind === 'mcp').map(([, params]) => params.page)
  expect(pageCalls()).toEqual([1, 2])
  fail = false
  await click('memory.retry')
  expect(pageCalls()).toEqual([1, 2, 2])
  expect(host.querySelector('[role="alert"]')).toBeNull()
  expect(host.textContent).toContain('library.mcpCapped')
})

it('installs a ModelScope connector with the values its config leaves open', async () => {
  const draft = {
    item: connectorItems[0], name: 'amap-maps',
    config: { command: 'npx', args: ['-y', '@amap/amap-maps-mcp-server'], env: { AMAP_MAPS_API_KEY: '' } },
    fields: [{ key: 'AMAP_MAPS_API_KEY', description: '高德 Key', required: true, secret: true, value: '' }],
  }
  const installed: WorkMcpView = { ...emptyConnectors, local: [{ name: 'amap-maps', transport: 'stdio', command: 'npx -y @amap/amap-maps-mcp-server',
    description: '高德地图 description', exposure: 'codemode', enabled: true, catalog: { source: 'modelscope', id: '@amap/amap-maps', title: '高德地图', logo: '' } }] }
  const base = mocks.call.getMockImplementation()!
  mocks.call.mockImplementation(async (method: string, params?: Record<string, unknown>) => {
    if (method === 'market.mcpDraft') return params?.id === '@x/hosted' ? { item: connectorItems[1], name: '', config: null, fields: [] } : draft
    if (method === 'market.installMcp') return installed
    return base(method, params)
  })
  await renderPage()
  await openCommunity()
  await vi.waitFor(() => expect(host.querySelector('[data-work-market-item="@amap/amap-maps"]')).not.toBeNull())

  await click('library.installNamed Hosted only')
  await vi.waitFor(() => expect(document.querySelector('[role="dialog"]')?.textContent).toContain('library.noRunnableConfig'))
  expect(find('library.install', dialog())).toBeUndefined()
  await click('library.close', dialog())

  await click('library.installNamed 高德地图')
  await vi.waitFor(() => expect(document.querySelector('[data-work-mcp-install-summary]')?.textContent).toBe('npx -y @amap/amap-maps-mcp-server'))
  expect(dialog().textContent).toContain('library.commandWarning')
  const key = dialog().querySelector<HTMLInputElement>('[data-work-mcp-install-field="AMAP_MAPS_API_KEY"] input')!
  expect(key.type).toBe('password')
  await type(key, 'amap-key')
  await click('library.install', dialog())
  expect(mocks.call).toHaveBeenCalledWith('market.installMcp', {
    id: '@amap/amap-maps', title: '高德地图', logo: '', description: '高德地图 description',
    name: 'amap-maps', config: draft.config, values: { AMAP_MAPS_API_KEY: 'amap-key' },
  })
  expect(document.querySelector('[role="dialog"]')).toBeNull()
  expect(host.querySelector('[data-work-market-item="@amap/amap-maps"] [data-work-market-installed]')).not.toBeNull()
  await tab('mine')
  expect(host.querySelector('[data-work-mcp-local="amap-maps"]')?.textContent).toContain('高德地图')
})

it('lists every registry connector, adds one with a click and opens its sign-in page, and asks for keys only when published', async () => {
  vi.stubGlobal('IntersectionObserver', undefined)
  const notion = { name: 'notion', transport: 'http' as const, url: 'https://mcp.notion.com/mcp', description: '', exposure: 'codemode' as const, enabled: true,
    catalog: { source: 'registry' as const, id: 'com.notion/mcp', title: 'Notion', logo: '', url: 'https://mcp.notion.com/' } }
  const logokit = { name: 'brand-data', transport: 'http' as const, url: 'https://mcp.logokit.com/mcp', description: '', exposure: 'codemode' as const, enabled: true,
    catalog: { source: 'registry' as const, id: 'com.logokit/brand-data', title: 'LogoKit', logo: '' } }
  const base = mocks.call.getMockImplementation()!
  mocks.call.mockImplementation(async (method: string, params?: Record<string, unknown>) => {
    if (method === 'registry.installMcp' && params?.id === 'com.notion/mcp') return { view: { ...emptyConnectors, local: [{ ...notion, auth: 'signed-out' }] }, name: 'notion' }
    if (method === 'registry.installMcp') return { view: { ...emptyConnectors, local: [{ ...notion, auth: 'signing-in' }, logokit] }, name: 'brand-data' }
    if (method === 'registry.mcpDraft') return { item: registryItems[1], name: 'brand-data', config: { url: 'https://mcp.logokit.com/mcp' },
      fields: [{ key: 'Authorization', description: 'Bearer sk_…', required: true, secret: true, value: '' }] }
    if (method === 'mcp.signIn') return { started: true }
    return base(method, params)
  })
  await renderPage()
  await click('library.connectorsTab')
  await vi.waitFor(() => expect(host.querySelector('[data-work-market-item="com.notion/mcp"]')).not.toBeNull())
  expect(mocks.call).toHaveBeenCalledWith('registry.list', { search: '', cursor: '', locale: 'zh' })
  expect(mocks.call.mock.calls.some(([method, params]) => method === 'market.list' && params.kind === 'mcp')).toBe(false)
  expect(host.textContent).toContain('library.allConnectors')
  expect(host.textContent).toContain('library.registryHint')
  const card = host.querySelector('[data-work-market-item="com.notion/mcp"]')!
  expect(card.textContent).toContain('library.officialPublisher')
  expect(card.querySelector('a[href="https://mcp.notion.com/"]')?.getAttribute('aria-label')).toBe('library.openSite Notion')
  await click('library.loadMore')
  expect(mocks.call).toHaveBeenCalledWith('registry.list', { search: '', cursor: 'c1', locale: 'zh' })

  // No account details to type: the service's own sign-in page opens.
  await click('library.addNamed Notion')
  expect(mocks.call).toHaveBeenCalledWith('registry.installMcp', { id: 'com.notion/mcp', title: 'Notion' })
  expect(mocks.call).toHaveBeenCalledWith('mcp.signIn', { name: 'notion' })
  await vi.waitFor(() => expect(host.querySelector('[data-work-market-item="com.notion/mcp"] [role="status"]')?.textContent).toBe('mcp.signingIn'))

  await click('library.addNamed LogoKit')
  await vi.waitFor(() => expect(document.querySelector('[data-work-mcp-install-summary]')?.textContent).toBe('https://mcp.logokit.com/mcp'))
  expect(dialog().textContent).toContain('library.registryScope')
  expect(dialog().textContent).not.toContain('library.editConfig')
  await type(dialog().querySelector<HTMLInputElement>('[data-work-mcp-install-field="Authorization"] input')!, 'Bearer k-1')
  await click('mcp.add', dialog())
  expect(mocks.call).toHaveBeenCalledWith('registry.installMcp', { id: 'com.logokit/brand-data', title: 'LogoKit', name: 'brand-data', values: { Authorization: 'Bearer k-1' } })
  expect(mocks.call.mock.calls.filter(([method]) => method === 'mcp.signIn')).toHaveLength(1)
  expect(document.querySelector('[role="dialog"]')).toBeNull()
  expect(host.querySelector('[data-work-market-item="com.logokit/brand-data"] [data-work-market-installed]')).not.toBeNull()

  await click('library.showCommunity')
  await vi.waitFor(() => expect(host.querySelector('[data-work-market-item="@amap/amap-maps"]')).not.toBeNull())
  expect(host.textContent).toContain('library.communityConnectors')
  await click('library.backToAll')
  await vi.waitFor(() => expect(host.querySelector('[data-work-market-item="com.notion/mcp"]')).not.toBeNull())
})

it('shows a retry when ModelScope cannot be reached', async () => {
  const base = mocks.call.getMockImplementation()!
  let fail = true
  mocks.call.mockImplementation(async (method: string, params?: Record<string, unknown>) => {
    if (method === 'market.list' && params?.kind === 'mcp' && fail) throw new Error('offline')
    return base(method, params)
  })
  await renderPage()
  await openCommunity()
  await vi.waitFor(() => expect(host.textContent).toContain('library.marketFailed'))
  fail = false
  await click('memory.retry')
  await vi.waitFor(() => expect(host.querySelector('[data-work-market-item="@amap/amap-maps"]')).not.toBeNull())
})

it('keeps the shipped connectors on screen when the registry cannot be reached, and asks again on retry', async () => {
  const base = mocks.call.getMockImplementation()!
  let partial = true
  mocks.call.mockImplementation(async (method: string, params?: Record<string, unknown>) => {
    if (method === 'registry.list' && partial) return { kind: 'mcp', source: 'registry', items: [registryItems[0]], total: 0, page: 0, more: false, capped: false, cursor: '', partial: true }
    return base(method, params)
  })
  await renderPage()
  await click('library.connectorsTab')
  await vi.waitFor(() => expect(host.textContent).toContain('library.registryPartial'))
  expect(host.querySelector(`[data-work-market-item="${registryItems[0].id}"]`)).not.toBeNull()
  partial = false
  await click('memory.retry')
  await vi.waitFor(() => expect(host.textContent).not.toContain('library.registryPartial'))
  expect(host.querySelector(`[data-work-market-item="${registryItems[1].id}"]`)).not.toBeNull()
})

it('switches and removes installed skills through desktop IPC', async () => {
  await renderPage()
  await tab('mine')
  await click('mcp.enable weekly-report')
  expect(mocks.call).toHaveBeenCalledWith('skills.setEnabled', { name: 'weekly-report', enabled: false })
  expect(host.querySelector('[data-work-skill="weekly-report"] [role="switch"]')?.getAttribute('aria-checked')).toBe('false')
  await act(async () => document.querySelector<HTMLButtonElement>('button[aria-label="library.rowActions weekly-report"]')!
    .dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 })))
  await act(async () => document.querySelector<HTMLElement>('[role="menuitem"]')!.click())
  await click('library.remove')
  expect(mocks.call).toHaveBeenCalledWith('skills.remove', { name: 'weekly-report' })
  expect(host.querySelector('[data-work-skill="weekly-report"]')).toBeNull()
})

it('offers Discover from an empty Mine and reloads the list from the header', async () => {
  skillsInstalled = []
  await renderPage()
  await tab('mine')
  expect(host.textContent).toContain('library.mineEmptySkills')
  const calls = mocks.call.mock.calls.filter(([method]) => method === 'skills.list').length
  await click('mcp.reload')
  expect(mocks.call.mock.calls.filter(([method]) => method === 'skills.list').length).toBe(calls + 1)
  await click('library.goDiscover')
  expect(host.querySelector('[data-work-discover="skill"]')).not.toBeNull()
})

it('explains automatically discovered skills and shows the project name when known', async () => {
  const base = mocks.call.getMockImplementation()!
  mocks.call.mockImplementation((method: string, params?: Record<string, unknown>) =>
    method === 'skills.list' ? Promise.resolve({
      installed: skillsInstalled,
      external: [
        { name: 'shared-report', description: 'From the shared directory', file: '/home/person/.agents/skills/shared-report/SKILL.md', cwd: null },
        { name: 'project-report', description: 'From this project', file: '/projects/website/.agents/skills/project-report/SKILL.md', cwd: '/projects/website' },
      ],
    }) : base(method, params))

  await renderPage()
  await tab('mine')
  const section = host.querySelector('[data-work-mine="skill"] section')!
  expect(section.querySelector('h2 span')?.textContent).toBe('2')
  expect(section.textContent).toContain('library.externalSkillsDetail')
  expect(section.textContent).toContain('shared-report')
  expect(section.textContent).toContain('website')
  expect(section.textContent).not.toContain('library.folderTasks')
})

it('does not call desktop IPC outside the personal space', async () => {
  mocks.personal = false
  await act(async () => root.render(
    <MemoryRouter initialEntries={['/work/tools']}>
      <Routes>
        <Route path="/work/tools" element={<WorkToolsRoute />} />
        <Route path="/" element={<p>Conversation home</p>} />
      </Routes>
    </MemoryRouter>,
  ))
  expect(host.textContent).toBe('Conversation home')
  expect(mocks.call).not.toHaveBeenCalled()
})

it('imports the member\'s own files only: a connector JSON without an account source, or pasted SKILL.md', async () => {
  await act(async () => root.render(<WorkImportDialog kind="mcp" onImport={vi.fn()} onClose={vi.fn()} />))
  expect(document.querySelector('[role="dialog"]')?.textContent).not.toContain('library.account')
  expect(document.querySelector('[role="radiogroup"], [role="tablist"]')).toBeNull()

  const onClose = vi.fn()
  await act(async () => root.render(<WorkImportDialog kind="skill" onImport={vi.fn()} onClose={onClose} />))
  await click('library.paste')
  const documentText = '---\nname: weekly-report\ndescription: Report\n---\nSummarize the week.'
  await type(document.querySelector('textarea')!, documentText)
  await click('library.import')
  expect(mocks.call).toHaveBeenCalledWith('skills.import', { source: 'text', document: documentText })
  expect(onClose).toHaveBeenCalled()
})
