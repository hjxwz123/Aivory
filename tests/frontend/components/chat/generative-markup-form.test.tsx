// @vitest-environment jsdom
import { act, createElement, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { parseUIMarkup } from '@/lib/generative-markup'
import { GenerativeMarkup } from '@/components/chat/generative-markup'
import { GenerativeReplyProvider } from '@/components/chat/generative-reply'

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => ({ 'generative.formEmpty': '未填写', 'generative.formIntro': '以下是我填写的表单：', 'generative.formYes': '是', 'generative.formNo': '否' })[key] ?? key, i18n: { resolvedLanguage: 'zh' } }),
}))
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const hosts: HTMLElement[] = []
afterEach(() => { hosts.splice(0).forEach(host => host.remove()) })

function setValue(control: HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement, value: string) {
  Object.getOwnPropertyDescriptor(Object.getPrototypeOf(control), 'value')!.set!.call(control, value)
  control.dispatchEvent(new Event(control.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }))
}

async function submit(source: string, fill: (host: HTMLElement) => void = () => {}) {
  const sent: string[] = []
  const host = document.createElement('div')
  document.body.append(host); hosts.push(host)
  const root = createRoot(host)
  const tree: ReactNode = createElement(GenerativeReplyProvider, {
    messageId: 'm', status: 'ready',
    onReply: async (_: string, text: string) => { sent.push(text); return true },
  }, createElement(GenerativeMarkup, { document: parseUIMarkup(source)!, live: false, renderBlock: () => null }))
  await act(async () => root.render(tree))
  await act(async () => fill(host))
  await act(async () => host.querySelector('form')!.requestSubmit())
  await act(async () => root.unmount())
  return sent
}

describe('generated form answers', () => {
  it('lists every field, marks blanks and sends choices by their labels', async () => {
    const sent = await submit(`<form title="偏好">
      <input name="city" label="城市" />
      <select name="pace" label="节奏"><option value="slow">慢</option></select>
      <radio-group name="kind" label="类型"><radio value="food" label="美食"/><radio value="night">夜市</radio></radio-group>
      <checkbox name="flexible" label="可调整"/>
      <slider name="days" label="天数" min={2} max={9}/>
      <rating name="score" label="评分"/>
      <state name="hidden" value="x"/>
      <button type="submit">发送</button>
    </form>`, host => {
      setValue(host.querySelector('input[name=city]')!, '台北')
      ;(host.querySelector('input[type=radio][value=food]') as HTMLInputElement).click()
    })
    expect(sent).toEqual(['以下是我填写的表单：\n偏好\n\n1. 城市\n台北\n\n2. 节奏\n未填写\n\n3. 类型\n美食\n\n4. 可调整\n否\n\n5. 天数\n2\n\n6. 评分\n未填写'])
  })

  it('fills blank prompt variables and keeps fields the prompt leaves out', async () => {
    const source = `<form prompt="Plan a trip to {{destination}}. Budget: {{budget}} USD.">
      <input name="destination" label="Destination" />
      <input type="number" name="budget" label="Budget" />
      <textarea name="notes" label="Other requirements"></textarea>
      <button type="submit">Plan</button>
    </form>`
    expect(await submit(source, host => setValue(host.querySelector('input[name=destination]')!, 'Tokyo')))
      .toEqual(['Plan a trip to Tokyo. Budget: 未填写 USD.'])
    expect(await submit(source, host => {
      setValue(host.querySelector('input[name=destination]')!, 'Tokyo')
      setValue(host.querySelector('textarea')!, 'Vegetarian food')
    })).toEqual(['Plan a trip to Tokyo. Budget: 未填写 USD.\n\n1. Other requirements\nVegetarian food'])
  })

  it('labels controls from their field wrapper and sends standalone radios by label', async () => {
    const sent = await submit(`<form>
      <field label="尺寸"><radio name="size" value="s" label="小"/><radio name="size" value="l" label="大"/></field>
      <field label="目的地"><input name="place" /></field>
      <button type="submit">发送</button>
    </form>`, host => (host.querySelectorAll('input[type=radio]')[1] as HTMLInputElement).click())
    expect(sent).toEqual(['以下是我填写的表单：\n\n1. 尺寸\n大\n\n2. 目的地\n未填写'])
  })
})
