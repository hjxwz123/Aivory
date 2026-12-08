// @vitest-environment jsdom
import {act, createElement} from 'react'
import {createRoot, type Root} from 'react-dom/client'
import {afterEach, beforeEach, expect, it, vi} from 'vitest'
import {UserMessageContent} from '@/components/chat/user-message-content'

vi.mock('react-i18next', () => ({useTranslation: () => ({t: (key: string) => key})}))
let container: HTMLDivElement
let root: Root
let height = 1200

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  height = 1200
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(() => height)
  // A parent entrance transform can make the painted rectangle much shorter.
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({height: 120} as DOMRect)
  vi.stubGlobal('getComputedStyle', () => ({lineHeight: '24px', getPropertyValue: () => '6'}))
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})
const render = (text: string) => act(() => root.render(createElement(UserMessageContent, {text, children: text})))
const viewport = () => container.querySelector<HTMLElement>('[data-user-message-viewport]')!

it('folds long content using layout height even during a scaled route transition', () => {
  render('A long first question')
  expect(viewport().dataset.collapsed).toBe('true')
  expect(viewport().style.getPropertyValue('--user-message-full-height')).toBe('1200px')
  const toggle = container.querySelector<HTMLButtonElement>('button')!
  act(() => toggle.click())
  expect(toggle.getAttribute('aria-expanded')).toBe('true')
  expect(viewport().dataset.collapsed).toBe('false')
  act(() => toggle.click())
  expect(viewport().dataset.collapsed).toBe('true')
})

it('discards an expanded height when the message is replaced by a short question', () => {
  render('Long question')
  act(() => container.querySelector<HTMLButtonElement>('button')!.click())
  height = 48
  render('Short question')
  expect(container.querySelector('button')).toBeNull()
  expect(viewport().dataset.collapsed).toBe('false')
  expect(viewport().style.getPropertyValue('--user-message-full-height')).toBe('')
})
