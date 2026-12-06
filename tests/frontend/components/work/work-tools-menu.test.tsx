// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MemoryRouter, useLocation } from 'react-router-dom'
import { TooltipProvider } from '@/components/ui/tooltip'
import type { WorkMcpLocal, WorkSkillEntry } from '@/lib/desktop-agent'
import { WorkAddMenu } from '@/components/work/work-add-menu'
import { WorkComposer } from '@/components/work/work-composer'

const mocks = vi.hoisted(() => ({ agentCall: vi.fn(), setEnabled: vi.fn(), toast: vi.fn() }))
vi.mock('react-i18next', async (load) => ({
  ...await load<typeof import('react-i18next')>(),
  useTranslation: () => ({ i18n: { language: 'zh' }, t: (key: string, values?: { count?: number; name?: string }) =>
    values?.count !== undefined ? `${key} ${values.count}` : values?.name ? `${key} ${values.name}` : key }),
}))
vi.mock('@/hooks/use-toast', () => ({ toast: { error: mocks.toast } }))
vi.mock('@/lib/desktop-agent', async (load) => ({
  ...await load<typeof import('@/lib/desktop-agent')>(),
  agentCall: mocks.agentCall,
  subscribeAgent: () => () => {},
}))
vi.mock('@/lib/work-tools', () => {
  const snapshot = {
    off: new Set(['builtin:image_generation']),
    catalog: { features: { artifacts: true, image_generation: true } },
  }
  return {
    workToolsSnapshot: () => snapshot,
    subscribeWorkTools: () => () => {},
    setWorkToolEnabled: mocks.setEnabled,
    builtinKey: (id: string) => `builtin:${id}`,
  }
})

let root: Root
let host: HTMLDivElement
let location: string
let connectors: WorkMcpLocal[]
let skills: WorkSkillEntry[]
function Where() { location = useLocation().pathname; return null }

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  vi.resetAllMocks()
  connectors = [{
    name: 'doc-server', transport: 'stdio', enabled: true, description: 'Read a document', exposure: 'codemode',
    catalog: { id: 'market/docs', source: 'modelscope', title: 'Docs', logo: 'https://example.test/docs.png' },
  }, { name: 'notes', transport: 'http', enabled: false, description: 'Read a note', exposure: 'direct' }]
  skills = [
    { name: 'weekly-report', title: 'Weekly report', description: 'Summarize recent work',
      descriptions: { zh: '总结近期工作' }, logo: 'data:image/png;base64,iVBORw0KGgo=', enabled: true },
    { name: 'doc-review', title: 'Document review', description: 'Review a document', enabled: false },
  ]
  mocks.agentCall.mockImplementation(async (method: string, params?: { name: string; enabled: boolean }) => {
    if (method === 'mcp.list') return { local: connectors, errors: [], file: '/mcp.json' }
    if (method === 'skills.list') return { installed: skills, external: [{ name: 'project-skill' }] }
    if (method === 'mcp.setServer') {
      connectors = connectors.map((item) => item.name === params?.name ? { ...item, enabled: params.enabled } : item)
      return { local: connectors, errors: [], file: '/mcp.json' }
    }
    if (method === 'skills.setEnabled') {
      skills = skills.map((item) => item.name === params?.name ? { ...item, enabled: params.enabled } : item)
      return skills
    }
    throw new Error(method)
  })
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.unstubAllGlobals()
})

const render = (child: React.ReactNode) => act(async () => root.render(
  <MemoryRouter initialEntries={['/work/s1']}>
    <TooltipProvider>{child}<Where /></TooltipProvider>
  </MemoryRouter>,
))
const bySelector = <T extends HTMLElement = HTMLButtonElement,>(selector: string) => document.querySelector<T>(selector)!
const click = (selector: string) => act(async () => bySelector(selector).click())
const add = (id: string) => `[data-work-add="${id}"]`
const switchFor = (name: string) => `[role="switch"][aria-label="${name}"]`
async function search(value: string) {
  const input = bySelector<HTMLInputElement>('input[type="search"]')
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}
const desktopIt = __AIVORY_DESKTOP_AGENT__ ? it : it.skip

