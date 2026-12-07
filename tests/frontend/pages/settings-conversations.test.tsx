// @vitest-environment jsdom
import { act, createElement, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ConversationManagementDialog } from '@/components/settings/conversation-management-dialog'

const mocks = vi.hoisted(() => ({
  archived: vi.fn(), update: vi.fn(), shared: vi.fn(), html: vi.fn(), revokeShared: vi.fn(), revokeHTML: vi.fn(),
  load: vi.fn(), remove: vi.fn(), copy: vi.fn(), success: vi.fn(), error: vi.fn(), close: vi.fn(),
  auth: { user: { id: 'owner', role: 'admin' } },
}))
vi.mock('@/api', () => ({ conversationsApi: { listArchived: mocks.archived, update: mocks.update }, apiUrl: (path: string) => `/api${path}` }))
vi.mock('@/api/user-links', () => ({ userLinksApi: { conversations: mocks.shared, revokeConversation: mocks.revokeShared } }))
vi.mock('@/api/web-artifacts', () => ({
  webArtifactsApi: { list: mocks.html, revoke: mocks.revokeHTML },
  artifactPublicUrl: (url: string) => new URL(url, window.location.origin).href,
}))
vi.mock('@/store/conversations', () => ({ useConversations: { getState: () => ({ load: mocks.load, deleteConversation: mocks.remove }) } }))
vi.mock('@/store/auth', () => {
  const useAuth = Object.assign((selector: (state: typeof mocks.auth) => unknown) => selector(mocks.auth), { getState: () => mocks.auth })
  return { useAuth }
})
vi.mock('@/store/settings-modal', () => ({ useSettingsModal: Object.assign((selector: (state: { open: boolean; tab: string }) => unknown) => selector({ open: true, tab: 'conversations' }), { getState: () => ({ close: mocks.close }) }) }))
vi.mock('@/store/language', () => ({ useLanguage: (selector: (state: { lang: string }) => unknown) => selector({ lang: 'en' }) }))
vi.mock('@/lib/utils', async (original) => ({ ...await original<typeof import('@/lib/utils')>(), copyText: mocks.copy }))
vi.mock('@/hooks/use-toast', () => ({ toast: { success: mocks.success, error: mocks.error } }))
vi.mock('@/components/ui/tooltip', () => ({ Tooltip: ({ children }: { children: ReactNode }) => children }))
vi.mock('@/components/ui/dialog', () => {
  const Content = ({ children }: { children: ReactNode }) => children
  const Dialog = ({ open, children }: { open?: boolean; children: ReactNode }) => (open ? children : null)
  const Footer = ({ children }: { children: ReactNode }) => createElement('div', { 'data-dialog-footer': '' }, children)
  return { Dialog, DialogContent: Content, DialogHeader: Content, DialogTitle: Content, DialogDescription: Content, DialogBody: Content, DialogFooter: Footer }
})
vi.mock('react-i18next', () => {
  const t = (key: string) => key
  return { useTranslation: () => ({ t }) }
})

let root: Root
let container: HTMLDivElement
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.clearAllMocks()
  mocks.auth.user = { id: 'owner', role: 'admin' }
  mocks.archived.mockReset().mockResolvedValue({ conversations: [{ id: 'archived-1', title: 'Archived conversation', updated_at: 1775001600 }], has_more: false })
  mocks.shared.mockReset().mockResolvedValue({ items: [{ id: 'sh_own', title: 'Shared conversation', created_at: 1775001600 }], has_more: false })
  mocks.html.mockReset().mockResolvedValue({ items: [{ id: 'hp_own', kind: 'legacy', title: '', source: 'chat', file_count: 1, size_bytes: 0, created_at: 1775001600, url: '/api/public/html-previews/hp_own' }], has_more: false })
  mocks.update.mockReset().mockResolvedValue({ archived: false })
  mocks.revokeHTML.mockReset().mockResolvedValue({ ok: true })
  mocks.revokeShared.mockReset().mockResolvedValue({ ok: true })
  mocks.remove.mockReset().mockResolvedValue(true)
  mocks.copy.mockReset().mockResolvedValue(true)
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
  vi.unstubAllGlobals()
})
async function render(mode: 'archived' | 'links' = 'archived') {
  await act(async () => root.render(createElement(MemoryRouter, null, createElement(ConversationManagementDialog, { open: true, mode, onOpenChange: vi.fn() }))))
}
function section(view: string) {
  return container.querySelector<HTMLElement>(`[data-conversation-view="${view}"]`)!
}
async function selectHTML() {
  await act(async () => container.querySelector<HTMLButtonElement>('[role="tab"][id$="trigger-html"]')!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 })))
}
function confirmButton() {
  return container.querySelector<HTMLButtonElement>('[data-dialog-footer] button:last-child')!
}
async function click(label: string, view = 'archived') {
  const button = section(view).querySelector<HTMLButtonElement>(`[aria-label="${label}"]`)!
  await act(async () => button.click())
}

