// @vitest-environment jsdom
import { act, createElement, forwardRef, useImperativeHandle, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MessageRow } from '@/components/chat/message-row'
import { useAuth } from '@/store/auth'
import { DEFAULT_USER_PERMISSIONS } from '@/lib/user-permissions'
import type { MessageEditImageUploader } from '@/lib/message-edit-images'
import type { ApiUser } from '@/api/types'
import type { Attachment, Message } from '@/types/chat'

const { storage, editor, toastError } = vi.hoisted(() => {
  const storage = new Map<string, string>()
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => { storage.set(key, value) },
    removeItem: (key: string) => { storage.delete(key) },
  })
  window.matchMedia = vi.fn((media: string) => ({
    matches: false, media, onchange: null,
    addListener: vi.fn(), removeListener: vi.fn(),
    addEventListener: vi.fn(), removeEventListener: vi.fn(), dispatchEvent: vi.fn(),
  }))
  return { storage, editor: { paste: (_files: File[]) => {} }, toastError: vi.fn() }
})
vi.mock('@/hooks/use-media-query', () => ({ useMediaQuery: () => false }))
vi.mock('@/hooks/use-toast', () => ({ toast: { error: toastError, success: vi.fn(), info: vi.fn(), custom: vi.fn() } }))
vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: vi.fn() },
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
}))
vi.mock('@/components/ui/tooltip', () => ({
  Tooltip: ({ children }: { children: ReactNode }) => children,
}))
vi.mock('@/components/chat/markdown', () => ({ Markdown: ({ content }: { content: string }) => content }))
vi.mock('@/components/chat/rich-composer-editor', () => ({
  RichComposerEditor: forwardRef(function Editor({ value, onPasteFiles }: { value: string; onPasteFiles: (files: File[]) => void }, ref) {
    useImperativeHandle(ref, () => ({ focus: () => undefined }))
    editor.paste = onPasteFiles
    return createElement('textarea', { 'aria-label': 'user editor', value, readOnly: true })
  }),
}))

afterAll(() => vi.unstubAllGlobals())

let root: Root
let container: HTMLDivElement
const resend = vi.fn()

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej })
  return { promise, resolve, reject }
}

function uploader(): MessageEditImageUploader & { upload: ReturnType<typeof vi.fn>; discard: ReturnType<typeof vi.fn> } {
  return { upload: vi.fn(), discard: vi.fn() }
}

const original: Attachment = { id: 'f_old', name: 'old.png', kind: 'image', size: 10, previewUrl: '/api/files/f_old' }
const uploaded = (id: string): Attachment => ({ id, name: `${id}.png`, kind: 'image', size: 20, previewUrl: `/api/files/${id}` })

function render(editImages?: MessageEditImageUploader, attachments: Attachment[] = [original]) {
  const message: Message = { id: 'm_user', role: 'user', authorId: 'editor', content: 'Original text', createdAt: 1, attachments }
  act(() => root.render(createElement(MemoryRouter, null,
    createElement(MessageRow, { message, onEdit: resend, onSaveEdit: vi.fn(), editImages }))))
}

function button(label: string): HTMLButtonElement | undefined {
  return [...document.querySelectorAll<HTMLButtonElement>('button')].find((element) =>
    element.getAttribute('aria-label') === label || element.textContent === label)
}

function startEditing() {
  act(() => button('actions.edit')!.click())
}

async function pick(...files: File[]) {
  const input = document.querySelector<HTMLInputElement>('[data-edit-image-input]')!
  Object.defineProperty(input, 'files', { configurable: true, value: files })
  await act(async () => { input.dispatchEvent(new Event('change', { bubbles: true })) })
}

const photo = (name = 'photo.png') => new File(['png'], name, { type: 'image/png' })
const chips = () => [...document.querySelectorAll<HTMLElement>('[data-edit-image]')].map((chip) => chip.dataset.editImage)

