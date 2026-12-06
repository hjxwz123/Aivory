// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { GenerativeUI } from '@/components/chat/generative-ui'
import { GenerativeReplyProvider } from '@/components/chat/generative-reply'
import type { GenerativeReplyStatus } from '@/components/chat/generative-reply-context'

vi.mock('react-i18next', async (importOriginal) => ({
  ...await importOriginal<typeof import('react-i18next')>(),
  useTranslation: () => ({ t: (key: string, values?: Record<string, unknown>) => values ? `${key}:${JSON.stringify(values)}` : key }),
}))
vi.mock('@/store/theme', () => ({ useTheme: (selector: (state: { resolved: string }) => unknown) => selector({ resolved: 'light' }) }))

function render(source: string, status: GenerativeReplyStatus = 'ready', live = false) {
  const root = document.createElement('div')
  root.innerHTML = renderToStaticMarkup(
    <GenerativeReplyProvider messageId="m1" status={status} onReply={async () => true}>
      <GenerativeUI code={source} lang="aivory-ui" live={live} />
    </GenerativeReplyProvider>,
  )
  return root
}

let mounted: { root: ReturnType<typeof createRoot>; container: HTMLDivElement } | undefined
afterEach(() => {
  if (mounted) {
    act(() => mounted!.root.unmount())
    mounted.container.remove()
    mounted = undefined
  }
})

async function mount(source: string, onReply = vi.fn(async () => true)) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  mounted = { root, container }
  await act(async () => root.render(
    <GenerativeReplyProvider messageId="m1" status="ready" onReply={onReply}>
      <GenerativeUI code={source} lang="aivory-ui" />
    </GenerativeReplyProvider>,
  ))
  return { container, onReply }
}

describe('intelligent UI components', () => {
  it('keeps adjacent buttons on one row and does not end plain follow-ups with boilerplate', () => {
    const root = render('<button prompt="A" variant="outline">One</button> <button prompt="B" variant="outline">Two</button>')
    const flow = root.querySelector('.gui-markup-flow')
    expect(flow?.querySelectorAll('button')).toHaveLength(2)
    expect(root.querySelector('.gui-markup-feedback')).toBeNull()
    // A form still explains how sending works.
    expect(render('<form><input name="city" label="City" /><button type="submit">Send</button></form>').querySelector('.gui-markup-feedback')?.textContent).toBe('generative.formHint')
  })

  it('sends a suggestion chip as the next turn and hides chips on older replies', async () => {
    const source = '<suggestions><suggestion prompt="Compare comfort">Comfort?</suggestion><suggestion>Cheaper options</suggestion></suggestions>'
    expect(render(source, 'answered').querySelector('.gui-markup-suggestions')).toBeNull()
    expect(render(source, 'readonly').querySelector('.gui-markup-suggestions')).toBeNull()
    const { container, onReply } = await mount(source)
    const chips = container.querySelectorAll<HTMLButtonElement>('.gui-markup-suggestion')
    expect([...chips].map((chip) => chip.textContent)).toEqual(['Comfort?', 'Cheaper options'])
    await act(async () => chips[1].click())
    expect(onReply).toHaveBeenCalledWith('m1', 'Cheaper options')
    expect(container.querySelector('.gui-markup-feedback')?.textContent).toBe('generative.formSent')
  })

  it('renders compared options with the recommended one, values, pros and cons', () => {
    const root = render(`<compare>
  <option title="Sony" subtitle="Balanced" value="2999" unit="CNY" recommended><pros><li>40h battery</li></pros><cons><li>Bulky</li></cons></option>
  <option title="Bose" value="3299" badge="Quietest"/>
</compare>`)
    const options = root.querySelectorAll('.gui-markup-option')
    expect(options).toHaveLength(2)
    expect(options[0].hasAttribute('data-recommended')).toBe(true)
    expect(options[0].querySelector('.gui-markup-option-flag')?.textContent).toBe('generative.recommended')
    expect(options[0].querySelector('.gui-markup-option-value')?.textContent).toBe('2999CNY')
    expect(options[0].querySelector('[data-kind="pros"] li')?.textContent).toBe('40h battery')
    expect(options[0].querySelector('[data-kind="cons"] li')?.textContent).toBe('Bulky')
    expect(options[1].querySelector('.gui-markup-option-badge')?.textContent).toBe('Quietest')
  })

  it('shows metric changes with a direction that respects which way is good', () => {
    const root = render('<row><metric label="Battery" value="40" delta="+10h"/><metric label="Price" value="2999" delta="-300" positive="down"/><metric label="Weight" value="250" delta="+20g" positive="down"/></row>')
    const deltas = [...root.querySelectorAll('.gui-markup-metric-delta')]
    expect(deltas.map((delta) => [delta.getAttribute('data-trend'), delta.getAttribute('data-good')])).toEqual([['up', 'true'], ['down', 'true'], ['up', 'false']])
  })

  it('lays out gallery images, opens the viewer and drops broken ones', async () => {
    const { container } = await mount('<gallery title="Looks"><image src="https://img.example.test/a.jpg" alt="A" caption="Alpha" href="https://shop.example.test/a"/><image src="https://img.example.test/b.jpg" alt="B"/><image src="javascript:alert(1)" alt="bad"/></gallery>')
    const grid = container.querySelector('.image-mosaic-grid')!
    expect(grid.getAttribute('data-count')).toBe('2')
    const images = grid.querySelectorAll('img')
    expect(images[0].getAttribute('referrerpolicy')).toBe('no-referrer')
    // A refused image retries through the server, then disappears.
    await act(async () => images[1].dispatchEvent(new Event('error')))
    expect(grid.querySelectorAll('img')[1].getAttribute('src')).toContain('/me/image-proxy?url=https%3A%2F%2Fimg.example.test%2Fb.jpg')
    await act(async () => grid.querySelectorAll('img')[1].dispatchEvent(new Event('error')))
    expect(container.querySelector('.image-mosaic-grid')?.getAttribute('data-count')).toBe('1')
    await act(async () => container.querySelector<HTMLButtonElement>('.image-mosaic-tile')!.click())
    const viewer = document.querySelector('.image-viewer')!
    expect(viewer.textContent).toContain('Alpha')
    expect(viewer.querySelector('a')?.getAttribute('href')).toBe('https://shop.example.test/a')
  })

  it('tracks checklist progress locally', async () => {
    const { container } = await mount('<checklist title="Before buying"><check checked>Pick a use</check><check>Try them on</check></checklist>')
    expect(container.querySelector('.gui-markup-checklist-count')?.textContent).toBe('generative.completed:{"count":1,"total":2}')
    await act(async () => container.querySelectorAll<HTMLInputElement>('.gui-markup-checklist input')[1].click())
    expect(container.querySelector('.gui-markup-checklist-count')?.textContent).toBe('generative.completed:{"count":2,"total":2}')
  })

  it('shows a placeholder while a chart is still streaming instead of text', () => {
    const root = render('<chart kind="bar" title="Usage"><series name="A"><point label="Jan" value={1}', 'streaming', true)
    expect(root.querySelector('.gui-markup-loading')).not.toBeNull()
  })

  it('renders choice cards and alert icons', () => {
    const root = render('<radio-group name="pick" label="Pick" variant="cards"><radio value="a">A</radio><radio value="b">B</radio></radio-group><alert tone="warning" title="Careful">Body</alert>')
    expect(root.querySelector('.gui-markup-radio-group')?.getAttribute('data-variant')).toBe('cards')
    expect(root.querySelector('.gui-markup-alert .gui-markup-alert-icon')).not.toBeNull()
  })
})
