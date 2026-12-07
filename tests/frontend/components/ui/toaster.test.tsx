// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Toaster } from '@/components/ui/toaster'
import { useToastStore } from '@/hooks/use-toast'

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
  useToastStore.setState({ toasts: [] })
})

function toastElement(): HTMLElement {
  const element = document.querySelector<HTMLElement>('li[role="status"], [data-radix-collection-item]')
  if (!element) throw new Error('toast not rendered')
  return element
}

describe('Toaster', () => {
  it('renders its viewport in <body>, outside the app root, so dialogs portalled there cannot cover it', async () => {
    await act(async () => root.render(createElement(Toaster)))
    await act(async () => {
      useToastStore.getState().push({ title: 'Saved', variant: 'success', duration: 0 })
    })
    const viewport = document.querySelector('ol.fixed')
    expect(viewport?.className).toContain('z-[80]')
    expect(container.contains(viewport)).toBe(false)
    expect(viewport?.closest('body')).toBe(document.body)
    expect(viewport?.contains(toastElement())).toBe(true)
    expect(toastElement().className).toContain('!pointer-events-auto')
  })

  it('lays out icon, text and close on one grid row without a tinted icon chip', async () => {
    await act(async () => root.render(createElement(Toaster)))
    await act(async () => {
      useToastStore.getState().push({ title: 'Saved', description: 'All changes are live.', variant: 'success', duration: 0 })
    })

    const toast = toastElement()
    expect(toast.className).toContain('grid-cols-[1rem_minmax(0,1fr)_1.5rem]')
    const icon = toast.querySelector('svg[data-icon="success-solid"]')
    expect(icon).not.toBeNull()
    // The glyph sits in a plain box as tall as the first text line: no fill behind it.
    const iconBox = icon!.parentElement!
    expect(iconBox.className).toContain('h-5')
    expect(iconBox.className).not.toMatch(/\bbg-/)
    expect(toast.textContent).toContain('Saved')
    expect(toast.textContent).toContain('All changes are live.')
    expect(toast.querySelector('button[aria-label="aria.dismiss"]')).not.toBeNull()
  })

  it('promotes a description-only toast to the title line so it stays aligned with the icon', async () => {
    await act(async () => root.render(createElement(Toaster)))
    await act(async () => {
      useToastStore.getState().push({ description: 'Copied to clipboard', variant: 'info', duration: 0 })
    })

    const toast = toastElement()
    const lines = Array.from(toast.querySelectorAll('div.min-w-0 > *')).map((node) => node.textContent)
    expect(lines).toEqual(['Copied to clipboard'])
    expect(toast.querySelector('svg[data-icon="info-solid"]')).not.toBeNull()
  })
})
