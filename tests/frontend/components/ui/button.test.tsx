// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Button } from '@/components/ui/button'

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}))

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

const render = (props: Parameters<typeof Button>[0]) => act(async () => {
  root.render(createElement(Button, props, createElement('svg', { 'data-icon': 'x' })))
})
const spinner = () => container.querySelector('button > span[aria-hidden]')

describe('Button loading', () => {
  it('swaps an icon button’s icon for a spinner that cannot shrink into an oval', async () => {
    for (const size of ['icon', 'icon-sm', 'icon-lg'] as const) {
      await render({ size, loading: true, 'aria-label': 'Remove' })
      expect(spinner()?.className).toContain('shrink-0')
      expect(spinner()?.className).toContain('rounded-full')
      expect(container.querySelector('svg[data-icon="x"]')).toBeNull()
      expect(container.querySelector('button')?.getAttribute('aria-busy')).toBe('true')
    }
    await render({ size: 'icon-sm', loading: false, 'aria-label': 'Remove' })
    expect(spinner()).toBeNull()
    expect(container.querySelector('svg[data-icon="x"]')).not.toBeNull()
  })

  it('keeps the label beside the spinner on text buttons', async () => {
    await render({ size: 'sm', loading: true })
    expect(spinner()?.className).toContain('shrink-0')
    expect(container.querySelector('svg[data-icon="x"]')).not.toBeNull()
  })
})
