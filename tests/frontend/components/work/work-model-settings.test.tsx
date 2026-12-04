// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { QuietSurfaceContext } from '@/contexts/quiet-surface'
import WorkModelSettings from '@/components/work/work-model-settings'
import { useWork } from '@/store/work'

vi.mock('react-i18next', async (load) => ({
  ...await load<typeof import('react-i18next')>(),
  useTranslation: () => ({ t: (key: string) => key }),
}))
vi.mock('@/i18n/work-resources', () => ({}))

it('keeps the add-provider action beside the section heading and opens its form above saved providers', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }))
  const previous = useWork.getState().customProviders
  useWork.setState({
    customProviders: [{
      id: 'existing', name: 'Existing provider', baseUrl: 'https://provider.example/v1', api: 'openai-completions',
      models: [{ id: 'example' }], hasKey: true,
    }],
  })
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)

  try {
    await act(async () => root.render(<QuietSurfaceContext.Provider value><WorkModelSettings /></QuietSurfaceContext.Provider>))
    expect(container.querySelector('[data-work-account-models]')).not.toBeNull()
    expect(container.textContent).not.toContain('account.title')
    expect(container.textContent).not.toContain('account.lead')
    const section = container.querySelector('[aria-labelledby="work-settings-custom"]')!
    const add = [...section.querySelectorAll('button')].find((button) => button.textContent === 'settings.add')!
    expect(section.firstElementChild?.contains(add)).toBe(true)
    expect(section.querySelector('form')).toBeNull()
    await act(async () => add.click())
    const form = section.querySelector('form')!
    const providers = section.querySelector('ul')!
    expect(form.compareDocumentPosition(providers) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(document.activeElement?.id).toBe('work-custom-id')
    expect(providers.textContent).toContain('Existing provider')
    expect(add.disabled).toBe(true)
  } finally {
    await act(async () => root.unmount())
    container.remove()
    useWork.setState({ customProviders: previous })
    vi.unstubAllGlobals()
  }
})
