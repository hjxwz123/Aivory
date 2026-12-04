// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { WorkQuestionCard } from '@/components/work/work-question'
import { WorkTimer } from '@/components/work/work-timer'
import { clockDuration, workDuration } from '@/components/work/work-time'
import type { WorkQuestion } from '@/lib/desktop-agent'

vi.mock('react-i18next', async (load) => ({
  ...await load<typeof import('react-i18next')>(),
  useTranslation: () => ({ t: (key: string, options?: Record<string, unknown>) => options ? `${key}:${JSON.stringify(options)}` : key }),
}))

let root: Root
let host: HTMLDivElement
beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.useRealTimers()
})

const click = (element: Element | null) => act(() => { (element as HTMLElement).click() })

const request: WorkQuestion = {
  id: 'q1',
  questions: [
    { question: 'Which framework?', header: 'Framework', multiSelect: false, options: [{ label: 'React', description: 'Popular' }, { label: 'Vue', description: '' }] },
    { question: 'Extras?', header: 'Extras', multiSelect: true, options: [{ label: 'Tests', description: '' }, { label: 'Docs', description: '' }] },
  ],
}

describe('WorkQuestionCard', () => {
  it('pages through questions, picks single and multiple options, and sends the answers', async () => {
    const onAnswer = vi.fn(async () => {})
    act(() => root.render(<TooltipProvider><WorkQuestionCard request={request} onAnswer={onAnswer} /></TooltipProvider>))
    const next = () => host.querySelector('[data-work-question-action="next"]') as HTMLButtonElement
    expect(next().disabled).toBe(true)
    click(host.querySelector('[data-work-question-option="Vue"]'))
    expect(host.querySelector('[role="status"]')?.textContent).toBe('Extras?')
    expect(document.activeElement).toBe(host.querySelector('[role="status"]'))
    expect(onAnswer).not.toHaveBeenCalled()
    click([...host.querySelectorAll('button')].find((button) => button.textContent === 'questions.back')!)
    expect(host.querySelector('[data-work-question-option="Vue"]')?.getAttribute('aria-checked')).toBe('true')
    click(host.querySelector('[data-work-question-option="React"]'))
    expect(host.querySelector('[role="status"]')?.textContent).toBe('Extras?')
    // Number keys pick options too.
    act(() => { host.querySelector('[data-work-question]')!.dispatchEvent(new KeyboardEvent('keydown', { key: '1', bubbles: true })) })
    click(host.querySelector('[data-work-question-option="Docs"]'))
    const text = host.querySelector('textarea') as HTMLTextAreaElement
    act(() => {
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!
      setter.call(text, ' and a README ')
      text.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await act(async () => { (host.querySelector('[data-work-question-action="submit"]') as HTMLButtonElement).click() })
    expect(onAnswer).toHaveBeenCalledWith('q1', [{ selected: ['React'] }, { selected: ['Tests', 'Docs'], text: 'and a README' }])
  })

  it('submits a lone single-choice question immediately and blocks another selection while sending', async () => {
    let finish!: () => void
    const onAnswer = vi.fn(() => new Promise<void>((resolve) => { finish = resolve }))
    act(() => root.render(<WorkQuestionCard request={{ ...request, questions: [request.questions[0]] }} onAnswer={onAnswer} />))
    const option = host.querySelector<HTMLButtonElement>('[data-work-question-option="Vue"]')!
    act(() => {
      option.focus()
      option.dispatchEvent(new KeyboardEvent('keydown', { key: '2', bubbles: true }))
    })
    expect(onAnswer).toHaveBeenCalledExactlyOnceWith('q1', [{ selected: ['Vue'] }])
    expect(option.disabled).toBe(true)
    click(option)
    expect(onAnswer).toHaveBeenCalledOnce()
    await act(async () => finish())
  })

  it('lets the user review the last single-choice answer before submitting a set', async () => {
    const onAnswer = vi.fn(async () => {})
    const questions = [request.questions[0], { ...request.questions[1], multiSelect: false }]
    act(() => root.render(<WorkQuestionCard request={{ ...request, questions }} onAnswer={onAnswer} />))
    click(host.querySelector('[data-work-question-option="React"]'))
    click(host.querySelector('[data-work-question-option="Docs"]'))
    expect(onAnswer).not.toHaveBeenCalled()
    click([...host.querySelectorAll('button')].find((button) => button.textContent === 'questions.back')!)
    click(host.querySelector('[data-work-question-option="Vue"]'))
    expect(host.querySelector('[data-work-question-option="Docs"]')?.getAttribute('aria-checked')).toBe('true')
    await act(async () => (host.querySelector('[data-work-question-action="submit"]') as HTMLButtonElement).click())
    expect(onAnswer).toHaveBeenCalledExactlyOnceWith('q1', [{ selected: ['Vue'] }, { selected: ['Docs'] }])
  })

  it('can be skipped, which lets the agent continue on its own', async () => {
    const onAnswer = vi.fn(async () => {})
    act(() => root.render(<TooltipProvider><WorkQuestionCard request={request} onAnswer={onAnswer} /></TooltipProvider>))
    await act(async () => { (host.querySelector('[data-work-question-action="skip"]') as HTMLButtonElement).click() })
    expect(onAnswer).toHaveBeenCalledWith('q1', null)
  })
})

describe('work timer', () => {
  it('formats a ticking clock and a total at rest', () => {
    expect(clockDuration(42_000)).toBe('0:42')
    expect(clockDuration(725_000)).toBe('12:05')
    expect(clockDuration(3_729_000)).toBe('1:02:09')
    const t = ((key: string, options: Record<string, number>) => `${key}:${Object.values(options).join(',')}`) as never
    expect(workDuration(t, 9_400)).toBe('timer.seconds:9')
    expect(workDuration(t, 192_000)).toBe('timer.minutes:3,12')
    expect(workDuration(t, 3_900_000)).toBe('timer.hours:1,5')
  })

  it('ticks live while running and shows the total when idle', () => {
    vi.useFakeTimers()
    vi.setSystemTime(100_000)
    act(() => root.render(<TooltipProvider><WorkTimer workMs={60_000} runStartedAt={90_000} /></TooltipProvider>))
    const timer = () => host.querySelector('[data-work-timer]')
    expect(timer()?.getAttribute('data-work-timer')).toBe('running')
    expect(timer()?.textContent).toBe('1:10')
    act(() => { vi.advanceTimersByTime(5_000) })
    expect(timer()?.textContent).toBe('1:15')
    act(() => root.render(<TooltipProvider><WorkTimer workMs={75_000} runStartedAt={null} /></TooltipProvider>))
    expect(timer()?.getAttribute('data-work-timer')).toBe('idle')
    expect(timer()?.textContent).toContain('timer.minutes')
    act(() => root.render(<TooltipProvider><WorkTimer workMs={0} runStartedAt={null} /></TooltipProvider>))
    expect(timer()).toBeNull()
  })
})
