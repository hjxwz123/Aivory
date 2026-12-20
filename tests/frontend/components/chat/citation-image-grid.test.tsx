// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MemoryRouter } from 'react-router-dom'
import { CitationList } from '@/components/chat/citation'
import { SearchImages } from '@/components/chat/search-images'
import { SourcesPanel } from '@/components/chat/sources-panel'
import { TooltipProvider } from '@/components/ui/tooltip'
import { useSourcesDrawer } from '@/store/sources-drawer'
import type { Citation } from '@/types/chat'

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string, options?: Record<string, unknown>) => options ? `${key}:${JSON.stringify(options)}` : key }),
  initReactI18next: { type: '3rdParty', init: vi.fn() },
}))

const imageCitation: Citation = {
  id: 'image-1', index: 1, title: 'Kyoto temple', url: 'https://source.test/gallery', domain: 'source.test', source: 'web',
  imageUrl: 'https://images.test/original.jpg', thumbnailUrl: 'https://images.test/thumbnail.jpg',
}
let root: Root
let container: HTMLDivElement
function render(element: ReturnType<typeof createElement>) {
  act(() => root.render(element))
}
const images = (citations: Citation[]) => render(createElement(SearchImages, { citations }))
// A chat surface: replies' capsules plus the one drawer they open.
const sources = (citations: Citation[], onOpenDocument?: (citation: Citation) => void, others: Array<{ messageId: string; citations: Citation[] }> = []) => render(
  createElement(MemoryRouter, null, createElement(TooltipProvider, null,
    createElement(CitationList, { messageId: 'reply-1', citations, onOpenDocument }),
    ...others.map((reply) => createElement(CitationList, { key: reply.messageId, ...reply })),
    createElement(SourcesPanel),
  )),
)
const drawer = () => document.querySelector('[data-sources-panel]')
const drawerCards = () => [...(drawer()?.querySelectorAll('ol > li') ?? [])]
const capsules = () => [...container.querySelectorAll<HTMLButtonElement>('[data-sources] [aria-expanded]')]
const gallery = () => container.querySelector('[data-image-search-gallery]')
const fail = (img: Element) => act(() => img.dispatchEvent(new Event('error')))

