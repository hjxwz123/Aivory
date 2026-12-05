// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useHotkeys } from '@/hooks/use-hotkeys'

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})
afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  document.querySelector('[data-image-lightbox]')?.remove()
  vi.unstubAllGlobals()
})

describe('useHotkeys', () => {
  it('ignores shortcuts that open other layers while an image is enlarged, but still lets Escape through', async () => {
    const settings = vi.fn()
    const escape = vi.fn()
    function Harness() {
      useHotkeys([
        { combo: 'mod+/', handler: settings },
        { combo: 'escape', whenInputFocused: true, handler: escape, preventDefault: false },
      ])
      return null
    }
    await act(async () => root.render(<Harness />))
    const press = (init: KeyboardEventInit) => window.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, ...init }))
    press({ key: '/', code: 'Slash', ctrlKey: true, metaKey: true })
    expect(settings).toHaveBeenCalledTimes(1)

    const lightbox = document.createElement('div')
    lightbox.setAttribute('data-image-lightbox', '')
    document.body.append(lightbox)
    press({ key: '/', code: 'Slash', ctrlKey: true, metaKey: true })
    expect(settings).toHaveBeenCalledTimes(1)
    press({ key: 'Escape' })
    expect(escape).toHaveBeenCalledTimes(1)

    lightbox.remove()
    press({ key: '/', code: 'Slash', ctrlKey: true, metaKey: true })
    expect(settings).toHaveBeenCalledTimes(2)
  })
})
