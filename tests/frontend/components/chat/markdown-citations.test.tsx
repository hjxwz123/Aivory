// @vitest-environment jsdom
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { Markdown } from '@/components/chat/markdown'
import type { Citation } from '@/types/chat'

vi.mock('react-i18next', async (importOriginal) => ({
  ...await importOriginal<typeof import('react-i18next')>(),
  useTranslation: () => ({
    t: (_key: string, options?: { defaultValue?: string }) => options?.defaultValue ?? _key,
  }),
}))

function renderHeadingCitation(citation: Citation): string {
  return renderToStaticMarkup(
    createElement(Markdown, {
      content: '# Evidence [1]',
      citations: [citation],
      onOpenDocumentCitation: vi.fn(),
    }),
  )
}

describe('Markdown document citations', () => {
  it('renders a KB citation in a heading as a preview button', () => {
    const html = renderHeadingCitation({
      id: 'cite-kb',
      index: 1,
      title: 'Knowledge.pdf',
      url: 'kbdoc://doc-kb',
      domain: '',
      source: 'kb',
    })

    expect(html).toContain('<h1')
    expect(html).toContain('button type="button" data-doc-citation-index="1"')
  })

  it('keeps a chat-uploaded document citation static even with the same doc URL', () => {
    const html = renderHeadingCitation({
      id: 'cite-document',
      index: 1,
      title: 'Upload.pdf',
      url: 'doc://doc-upload',
      domain: '',
      source: 'document',
    })

    expect(html).toContain('cite-marker cite-doc')
    expect(html).not.toContain('<button')
  })

  it('keeps legacy source=kb chat citations static without an explicit KB URL', () => {
    const html = renderHeadingCitation({
      id: 'cite-legacy-upload',
      index: 1,
      title: 'Legacy upload.pdf',
      url: 'doc://doc-legacy-upload',
      domain: '',
      source: 'kb',
    })

    expect(html).toContain('cite-marker cite-doc')
    expect(html).not.toContain('<button')
  })
})

describe('Markdown web citations', () => {
  const web = (index: number, url: string, title: string): Citation => ({ id: `w${index}`, index, title, url, domain: new URL(url).hostname, source: 'web' })
  const render = (content: string, citations: Citation[]) => {
    const root = document.createElement('div')
    root.innerHTML = renderToStaticMarkup(createElement(Markdown, { content, citations }))
    return root
  }

  it('shows adjacent web citations as one site pill with a count', () => {
    const root = render('Maple season peaks in late November [1][2]. Arrive early [3] [3].', [
      web(1, 'https://en.wikipedia.org/wiki/Kyoto', 'Kyoto'),
      web(2, 'https://www.japan-guide.com/e/e3951.html', 'Autumn colors'),
      web(3, 'https://www.bbc.co.uk/travel/kyoto', 'Crowds'),
    ])
    const pills = [...root.querySelectorAll<HTMLAnchorElement>('a.cite-pill')]
    expect(pills.map((pill) => pill.textContent)).toEqual(['wikipedia+1', 'bbc'])
    expect(pills[0].getAttribute('href')).toBe('https://en.wikipedia.org/wiki/Kyoto')
    expect(pills[0].getAttribute('rel')).toBe('noopener noreferrer')
    expect(pills[0].getAttribute('title')).toBe('1. en.wikipedia.org — Kyoto\n2. www.japan-guide.com — Autumn colors')
    expect(pills[1].dataset.citeIndexes).toBe('3')
    expect(root.querySelector('.cite-marker')).toBeNull()
  })

  it('leaves unknown numbers and code alone and keeps document markers separate', () => {
    const root = render('See [7] and `arr[1]`; mixed [1][2].', [
      web(1, 'https://example.test/a', 'A'),
      { id: 'd', index: 2, title: 'Notes.pdf', url: 'doc://f1', domain: '', source: 'document' },
    ])
    expect(root.textContent).toContain('See [7]')
    expect(root.querySelector('code')?.textContent).toBe('arr[1]')
    expect(root.querySelector('a.cite-pill')).toBeNull()
    expect([...root.querySelectorAll('.cite-marker')].map((marker) => marker.textContent)).toEqual(['1', '2'])
  })
})