describe('search result images', () => {
  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
  })
  afterEach(() => {
    act(() => root.unmount())
    container.remove()
    document.body.innerHTML = ''
    vi.unstubAllGlobals()
  })

  it('shows thumbnails with their source site and opens the original with attribution', () => {
    images([imageCitation])
    const img = gallery()!.querySelector('.image-mosaic-tile img')!
    expect(img.getAttribute('src')).toBe(imageCitation.thumbnailUrl)
    expect(img.getAttribute('loading')).toBe('lazy')
    expect(img.getAttribute('referrerpolicy')).toBe('no-referrer')
    expect(gallery()!.querySelector('.image-mosaic-site')?.textContent).toBe('source.test')
    act(() => gallery()!.querySelector<HTMLButtonElement>('.image-mosaic-tile')!.click())
    const viewer = document.querySelector('.image-viewer')!
    expect(viewer.querySelector('.image-viewer-stage img')?.getAttribute('src')).toBe(imageCitation.imageUrl)
    expect(viewer.querySelector('.image-viewer-meta a')?.getAttribute('href')).toBe(imageCitation.url)
    expect(viewer.textContent).toContain('Kyoto temple')
  })

  it('retries a refused picture through the server, then the original, and drops it when nothing loads', () => {
    images([imageCitation, { ...imageCitation, id: 'image-2', index: 2, imageUrl: 'https://images.test/two.jpg', thumbnailUrl: undefined }])
    const tile = () => gallery()?.querySelector('.image-mosaic-tile img')
    const proxy = (url: string) => `/me/image-proxy?url=${encodeURIComponent(url)}`
    fail(tile()!)
    expect(tile()!.getAttribute('src')).toContain(proxy(imageCitation.thumbnailUrl!))
    expect(tile()!.getAttribute('data-image-source')).toBe('proxy')
    fail(tile()!)
    expect(tile()!.getAttribute('src')).toBe(imageCitation.imageUrl)
    fail(tile()!)
    expect(tile()!.getAttribute('src')).toContain(proxy(imageCitation.imageUrl!))
    fail(tile()!)
    // The broken result disappears and the mosaic closes up around the rest.
    expect(gallery()!.querySelector('.image-mosaic-grid')?.getAttribute('data-count')).toBe('1')
    expect(tile()!.getAttribute('src')).toBe('https://images.test/two.jpg')
    fail(tile()!)
    fail(tile()!)
    expect(gallery()).toBeNull()
  })

  it('leaves out results without safe pictures, document sources and metadata-only thumbnails', () => {
    for (const citation of [
      { ...imageCitation, imageUrl: undefined, thumbnailUrl: undefined },
      { ...imageCitation, imageUrl: 'javascript:alert(1)', thumbnailUrl: 'data:image/png,unsafe' },
      { ...imageCitation, imageUrl: 'https://user:password@images.test/one.jpg', thumbnailUrl: undefined },
      { ...imageCitation, source: 'kb' as const, url: 'kbdoc://doc-1' },
      { ...imageCitation, imageDisplay: false },
    ]) {
      images([citation])
      expect(gallery()).toBeNull()
    }
    images([{ ...imageCitation, imageDisplay: true }])
    expect(gallery()?.querySelector('img')?.getAttribute('src')).toBe(imageCitation.thumbnailUrl)
  })

  it('deduplicates pictures, keeps different photos from one page and folds extras behind +N', () => {
    const many = Array.from({ length: 7 }, (_, index) => ({ ...imageCitation, id: `p${index}`, index: index + 3, imageUrl: `https://images.test/${index}.jpg`, thumbnailUrl: undefined }))
    images([imageCitation, { ...imageCitation, id: 'duplicate', index: 2 }, ...many])
    expect(gallery()!.querySelectorAll('.image-mosaic-tile')).toHaveLength(5)
    expect(gallery()!.querySelector('.image-mosaic-more')?.textContent).toBe('+3')
    act(() => gallery()!.querySelectorAll<HTMLButtonElement>('.image-mosaic-tile')[4].click())
    expect(document.querySelectorAll('.image-viewer-strip button')).toHaveLength(8)
    expect(document.querySelector('.image-viewer-count')?.textContent).toBe('5 / 8')
  })
})

