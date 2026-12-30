// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { boundedResource, embedConversationImages } from '@/lib/conversation-capture'
import { embedInlineHTMLImages } from '@/lib/conversation-inline-image'

const mocks = vi.hoisted(() => ({ fetch: vi.fn(), headers: vi.fn() }))
vi.mock('@/lib/api-fetch', () => ({ apiFetch: mocks.fetch }))
vi.mock('@/api/client', () => ({ authenticatedRequestHeaders: mocks.headers }))
const originalDecode = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, 'decode')

describe('conversation capture resources', () => {
  beforeEach(() => {
    mocks.fetch.mockReset()
    mocks.headers.mockReset().mockResolvedValue({ authorization: 'Bearer private-account' })
    Object.defineProperty(HTMLImageElement.prototype, 'decode', { configurable: true, value: vi.fn(async () => {}) })
  })
  afterEach(() => {
    vi.useRealTimers()
    if (originalDecode) Object.defineProperty(HTMLImageElement.prototype, 'decode', originalDecode)
    else Reflect.deleteProperty(HTMLImageElement.prototype, 'decode')
  })

  it('bounds image concurrency and only authenticates same-origin API resources', async () => {
    const root = document.createElement('div')
    const urls = [`${window.location.origin}/api/artifacts/private.png`, ...Array.from({ length: 5 }, (_, index) => `https://assets.example/${index}.png`)]
    root.innerHTML = urls.map(url => `<img src="${url}">`).join('')
    const complete: Array<() => void> = []
    mocks.fetch.mockImplementation(() => new Promise(resolve => complete.push(() => resolve({ ok: true, blob: async () => new Blob(['image'], { type: 'image/png' }) }))))
    const work = embedConversationImages(root, 'Image unavailable')
    await vi.waitFor(() => expect(mocks.fetch).toHaveBeenCalledTimes(4))
    complete.slice(0, 4).forEach(finish => finish())
    await vi.waitFor(() => expect(mocks.fetch).toHaveBeenCalledTimes(6))
    complete.slice(4).forEach(finish => finish())
    await work
    expect(mocks.headers).toHaveBeenCalledExactlyOnceWith('/api/artifacts/private.png')
    expect(mocks.fetch.mock.calls.find(([url]) => url === urls[0])?.[1]).toMatchObject({ headers: { authorization: 'Bearer private-account' }, credentials: 'same-origin' })
    expect(mocks.fetch.mock.calls.find(([url]) => url === urls[1])?.[1]).toMatchObject({ headers: {}, credentials: 'omit' })
    expect(root.querySelectorAll('img[src^="data:image/png"]').length).toBe(6)
  })

  it('replaces unavailable images with readable notices', async () => {
    mocks.fetch.mockResolvedValue({ ok: false })
    const root = document.createElement('div')
    root.innerHTML = '<img src="https://assets.example/missing.png" alt="chart.png">'
    await embedConversationImages(root, 'Image unavailable')
    expect(root.querySelector('img')).toBeNull()
    expect(root.textContent).toBe('Image unavailable (chart.png)')
  })

  it('embeds SVG bitmaps from the same export cache and preserves other shapes on failure', async () => {
    mocks.fetch.mockImplementation(async url => ({ ok: url.endsWith('/plot.png'), blob: async () => new Blob(['bitmap'], { type: 'image/png' }) }))
    const root = document.createElement('div')
    root.innerHTML = '<img src="/api/artifacts/plot.png"><svg><image href="/api/artifacts/plot.png"/><image href="https://images.example/missing.png"/><rect width="10"/></svg>'
    await embedConversationImages(root, 'Image unavailable')
    expect(mocks.fetch).toHaveBeenCalledTimes(2)
    expect(mocks.headers).toHaveBeenCalledExactlyOnceWith('/api/artifacts/plot.png')
    expect(root.querySelectorAll('svg image')).toHaveLength(1)
    expect(root.querySelector('svg image')?.getAttribute('href')).toBe(root.querySelector('img')?.src)
    expect(root.querySelector('svg rect')).not.toBeNull()
  })

  it('stops waiting for a resource after eight seconds', async () => {
    vi.useFakeTimers()
    const pending = boundedResource(() => new Promise(() => {}))
    const checked = expect(pending).rejects.toMatchObject({ name: 'AbortError' })
    await vi.advanceTimersByTimeAsync(8_000)
    await checked
  })

  it('removes image sandboxes on cancellation and keeps the fallback for incomplete HTML', async () => {
    const root = document.createElement('div')
    root.innerHTML = '<p data-export-html="0">Interactive</p><p data-export-html="1">Interactive</p>'
    const controller = new AbortController()
    const work = embedInlineHTMLImages(root, ['<script>unfinished', '<p>Ready</p>'], controller.signal)
    expect(document.body.querySelectorAll('iframe[sandbox="allow-scripts"]')).toHaveLength(1)
    controller.abort()
    await expect(work).rejects.toMatchObject({ name: 'AbortError' })
    expect(document.body.querySelector('iframe')).toBeNull()
    expect(root.querySelector('[data-export-html]')).toBeNull()
    expect(root.firstElementChild?.textContent).toBe('Interactive')
  })

  it('does not start resource work for an already cancelled export', async () => {
    const controller = new AbortController(); controller.abort()
    const work = vi.fn(async () => 'private data')
    await expect(boundedResource(work, controller.signal)).rejects.toMatchObject({ name: 'AbortError' })
    expect(work).not.toHaveBeenCalled()
  })
})
