// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useWorkConnectivityCheck, WORK_CONNECTIVITY_INTERVAL_MS } from '@/hooks/use-work-connectivity-check'

function Probe({ enabled }: { enabled: boolean }) {
  useWorkConnectivityCheck(enabled)
  return null
}

let root: Root
let fetchMock: ReturnType<typeof vi.fn>
let visibility: DocumentVisibilityState
const render = (enabled: boolean) => act(() => root.render(createElement(Probe, { enabled })))

describe('desktop work mode connectivity check', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    fetchMock = vi.fn(() => Promise.resolve(new Response('{"ok":true}')))
    vi.stubGlobal('fetch', fetchMock)
    visibility = 'visible'
    vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => visibility)
    root = createRoot(document.createElement('div'))
  })
  afterEach(() => {
    act(() => root.unmount())
    vi.useRealTimers()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('asks the server at a steady pace, even after failures', async () => {
    fetchMock.mockImplementationOnce(() => Promise.reject(new TypeError('Failed to fetch')))
    render(true)
    expect(fetchMock).not.toHaveBeenCalled()
    for (let tick = 1; tick <= 3; tick++) {
      await act(async () => { await vi.advanceTimersByTimeAsync(WORK_CONNECTIVITY_INTERVAL_MS) })
      expect(fetchMock).toHaveBeenCalledTimes(tick)
    }
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(url).toMatch(/\/api\/health$/)
    expect(init).toMatchObject({ cache: 'no-store', credentials: 'omit' })
  })

  it('never stacks requests or abandons a slow one, and pauses while hidden', async () => {
    let settle: (() => void) | undefined
    let signal: AbortSignal | undefined
    fetchMock.mockImplementationOnce((_url: string, init: RequestInit) => new Promise<Response>((resolve) => {
      settle = () => resolve(new Response('{}'))
      signal = init.signal ?? undefined
    }))
    render(true)
    await act(async () => { await vi.advanceTimersByTimeAsync(WORK_CONNECTIVITY_INTERVAL_MS * 4) })
    // A stalled request is left to fail on its own, so the shell sees it.
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(signal?.aborted).toBe(false)
    await act(async () => { settle?.() })
    visibility = 'hidden'
    await act(async () => { await vi.advanceTimersByTimeAsync(WORK_CONNECTIVITY_INTERVAL_MS * 2) })
    expect(fetchMock).toHaveBeenCalledTimes(1)
    // Coming back checks at once.
    visibility = 'visible'
    act(() => { document.dispatchEvent(new Event('visibilitychange')) })
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('does nothing when off, and stops when switched off', async () => {
    render(false)
    await act(async () => { await vi.advanceTimersByTimeAsync(WORK_CONNECTIVITY_INTERVAL_MS * 3) })
    expect(fetchMock).not.toHaveBeenCalled()
    render(true)
    await act(async () => { await vi.advanceTimersByTimeAsync(WORK_CONNECTIVITY_INTERVAL_MS) })
    expect(fetchMock).toHaveBeenCalledTimes(1)
    render(false)
    await act(async () => { await vi.advanceTimersByTimeAsync(WORK_CONNECTIVITY_INTERVAL_MS * 3) })
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })
})