describe('conversation and link settings', () => {
  it('restores archived conversations only after the server confirms success', async () => {
    await render()
    mocks.archived.mockResolvedValue({ conversations: [], has_more: false })
    await click('settings:conversations.restore')
    expect(mocks.update).toHaveBeenCalledWith('archived-1', { archived: false })
    expect(mocks.load).toHaveBeenCalled()
    expect(container.textContent).not.toContain('Archived conversation')
    expect(mocks.success).toHaveBeenCalledWith('settings:conversations.restored')
  })

  it('keeps a row when restoring or deleting fails', async () => {
    await render()
    mocks.update.mockRejectedValue(new Error('offline'))
    await click('settings:conversations.restore')
    expect(container.textContent).toContain('Archived conversation')
    expect(mocks.success).not.toHaveBeenCalled()
    await click('common:actions.delete')
    expect(mocks.remove).not.toHaveBeenCalled()
    mocks.remove.mockResolvedValue(false)
    await act(async () => confirmButton().click())
    expect(container.textContent).toContain('Archived conversation')
    expect(mocks.success).not.toHaveBeenCalled()
  })

  it('copies both kinds of public links and requires confirmation before revocation', async () => {
    await render('links')
    await click('settings:conversations.copyLink', 'shared')
    expect(mocks.copy).toHaveBeenLastCalledWith(new URL('/share/sh_own', window.location.origin).href)
    await click('settings:conversations.revoke', 'shared')
    expect(mocks.revokeShared).not.toHaveBeenCalled()
    mocks.shared.mockResolvedValue({ items: [], has_more: false })
    await act(async () => confirmButton().click())
    expect(mocks.revokeShared).toHaveBeenCalledWith('sh_own')
    expect(container.textContent).not.toContain('Shared conversation')
    await selectHTML()
    await click('settings:conversations.copyLink', 'html')
    expect(mocks.copy).toHaveBeenLastCalledWith(new URL('/api/public/html-previews/hp_own', window.location.origin).href)
  })

  it('offers to delete an Artifact\'s files when revoking its link', async () => {
    mocks.html.mockResolvedValue({ items: [{ id: 'wa_own', kind: 'artifact', title: 'Timer', source: 'chat', file_count: 3, size_bytes: 9000, created_at: 1775001600, url: '/api/public/web-artifacts/wa_own/' }], has_more: false })
    await render('links')
    await selectHTML()
    await click('settings:conversations.revoke', 'html')
    expect(container.textContent).toContain('artifactRevoke.deleteFiles')
    expect(confirmButton().textContent).toContain('artifactRevoke.confirm')
    await act(async () => container.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click())
    expect(confirmButton().textContent).toContain('artifactRevoke.confirmDelete')
    mocks.html.mockResolvedValue({ items: [], has_more: false })
    await act(async () => confirmButton().click())
    expect(mocks.revokeHTML).toHaveBeenCalledWith('wa_own', { deleteFiles: true })
    expect(mocks.success).toHaveBeenCalledWith('common:artifactRevoke.revokedAndDeleted')
    expect(container.querySelector('[data-dialog-footer]')).toBeNull()
  })

  it('shows each link tab its own disabled notice: conversation sharing and Artifacts are separate permissions', async () => {
    const permissions = { allow_sharing: true, allow_artifacts: false }
    Object.assign(mocks.auth.user, { role: 'user', permissions })
    await render('links')
    expect(section('shared').textContent).not.toContain('settings:conversations.sharingDisabled')
    await selectHTML()
    expect(section('html').textContent).toContain('settings:conversations.artifactsDisabled')

    act(() => root.unmount())
    root = createRoot(container)
    Object.assign(permissions, { allow_sharing: false, allow_artifacts: true })
    await render('links')
    expect(section('shared').textContent).toContain('settings:conversations.sharingDisabled')
    await selectHTML()
    expect(section('html').textContent).not.toContain('Disabled')
  })

  it('loads only the selected link tab and ignores a delayed inactive list', async () => {
    let resolve!: (value: unknown) => void
    mocks.shared.mockImplementation(() => new Promise((done) => { resolve = done }))
    await render('links')
    expect(section('shared').querySelector('[role="status"]')).not.toBeNull()
    expect(mocks.archived).not.toHaveBeenCalled()
    expect(mocks.html).not.toHaveBeenCalled()
    await selectHTML()
    expect(section('html').textContent).toContain('hp_own')
    await act(async () => resolve({ items: [{ id: 'old', title: 'Late shared conversation', created_at: 1775001600 }], has_more: false }))
    expect(container.textContent).not.toContain('Late shared conversation')
  })

  it('reloads shared links when their manager opens after deleting a conversation', async () => {
    await render()
    await click('common:actions.delete')
    mocks.archived.mockResolvedValue({ conversations: [], has_more: false })
    mocks.shared.mockResolvedValue({ items: [], has_more: false })
    await act(async () => confirmButton().click())
    expect(mocks.remove).toHaveBeenCalledWith('archived-1')
    expect(section('archived').textContent).not.toContain('Archived conversation')
    await render('links')
    expect(section('shared').textContent).not.toContain('Shared conversation')
    await selectHTML()
    expect(section('html').textContent).toContain('hp_own')
  })

  it('removes the previous account list immediately when the account changes', async () => {
    await render('links')
    expect(container.textContent).toContain('Shared conversation')
    mocks.auth.user.id = 'new-owner'
    mocks.archived.mockImplementation(() => new Promise(() => {}))
    mocks.shared.mockImplementation(() => new Promise(() => {}))
    mocks.html.mockImplementation(() => new Promise(() => {}))
    await render('links')
    expect(container.textContent).not.toContain('Shared conversation')
  })
})
