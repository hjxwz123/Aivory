// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import '@/i18n/work-resources'
import i18n from '@/i18n'
import type { ApiUser } from '@/api/types'
import { WorkSessionShare } from '@/components/work/work-session-share'
import { TooltipProvider } from '@/components/ui/tooltip'
import type { WorkMessage } from '@/lib/desktop-agent'
import { useAuth } from '@/store/auth'

const mocks = vi.hoisted(() => ({ getShare: vi.fn(), createShare: vi.fn(), deleteShare: vi.fn(), copy: vi.fn(async () => true) }))
vi.mock('@/api/work-shares', () => ({ workSharesApi: mocks }))
vi.mock('@/hooks/use-clipboard', () => ({ useCopy: () => ({ copied: false, copy: mocks.copy }) }))

let root: Root
let container: HTMLDivElement
const timestamp = '2026-12-04T02:00:00.000Z'
const messages: WorkMessage[] = [
  { id: 'prompt', role: 'user', timestamp, blocks: [{ kind: 'text', text: 'Question\n\n<attached_files>\n- /private/file.txt\n</attached_files>' }] },
  { id: 'tool', role: 'tool', timestamp, blocks: [{ kind: 'text', text: 'private tool output' }] },
  { id: 'answer', role: 'assistant', timestamp, blocks: [{ kind: 'thinking', text: 'private reasoning' }, { kind: 'text', text: 'Answer' }] },
  { id: 'pending', role: 'user', timestamp, blocks: [{ kind: 'text', text: 'optimistic prompt' }] },
]

beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }))
  vi.stubGlobal('aivoryDesktop', { serverBaseUrl: 'https://aivory.example.test' })
  vi.clearAllMocks()
  mocks.getShare.mockResolvedValue({ share: null })
  mocks.deleteShare.mockResolvedValue({ ok: true })
  useAuth.setState({ user: { id: 'publisher', role: 'admin' } as ApiUser })
  await i18n.changeLanguage('zh')
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  useAuth.setState({ user: null })
  vi.unstubAllGlobals()
})

async function render(snapshot = messages) {
  await act(async () => root.render(<TooltipProvider>
    <WorkSessionShare sessionId="local-task" title="Task title <attached_files> - /private/first…" messages={snapshot} pendingMessageId="pending" />
  </TooltipProvider>))
}

function dialogButton(key: string) {
  const button = [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')]
    .find((node) => node.textContent?.trim() === i18n.t(`chat:share.${key}`))
  expect(button).toBeDefined()
  return button!
}

async function openDialog() {
  await act(async () => container.querySelector<HTMLButtonElement>('[data-work-share]')!.click())
  expect(mocks.getShare).toHaveBeenCalledWith('local-task')
}

it('publishes the active transcript as text, replaces the link and revokes it', async () => {
  mocks.createShare.mockResolvedValueOnce({ id: 'wsh_first', created_at: 1 }).mockResolvedValueOnce({ id: 'wsh_second', created_at: 2 })
  await render()
  await openDialog()
  await act(async () => dialogButton('createCta').click())
  const created_at = Date.parse(timestamp) / 1000
  expect(mocks.createShare).toHaveBeenLastCalledWith('local-task', {
    title: 'Task title', messages: [{ role: 'user', text: 'Question', created_at }, { role: 'assistant', text: 'Answer', created_at }],
  })
  expect(mocks.copy).toHaveBeenLastCalledWith('https://aivory.example.test/share/wsh_first')

  await render(messages.map((message) => {
    if (message.id === 'prompt') return { ...message, blocks: [{ kind: 'text', text: 'Other prompt\n\n<attached_files>\n- /private/clipped…' }] }
    if (message.id === 'answer') return { ...message, blocks: [{ kind: 'text', text: 'Other branch' }] }
    return message
  }))
  await act(async () => dialogButton('updateAndCopyCta').click())
  expect(mocks.createShare.mock.lastCall?.[1].messages.map(({ text }: { text: string }) => text)).toEqual(['Other prompt', 'Other branch'])
  expect(mocks.copy).toHaveBeenLastCalledWith('https://aivory.example.test/share/wsh_second')
  expect(mocks.getShare).toHaveBeenCalledTimes(1)

  await act(async () => dialogButton('revokeCta').click())
  await act(async () => dialogButton('confirmRevokeCta').click())
  expect(mocks.deleteShare).toHaveBeenCalledWith('local-task')
  expect(document.querySelector('#share-conversation-link')).toBeNull()
})

it('can revoke an existing link when no shareable text remains', async () => {
  mocks.getShare.mockResolvedValueOnce({ share: { id: 'wsh_first', created_at: 1 } })
  await render(messages.filter((message) => message.role === 'tool' || message.id === 'pending'))
  await openDialog()
  expect(dialogButton('updateAndCopyCta').disabled).toBe(true)
  await act(async () => dialogButton('revokeCta').click())
  await act(async () => dialogButton('confirmRevokeCta').click())
  expect(mocks.deleteShare).toHaveBeenCalledWith('local-task')
})