describe('WorkAddMenu', () => {
  it('shows labeled attachment rows alongside the tools, with a way back', async () => {
    const pickFile = vi.fn()
    await render(<WorkAddMenu images={{ onPick: vi.fn() }} files={{ onPick: pickFile }} connectors />)
    expect(mocks.agentCall).not.toHaveBeenCalled()
    await click('[data-work-add-menu]')
    const builtin = bySelector(add('builtin'))
    for (const id of ['image', 'file']) {
      const row = bySelector(add(id))
      expect(row.parentElement).toBe(builtin.parentElement)
      expect(row.className).toBe(builtin.className)
      expect(row.textContent).toBe(`add.${id}`)
      expect(row.querySelectorAll('svg[aria-hidden="true"]')).toHaveLength(2)
    }
    expect(bySelector(add('builtin')).textContent).toContain(__AIVORY_DESKTOP_AGENT__ ? 'add.enabledCount 4' : 'add.enabledCount 1')
    if (!__AIVORY_DESKTOP_AGENT__) {
      expect(document.querySelector(add('connectors'))).toBeNull()
      expect(document.querySelector(add('skills'))).toBeNull()
    }
    await click(add('builtin'))
    expect(document.querySelector('[role="tablist"]')).toBeNull()
    expect(bySelector(switchFor('tools.builtinArtifacts')).getAttribute('aria-checked')).toBe('true')
    await click(switchFor('tools.builtinImages'))
    expect(mocks.setEnabled).toHaveBeenCalledWith('builtin:image_generation', true)
    await click('[data-work-tools-back]')
    await click(add('file'))
    expect(pickFile).toHaveBeenCalledOnce()
    expect(document.querySelector('[data-work-add-panel]')).toBeNull()
    if (!__AIVORY_DESKTOP_AGENT__) expect(mocks.agentCall).not.toHaveBeenCalled()
  })

  desktopIt('loads installed logos and counts, searches by metadata and updates switches through IPC', async () => {
    await render(<WorkAddMenu connectors />)
    await click('[data-work-add-menu]')
    expect(mocks.agentCall).toHaveBeenCalledWith('mcp.list')
    expect(mocks.agentCall).toHaveBeenCalledWith('skills.list')
    expect(bySelector(add('connectors')).querySelector('img')?.src).toBe('https://example.test/docs.png')
    expect(bySelector(add('connectors')).textContent).toContain('add.enabledCount 1')
    expect(bySelector(add('skills')).textContent).toContain('add.enabledCount 1')
    await click(add('connectors'))
    expect(bySelector('[data-work-tools-menu]').textContent).toContain('library.modelScope')
    await search('read a note')
    expect(document.querySelector(switchFor('Docs'))).toBeNull()
    await click(switchFor('notes'))
    expect(mocks.agentCall).toHaveBeenCalledWith('mcp.setServer', { name: 'notes', enabled: true })
    expect(bySelector(switchFor('notes')).getAttribute('aria-checked')).toBe('true')
    await click('[data-work-tools-back]')
    await click(add('skills'))
    expect(bySelector('[data-work-tools-menu] h2').textContent).toBe('tools.skills')
    const weeklyReport = bySelector(switchFor('Weekly report')).closest('li')!
    expect(weeklyReport.textContent).toContain('总结近期工作')
    expect(weeklyReport.textContent).not.toContain('library.localSkill')
    expect(weeklyReport.querySelector('img')?.getAttribute('src')).toBe(skills[0].logo)
    expect(document.querySelector(switchFor('notes'))).toBeNull()
    expect(bySelector('[data-work-tools-menu]').textContent).not.toContain('project-skill')
    await click(switchFor('Document review'))
    expect(mocks.agentCall).toHaveBeenCalledWith('skills.setEnabled', { name: 'doc-review', enabled: true })
    await click('[data-work-tools-back]')
    expect(bySelector(add('connectors')).textContent).toContain('add.enabledCount 2')
    expect(bySelector(add('skills')).textContent).toContain('add.enabledCount 2')
  })

  desktopIt('offers discovery when no connectors are installed', async () => {
    connectors = []
    await render(<WorkAddMenu connectors />)
    await click('[data-work-add-menu]')
    await click(add('connectors'))
    const discover = [...document.querySelectorAll('button')].find((button) => button.textContent === 'library.goDiscover')!
    await act(async () => discover.click())
    expect(location).toBe('/work/tools')
    expect(document.querySelector('[data-work-tools-menu]')).toBeNull()
  })

  desktopIt('inserts and replaces the skill prefix while preserving the current message', async () => {
    const onSubmit = vi.fn(async () => true)
    skills[1].enabled = true
    await render(<WorkComposer placeholder="Message" connectors onSubmit={onSubmit} />)
    const input = bySelector<HTMLTextAreaElement>('textarea')
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(input, 'Summarize this document')
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await click('[data-work-add-menu]')
    await click(add('skills'))
    await click('[aria-label="tools.useSkillNamed Weekly report"]')
    expect(input.value).toBe('/skill:weekly-report Summarize this document')
    await act(async () => {
      await vi.waitFor(() => expect(document.activeElement).toBe(input))
    })
    await click('[data-work-add-menu]')
    await click(add('skills'))
    await click('[aria-label="tools.useSkillNamed Document review"]')
    expect(input.value).toBe('/skill:doc-review Summarize this document')
    expect(onSubmit).not.toHaveBeenCalled()
  })
})
