// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import type { WorkSkillEntry } from '@/lib/desktop-agent'

const mocks = vi.hoisted(() => ({
  call: vi.fn(),
  importConnector: vi.fn(),
  importSkill: vi.fn(),
  userId: 'u1',
  personal: true,
}))
vi.mock('react-i18next', async (load) => ({
  ...await load<typeof import('react-i18next')>(),
  useTranslation: () => ({ t: (key: string, args?: { name?: string }) => args?.name ? `${key} ${args.name}` : key }),
}))
vi.mock('@/i18n/work-resources', () => ({}))
vi.mock('@/components/ui/theme-toggle', () => ({ ThemeToggle: () => null }))
vi.mock('@/store/auth', () => ({ useAuth: (select: (state: { user: { id: string } }) => unknown) => select({ user: { id: mocks.userId } }) }))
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
vi.mock('@/lib/work-tools', () => {
  const snapshot = {
    catalogState: 'ready',
    catalog: {
      skills: [
        { id: 'skill-admin', source: 'admin', name: 'Release notes', description: 'Official skill', files: 0 },
        { id: 'skill-user', source: 'user', name: 'My notes', description: 'Personal skill', files: 0 },
      ],
      servers: [
        { id: 'official1', kind: 'mcp', name: 'Team Docs', description: 'Official documents', connection: { url: 'https://team.example/mcp' } },
        { id: 'official2', kind: 'mcp', name: 'Server-only', description: '' },
        { id: 'server1', kind: 'usermcp', name: 'Docs', description: 'Documents', connection: { url: 'https://docs.example/mcp' } },
        { id: 'server2', kind: 'usermcp', name: 'Cloud-only', description: '' },
      ],
    },
  }
  return {
    activateWorkTools: vi.fn(),
    importWorkConnector: mocks.importConnector,
    importWorkSkill: mocks.importSkill,
    subscribeWorkTools: () => () => {},
    workToolsSnapshot: () => snapshot,
  }
})

const { default: WorkToolsRoute } = await import('@/pages/work/WorkToolsRoute')
const { WorkImportDialog } = await import('@/components/work/work-library-dialog')

let host: HTMLDivElement
let root: Root
const skill: WorkSkillEntry = { name: 'weekly-report', title: 'Weekly report', description: 'Write the report', enabled: true, source: 'local' }

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: query.includes('prefers-reduced-motion'), addEventListener() {}, removeEventListener() {} }))
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  mocks.personal = true
  mocks.call.mockReset().mockImplementation(async (method: string) => {
    if (method === 'mcp.list') return { shared: [], local: [], errors: [], file: '/agent/mcp.json' }
    if (method === 'mcp.reload') return {
      shared: [], local: [{ name: 'Documentation', transport: 'http', url: 'https://docs.example/mcp', exposure: 'direct', enabled: true }],
      errors: [], file: '/agent/mcp.json',
    }
    if (method === 'skills.list') return { installed: [skill], external: [] }
    if (method === 'skills.setEnabled') return [{ ...skill, enabled: false }]
    return []
  })
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.unstubAllGlobals()
})

const click = async (label: string) => {
  const button = [...document.querySelectorAll('button')].find((item) =>
    item.getAttribute('aria-label') === label || item.textContent?.trim() === label)
  expect(button).toBeDefined()
  await act(async () => button!.click())
}

async function renderPage() {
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

it('opens the local collections and changes a skill through desktop IPC', async () => {
  await renderPage()
  expect(mocks.call).toHaveBeenCalledWith('mcp.list')
  await act(async () => document.querySelector<HTMLButtonElement>('[role="tab"][id$="trigger-skills"]')!
    .dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 })))
  expect(mocks.call).toHaveBeenCalledWith('skills.list')
  expect(host.textContent).toContain('Weekly report')
  await click('mcp.enable Weekly report')
  expect(mocks.call).toHaveBeenCalledWith('skills.setEnabled', { name: 'weekly-report', enabled: false })
  expect(host.querySelector('[role="switch"]')?.getAttribute('aria-checked')).toBe('false')
  await act(async () => document.querySelector<HTMLButtonElement>('button[aria-label="library.rowActions Weekly report"]')!
    .dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 })))
  await act(async () => document.querySelector<HTMLElement>('[role="menuitem"]')!.click())
  await click('library.remove')
  expect(mocks.call).toHaveBeenCalledWith('skills.remove', { name: 'weekly-report' })
  expect(host.textContent).toContain('library.mineNoSkills')
})

