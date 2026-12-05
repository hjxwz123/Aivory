import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { PanelFallback } from '@/components/ui/panel-fallback'

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (_key: string, options?: { defaultValue?: string }) => options?.defaultValue ?? _key,
  }),
}))

describe('PanelFallback', () => {
  it('shows an accessible spinner for panel and fill scopes', () => {
    const panel = renderToStaticMarkup(createElement(PanelFallback))
    const fill = renderToStaticMarkup(createElement(PanelFallback, { scope: 'fill' }))

    for (const html of [panel, fill]) {
      expect(html).toContain('role="status"')
      expect(html).toContain('aria-live="polite"')
      expect(html).toContain('aria-busy="true"')
      expect(html).toContain('spin_900ms_linear_infinite')
      expect(html).toContain('Loading')
    }
    expect(panel).toContain('min-h-48')
    expect(fill).toContain('h-full')
  })

  it('announces loading on the full-screen startup view', () => {
    const screen = renderToStaticMarkup(createElement(PanelFallback, { scope: 'screen' }))

    expect(screen).toContain('data-startup-screen="react"')
    expect(screen).toContain('role="status"')
    expect(screen).toContain('aria-live="polite"')
    expect(screen).toContain('aria-busy="true"')
    expect(screen).toContain('aria-label="startup.loading"')
  })
})
