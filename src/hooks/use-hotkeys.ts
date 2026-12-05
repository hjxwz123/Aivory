import { useEffect, useRef } from 'react'
import { isMac } from '@/lib/utils'

type Combo = string

interface Handler {
  combo: Combo
  handler: (e: KeyboardEvent) => void
  /** If true, fire even when an input/textarea/contenteditable is focused. */
  whenInputFocused?: boolean
  /** If true, prevent default & stop propagation when the combo fires. */
  preventDefault?: boolean
}

function matches(combo: Combo, e: KeyboardEvent): boolean {
  const parts = combo.toLowerCase().split('+').map((p) => p.trim())
  const wantsMod = parts.includes('mod') || parts.includes('cmd') || parts.includes('ctrl')
  const wantsShift = parts.includes('shift')
  const wantsAlt = parts.includes('alt') || parts.includes('option')
  const key = parts.filter((p) => !['mod', 'cmd', 'ctrl', 'shift', 'alt', 'option', 'meta'].includes(p))[0]
  const modPressed = isMac() ? e.metaKey : e.ctrlKey
  const modOk = wantsMod ? modPressed : !modPressed
  const shiftOk = wantsShift ? e.shiftKey : !e.shiftKey
  const altOk = wantsAlt ? e.altKey : !e.altKey
  const eventKey = (e.key || '').toLowerCase()
  const eventCode = (e.code || '').toLowerCase()
  // On macOS, key values can vary with keyboard layout and modifier state
  // (for example Shift+O may be reported differently by an IME). `code`
  // identifies the physical key and keeps app shortcuts layout-stable.
  const codeForKey = key.length === 1 && /[a-z]/.test(key)
    ? `key${key}`
    : key === '/' ? 'slash' : key === ',' ? 'comma' : ''
  const keyOk = eventKey === key || Boolean(codeForKey && eventCode === codeForKey)
  return modOk && shiftOk && altOk && keyOk
}

function isEditableTarget(t: EventTarget | null): boolean {
  if (!(t instanceof HTMLElement)) return false
  const tag = t.tagName
  return (
    tag === 'INPUT' ||
    tag === 'TEXTAREA' ||
    tag === 'SELECT' ||
    t.isContentEditable
  )
}

/**
 * An enlarged image sits above every other layer, so shortcuts that open a
 * dialog (settings, the command menu) would draw it underneath. While one is
 * shown, only Escape-style shortcuts run.
 */
function imageLightboxOpen(): boolean {
  return typeof document !== 'undefined' && document.querySelector('[data-image-lightbox]') !== null
}

/**
 * Register a set of keyboard shortcuts. Handlers are read from a ref so the
 * effect can stay armed on a stable listener while consumers pass fresh
 * closures every render — no stale-closure bugs.
 */
export function useHotkeys(handlers: Handler[]) {
  const ref = useRef<Handler[]>(handlers)
  ref.current = handlers

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      const lightbox = imageLightboxOpen()
      for (const h of ref.current) {
        if (lightbox && h.combo.toLowerCase() !== 'escape') continue
        if (!h.whenInputFocused && isEditableTarget(e.target)) continue
        if (matches(h.combo, e)) {
          if (h.preventDefault !== false) {
            e.preventDefault()
            e.stopPropagation()
          }
          h.handler(e)
          return
        }
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])
}
