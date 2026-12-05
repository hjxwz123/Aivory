import { afterAll } from 'vitest'
import type {} from 'vitest/jsdom'

if (typeof jsdom !== 'undefined') {
  // Node can expose its own localStorage global. Use the test document's storage.
  const originalStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    writable: true,
    value: jsdom.window.localStorage,
  })
  afterAll(() => {
    if (originalStorage) Object.defineProperty(globalThis, 'localStorage', originalStorage)
    else Reflect.deleteProperty(globalThis, 'localStorage')
  })

  if (typeof window.matchMedia !== 'function') {
    window.matchMedia = (media) => Object.assign(new window.EventTarget(), {
      media,
      matches: false,
      onchange: null,
      addListener() {},
      removeListener() {},
    })
  }

  if (typeof window.HTMLElement.prototype.scrollIntoView !== 'function') {
    Object.defineProperty(window.HTMLElement.prototype, 'scrollIntoView', {
      configurable: true,
      writable: true,
      value() {},
    })
  }
}