it('lists official connectors first and adds one to Mine; the import dialog keeps to personal items', async () => {
  const added = { shared: [{ id: 'official1', name: 'team-docs', title: 'Team Docs', icon: '', description: 'Official documents', connectorId: '',
    url: 'https://team.example/mcp', tools: 0, fields: [], exposure: 'codemode', enabled: true }], local: [], errors: [], file: '/agent/mcp.json' }
  mocks.importConnector.mockReset().mockResolvedValue(added)
  await renderPage()
  const sections = [...host.querySelectorAll('section')]
  expect(sections.map((section) => section.querySelector('h2')?.textContent)).toEqual(['library.official2', 'library.mine'])
  const official = host.querySelector('[data-work-official="mcp"]')!
  expect(official.textContent).toContain('Team Docs')
  expect(official.textContent).not.toContain('Cloud-only')
  expect(official.querySelector('[data-work-official-item="official2"]')?.textContent).toContain('library.unavailable')
  expect(host.querySelector('[data-work-mine="mcp"]')?.textContent).toContain('library.mineNoConnectors')

  await click('library.addNamed Team Docs')
  expect(mocks.importConnector).toHaveBeenCalledWith('official1')
  expect(official.querySelector('[data-work-official-item="official1"] [data-work-official-added]')).not.toBeNull()
  expect(host.querySelector('[data-work-mine="mcp"]')?.textContent).toContain('Team Docs')

  await act(async () => root.render(<WorkImportDialog kind="mcp" installedIds={[]} onImport={vi.fn()} onClose={vi.fn()} />))
  const dialog = document.querySelector('[role="dialog"]')!
  expect(dialog.textContent).toContain('Docs')
  expect(dialog.textContent).not.toContain('Team Docs')
})

it('adds an official skill from the skills tab and leaves personal skills to the import dialog', async () => {
  mocks.importSkill.mockReset().mockResolvedValue({ installed: [skill, { name: 'release-notes', title: 'Release notes', description: 'Official skill',
    enabled: true, source: 'account', accountId: 'skill-admin' }], partial: false })
  await renderPage()
  await act(async () => document.querySelector<HTMLButtonElement>('[role="tab"][id$="trigger-skills"]')!
    .dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 })))
  const official = host.querySelector('[data-work-official="skill"]')!
  expect(official.textContent).toContain('Release notes')
  expect(official.textContent).not.toContain('My notes')
  await click('library.addNamed Release notes')
  expect(mocks.importSkill).toHaveBeenCalledWith('skill-admin')
  expect(official.querySelector('[data-work-official-added]')).not.toBeNull()
  expect(host.querySelector('[data-work-mine="skill"]')?.textContent).toContain('Release notes')
})

it('reloads the connector list from the page header', async () => {
  await renderPage()
  await click('mcp.reload')
  expect(mocks.call).toHaveBeenCalledWith('mcp.reload')
  expect(host.textContent).toContain('Documentation')
})

it('does not call desktop IPC outside the personal space', async () => {
  mocks.personal = false
  await renderPage()
  expect(host.textContent).toBe('Conversation home')
  expect(mocks.call).not.toHaveBeenCalled()
})

it('only copies an account connector after the user picks it and prevents unavailable imports', async () => {
  const onImport = vi.fn()
  const view = { shared: [], local: [], errors: [], file: '/agent/mcp.json' }
  mocks.importConnector.mockReset().mockResolvedValue(view)
  await act(async () => root.render(<WorkImportDialog kind="mcp" installedIds={[]} onImport={onImport} onClose={vi.fn()} />))
  expect(mocks.importConnector).not.toHaveBeenCalled()
  expect(document.querySelector<HTMLButtonElement>('button[aria-label="library.importNamed Cloud-only"]')?.disabled).toBe(true)
  await click('library.importNamed Docs')
  expect(mocks.importConnector).toHaveBeenCalledWith('server1')
  expect(onImport).toHaveBeenCalledWith(view)
})

it('imports pasted SKILL.md via desktop IPC', async () => {
  const onClose = vi.fn()
  await act(async () => root.render(<WorkImportDialog kind="skill" installedIds={[]} onImport={vi.fn()} onClose={onClose} />))
  await click('library.paste')
  const documentText = '---\nname: weekly-report\ndescription: Report\n---\nSummarize the week.'
  const field = document.querySelector('textarea')!
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field, documentText)
    field.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await click('library.import')
  expect(mocks.call).toHaveBeenCalledWith('skills.import', { source: 'text', document: documentText })
  expect(onClose).toHaveBeenCalled()
})
