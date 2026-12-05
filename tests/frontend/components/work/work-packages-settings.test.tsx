// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { WorkEvent, WorkPackagesView } from '@/lib/desktop-agent'

const { agentCall, subscribeAgent, toast, listeners } = vi.hoisted(() => {
  const listeners: ((event: WorkEvent) => void)[] = []
  return {
    listeners,
    agentCall: vi.fn(),
    subscribeAgent: vi.fn((listener: (event: WorkEvent) => void) => {
      listeners.push(listener)
      return () => listeners.splice(listeners.indexOf(listener), 1)
    }),
    toast: { success: vi.fn(), warning: vi.fn(), error: vi.fn(), info: vi.fn() },
  }
})

vi.mock('react-i18next', async (load) => ({
  ...await load<typeof import('react-i18next')>(),
  useTranslation: () => ({ t: (key: string, values?: Record<string, unknown>) => values ? `${key}:${JSON.stringify(values)}` : key }),
}))
vi.mock('@/hooks/use-toast', () => ({ toast }))
vi.mock('@/lib/desktop-agent', () => ({ agentCall, subscribeAgent }))

const { WorkPackagesSettings } = await import('@/components/work/work-packages-settings')
const { WORK_PACKAGES_CHANGED } = await import('@/lib/work-extensions')

const installed: WorkPackagesView = {
  packages: [{ source: 'npm:pi-demo', installed: true, extensions: 1, skills: 2, prompts: 0, themes: 0 }],
  busy: [],
}

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  agentCall.mockReset()
  toast.success.mockReset()
  toast.error.mockReset()
  agentCall.mockImplementation(async () => installed)
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

const type = (input: HTMLInputElement, value: string) => {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
  setter.call(input, value)
  input.dispatchEvent(new Event('input', { bubbles: true }))
}

describe('work packages settings', () => {
  it('lists packages with what they provide, and starts an install from an npm or git source', async () => {
    await act(async () => root.render(createElement(WorkPackagesSettings)))
    expect(agentCall).toHaveBeenCalledWith('packages.list')
    const row = container.querySelector('[data-work-package="npm:pi-demo"]')!
    expect(row.textContent).toContain('packages.counts.extensions:{"count":1}')
    expect(row.textContent).toContain('packages.counts.skills:{"count":2}')
    expect(row.textContent).not.toContain('packages.counts.prompts')

    const form = container.querySelector<HTMLFormElement>('[data-work-packages-add]')!
    const input = form.querySelector('input')!
    const submit = form.querySelector<HTMLButtonElement>('button[type="submit"]')!
    await act(async () => type(input, './local-folder'))
    expect(submit.disabled).toBe(true)
    agentCall.mockImplementation(async () => ({ ...installed, busy: [{ action: 'install', source: 'git:github.com/team/pi-tools' }] }))
    await act(async () => type(input, ' git:github.com/team/pi-tools '))
    await act(async () => form.requestSubmit())
    expect(agentCall).toHaveBeenCalledWith('packages.install', { source: 'git:github.com/team/pi-tools' })
    expect(input.value).toBe('')
    expect(container.querySelector('[data-work-package-installing="git:github.com/team/pi-tools"]')).not.toBeNull()
    // Busy: other changes wait.
    expect(row.querySelector<HTMLButtonElement>('button[aria-label^="packages.remove"]')!.disabled).toBe(true)
  })

  it('reports how an operation ended and tells the extension list to look again', async () => {
    await act(async () => root.render(createElement(WorkPackagesSettings)))
    const changed = vi.fn()
    window.addEventListener(WORK_PACKAGES_CHANGED, changed)
    await act(async () => listeners.forEach((listener) => listener({ event: 'packages.changed', data: {
      action: 'install', source: 'npm:pi-new', ok: true, busy: [],
      packages: [...installed.packages, { source: 'npm:pi-new', installed: true, extensions: 0, skills: 0, prompts: 3, themes: 0 }],
    } })))
    expect(toast.success).toHaveBeenCalledWith('packages.done.install:{"source":"npm:pi-new"}')
    expect(changed).toHaveBeenCalledTimes(1)
    expect(container.querySelector('[data-work-package="npm:pi-new"]')?.textContent).toContain('packages.counts.prompts:{"count":3}')

    await act(async () => listeners.forEach((listener) => listener({ event: 'packages.changed', data: {
      action: 'update', source: null, ok: false, error: 'npm ERR! network', busy: [], packages: installed.packages,
    } })))
    expect(toast.error).toHaveBeenCalledWith('packages.failed:{"source":"packages.all","error":"npm ERR! network"}')
    window.removeEventListener(WORK_PACKAGES_CHANGED, changed)

    await act(async () => container.querySelector<HTMLButtonElement>('[data-work-package="npm:pi-demo"] button[aria-label^="packages.remove"]')!.click())
    expect(agentCall).toHaveBeenCalledWith('packages.remove', { source: 'npm:pi-demo' })
    await act(async () => container.querySelector<HTMLButtonElement>('[data-work-packages-update-all]')!.click())
    expect(agentCall).toHaveBeenCalledWith('packages.update', {})
  })
})
