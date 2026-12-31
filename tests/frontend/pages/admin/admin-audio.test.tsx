// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, expect, it, vi } from 'vitest'
import AdminAudio from '@/pages/admin/AdminAudio'

const { settings, updateSettings } = vi.hoisted(() => ({ settings: vi.fn(), updateSettings: vi.fn() }))
vi.mock('@/api', () => ({ adminApi: { settings, updateSettings }, ApiError: class extends Error {} }))
vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { resolvedLanguage: 'en' } }),
}))
vi.mock('@/hooks/use-toast', () => ({ toast: { success: vi.fn(), error: vi.fn() } }))

afterEach(() => {
  vi.unstubAllGlobals()
})

it('places shared pricing last and previews the saved per-second rate for both inputs', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }))
  const config = {
    audio_transcribe_price_per_second: 0.01, credits_per_usd: 100,
    recording_enabled: true, recording_model: 'volc.seedasr.auc',
    recording_public_url: 'https://chat.example.com', recording_volc_api_key: '••••••',
  }
  settings.mockResolvedValue(config)
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  try {
    await act(async () => root.render(<MemoryRouter><AdminAudio /></MemoryRouter>))
    expect(Array.from(container.querySelectorAll('h2'), (el) => el.id)).toEqual([
      'audio-microphone', 'audio-recordings', 'audio-billing',
    ])
    const amounts = () => Array.from(container.querySelectorAll('output'), (el) => el.textContent)
    expect(amounts()).toEqual(['60', '3,600'])
    const rate = container.querySelector<HTMLInputElement>('#a-price')!
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(rate, '0.015')
      rate.dispatchEvent(new Event('input', { bubbles: true }))
    })
    expect(amounts()).toEqual(['90', '5,400'])
    await act(async () => container.querySelector<HTMLButtonElement>('.settings-actions button')!.click())
    expect(updateSettings).toHaveBeenCalledWith(expect.objectContaining({
      audio_transcribe_price_per_second: 0.015, recording_enabled: true, recording_volc_api_key: '••••••',
    }))
    expect(updateSettings.mock.calls[0][0]).not.toHaveProperty('credits_per_usd')
  } finally {
    act(() => root.unmount())
    container.remove()
  }
})