describe('source list', () => {
  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    // The drawer's sheet measures itself; jsdom has no layout to observe.
    vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
  })
  afterEach(() => {
    act(() => root.unmount())
    container.remove()
    document.body.innerHTML = ''
    useSourcesDrawer.setState({ open: false, messageId: null, citations: [], onOpenDocument: undefined })
    vi.unstubAllGlobals()
  })

  const mixed: Citation[] = [
    { id: 'a', index: 2, title: 'Second', url: 'https://www.beta.test/b', domain: 'www.beta.test', source: 'web', snippet: 'Beta snippet' },
    { id: 'b', index: 1, title: 'First', url: 'https://alpha.test/a', domain: 'alpha.test', source: 'web' },
    { id: 'c', index: 3, title: 'Same site', url: 'https://alpha.test/c', domain: 'alpha.test', source: 'web' },
    { id: 'd', index: 4, title: 'Handbook', url: 'kbdoc://doc-1', domain: '', source: 'kb', snippet: 'Policy text' },
  ]

  it('summarises sources with site icons and lists them in the side drawer', () => {
    sources(mixed, vi.fn())
    const [toggle] = capsules()
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    expect(toggle.textContent).toContain('sources.summary:{"count":4}')
    // One icon per site, plus the documents marker.
    expect(toggle.querySelectorAll('[data-site-icon]')).toHaveLength(2)
    // Nothing is listed under the reply itself any more.
    expect(container.querySelector('ol')).toBeNull()
    expect(drawer()).toBeNull()
    act(() => toggle.click())
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    expect(drawer()!.textContent).toContain('sources.summary:{"count":4} · sources.siteCount:{"count":2}')
    expect(drawerCards().map((card) => card.textContent)).toEqual([
      'alpha.test1First',
      'beta.test2SecondBeta snippet',
      'alpha.test3Same site',
      'sources.fromDocuments4HandbookPolicy text',
    ])
    expect(drawerCards()[0].querySelector('a')?.getAttribute('href')).toBe('https://alpha.test/a')
    expect(drawerCards()[0].querySelector('a')?.getAttribute('rel')).toBe('noopener noreferrer')
    // Web pages and documents together can be narrowed to one kind.
    const filter = (label: string) => [...drawer()!.querySelectorAll<HTMLButtonElement>('[aria-pressed]')].find((button) => button.textContent?.startsWith(label))!
    act(() => filter('sources.filterDocuments').click())
    expect(drawerCards().map((card) => card.textContent)).toEqual(['sources.fromDocuments4HandbookPolicy text'])
    act(() => filter('sources.filterWeb').click())
    expect(drawerCards()).toHaveLength(3)
    // The capsule closes the drawer it opened.
    act(() => toggle.click())
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    expect(drawer()).toBeNull()
  })

  it('opens knowledge-base sources in the app and leaves plain document sources static', () => {
    const kb: Citation = { id: 'k', index: 1, title: 'Handbook', url: 'kbdoc://doc-1', domain: '', source: 'kb' }
    const doc: Citation = { id: 'd', index: 2, title: 'Upload', url: 'doc://file-1', domain: '', source: 'document' }
    const open = vi.fn()
    sources([kb, doc], open)
    act(() => capsules()[0].click())
    // Only documents: no type filter.
    expect(drawer()!.querySelector('[aria-pressed]')).toBeNull()
    const cards = drawerCards()
    act(() => cards[0].querySelector<HTMLButtonElement>('button')!.click())
    expect(open).toHaveBeenCalledWith(kb)
    expect(cards[1].querySelector('button, a')).toBeNull()
  })

  it('follows a streaming reply and switches to another reply without mixing their sources', () => {
    const first: Citation = { id: 'a', index: 1, title: 'Alpha', url: 'https://alpha.test/a', domain: 'alpha.test', source: 'web' }
    const second: Citation = { id: 'b', index: 2, title: 'Beta', url: 'https://beta.test/b', domain: 'beta.test', source: 'web' }
    const other: Citation = { id: 'z', index: 1, title: 'Zeta', url: 'https://zeta.test/z', domain: 'zeta.test', source: 'web' }
    const replies = [{ messageId: 'reply-2', citations: [other] }]
    sources([first], undefined, replies)
    act(() => capsules()[0].click())
    expect(drawerCards()).toHaveLength(1)
    sources([first, second], undefined, replies)
    expect(drawerCards().map((card) => card.textContent)).toEqual(['alpha.test1Alpha', 'beta.test2Beta'])
    act(() => capsules()[1].click())
    expect(capsules().map((capsule) => capsule.getAttribute('aria-expanded'))).toEqual(['false', 'true'])
    expect(drawerCards().map((card) => card.textContent)).toEqual(['zeta.test1Zeta'])
  })

  it('shows a result picture only where the reply showed pictures', () => {
    sources([{ ...imageCitation, imageDisplay: false }, { ...imageCitation, id: 'image-2', index: 2, imageUrl: 'https://images.test/two.jpg', thumbnailUrl: undefined }])
    act(() => capsules()[0].click())
    const pictures = drawerCards().map((card) => card.querySelector('img:not([data-site-icon] img)')?.getAttribute('src') ?? null)
    expect(pictures).toEqual([null, 'https://images.test/two.jpg'])
  })

  it('falls back to a lettered icon when a site has no favicon', () => {
    sources([{ id: 'a', index: 1, title: 'Page', url: 'https://zeta.test/p', domain: 'zeta.test', source: 'web' }])
    const icon = container.querySelector('[data-site-icon="image"] img')!
    expect(icon.getAttribute('src')).toBe('https://zeta.test/favicon.ico')
    fail(icon)
    fail(container.querySelector('[data-site-icon="image"] img')!)
    expect(container.querySelector('[data-site-icon="letter"]')?.textContent).toBe('Z')
  })
})