describe('adding pictures while editing a question', () => {
  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    vi.clearAllMocks()
    URL.createObjectURL = vi.fn(() => 'blob:local')
    URL.revokeObjectURL = vi.fn()
    useAuth.setState({ user: { id: 'editor', role: 'user', permissions: { ...DEFAULT_USER_PERMISSIONS, allow_message_editing: true } } as ApiUser })
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
  })
  afterEach(() => {
    act(() => root.unmount())
    container.remove()
    useAuth.setState({ user: null })
    storage.clear()
  })

  it('offers no picture button where the user may not upload', () => {
    render(undefined)
    startEditing()
    expect(button('actions.insertImage')).toBeUndefined()
  })

  it('uploads a picked picture and sends it with the resent question', async () => {
    const images = uploader()
    const upload = deferred<Attachment>()
    images.upload.mockReturnValueOnce(upload.promise)
    render(images)
    startEditing()
    expect(button('actions.saveInPlace')).toBeDefined()
    await pick(photo())

    expect(images.upload).toHaveBeenCalledWith(expect.any(File), 'm_user')
    expect(chips()).toEqual(['ready', 'uploading'])
    // Text-only "Save" can't keep pictures, and resend waits for the upload.
    expect(button('actions.saveInPlace')).toBeUndefined()
    expect(button('actions.saveEdit')!.disabled).toBe(true)

    await act(async () => upload.resolve(uploaded('f_new')))
    expect(chips()).toEqual(['ready', 'ready'])
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:local')
    act(() => button('actions.saveEdit')!.click())

    expect(resend).toHaveBeenCalledWith('m_user', 'Original text', [original, uploaded('f_new')])
    expect(images.discard).not.toHaveBeenCalled()
  })

  it('keeps the edit and its images when synchronization ends before a branch starts', async () => {
    const images = uploader()
    images.upload.mockResolvedValueOnce(uploaded('f_new'))
    const sync = deferred<void>()
    resend.mockReturnValueOnce(sync.promise)
    render(images)
    startEditing()
    await pick(photo())
    act(() => button('actions.saveEdit')!.click())
    expect(button('actions.cancelEdit')!.disabled).toBe(true)
    await act(async () => sync.resolve())
    expect(button('actions.saveEdit')!.disabled).toBe(false)
    expect(chips()).toEqual(['ready', 'ready'])
    expect(images.discard).not.toHaveBeenCalled()
    act(() => button('actions.cancelEdit')!.click())
    expect(images.discard).toHaveBeenCalledWith(['f_new'])
  })

  it('discards pictures of a cancelled edit and pictures the user removes', async () => {
    const images = uploader()
    images.upload.mockResolvedValueOnce(uploaded('f_a')).mockResolvedValueOnce(uploaded('f_b'))
    render(images)
    startEditing()
    await pick(photo('a.png'), photo('b.png'))
    expect(chips()).toEqual(['ready', 'ready', 'ready'])

    act(() => document.querySelectorAll<HTMLButtonElement>('[data-edit-image] button')[1].click())
    expect(images.discard).toHaveBeenCalledWith(['f_a'])

    act(() => button('actions.cancelEdit')!.click())
    expect(images.discard).toHaveBeenLastCalledWith(['f_b'])
    expect(resend).not.toHaveBeenCalled()
  })

  it('discards an upload that finishes after its picture was removed', async () => {
    const images = uploader()
    const upload = deferred<Attachment>()
    images.upload.mockReturnValueOnce(upload.promise)
    render(images, [])
    startEditing()
    await pick(photo())
    act(() => document.querySelector<HTMLButtonElement>('[data-edit-image="uploading"] button')!.click())
    expect(chips()).toEqual([])

    await act(async () => upload.resolve(uploaded('f_late')))
    expect(images.discard).toHaveBeenCalledWith(['f_late'])
    act(() => button('actions.saveEdit')!.click())
    expect(resend).toHaveBeenCalledWith('m_user', 'Original text', [])
  })

  it('discards an upload that finishes after the edit was cancelled', async () => {
    const images = uploader()
    const upload = deferred<Attachment>()
    images.upload.mockReturnValueOnce(upload.promise)
    render(images, [])
    startEditing()
    await pick(photo())
    act(() => button('actions.cancelEdit')!.click())
    await act(async () => upload.resolve(uploaded('f_after')))
    expect(images.discard).toHaveBeenCalledWith(['f_after'])
  })

  it('takes pasted pictures, refuses other files and drops a failed upload', async () => {
    const images = uploader()
    images.upload.mockRejectedValueOnce(new Error('disk full'))
    render(images, [])
    startEditing()

    await act(async () => editor.paste([new File(['%PDF'], 'notes.pdf', { type: 'application/pdf' })]))
    expect(images.upload).not.toHaveBeenCalled()
    expect(toastError).toHaveBeenCalledWith('actions.editImagesOnly')

    await act(async () => editor.paste([photo()]))
    expect(images.upload).toHaveBeenCalledTimes(1)
    expect(chips()).toEqual([])
    expect(toastError).toHaveBeenLastCalledWith('composer.uploadFailed', 'disk full')
    expect(images.discard).not.toHaveBeenCalled()
  })
})
