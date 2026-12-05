import type { WorkPreviewBounds } from '@/lib/work-preview'

// Keeps a native preview page over its placeholder (after pi-webapp, MIT).
// The page is drawn above the app, so it steps aside whenever the placeholder
// is hidden, covered by a dialog or menu, or off screen.

/** Modal layers dim the whole window; the page hides behind any of them. */
const MODALS = '[role="dialog"][aria-modal="true"], dialog[open]'
/** Menus, lists and popovers hide the page only where they overlap it. */
const FLOATING = '[role="menu"], [role="listbox"], [data-radix-popper-content-wrapper], [data-sonner-toast]'
const HIDDEN = '[hidden], [aria-hidden="true"], [inert]'

function shown(layer: Element) {
  return !layer.closest(HIDDEN) && layer.getClientRects().length > 0 && getComputedStyle(layer).visibility === 'visible'
}

function boundsOf(anchor: HTMLElement): WorkPreviewBounds | null {
  if (document.visibilityState === 'hidden' || !anchor.isConnected || anchor.closest(HIDDEN)
    || getComputedStyle(anchor).visibility !== 'visible') return null
  for (const layer of Array.from(document.querySelectorAll(MODALS))) {
    if (!layer.contains(anchor) && shown(layer)) return null
  }
  const rect = anchor.getBoundingClientRect()
  for (const layer of Array.from(document.querySelectorAll(FLOATING))) {
    if (layer.contains(anchor) || !shown(layer)) continue
    const other = layer.getBoundingClientRect()
    if (other.right > rect.left && other.left < rect.right && other.bottom > rect.top && other.top < rect.bottom) return null
  }
  const visual = window.visualViewport
  const left = visual?.offsetLeft ?? 0
  const top = visual?.offsetTop ?? 0
  const x = Math.ceil(Math.max(rect.left, left))
  const y = Math.ceil(Math.max(rect.top, top))
  const right = Math.floor(Math.min(rect.right, left + (visual?.width ?? document.documentElement.clientWidth)))
  const bottom = Math.floor(Math.min(rect.bottom, top + (visual?.height ?? document.documentElement.clientHeight)))
  if (right <= x || bottom <= y) return null
  // Anything else drawn over the middle of the placeholder wins.
  const middle = document.elementFromPoint((x + right) / 2, (y + bottom) / 2)
  if (middle && !anchor.contains(middle)) return null
  return { x, y, width: right - x, height: bottom - y }
}

/** Reports the placeholder's bounds (null when the page must hide) until the returned cleanup runs. */
export function watchPreviewLayout(anchor: HTMLElement, send: (bounds: WorkPreviewBounds | null) => void): () => void {
  let frame = 0
  let previous: WorkPreviewBounds | null | undefined
  const publish = (next: WorkPreviewBounds | null) => {
    if (previous === next || (previous && next && previous.x === next.x && previous.y === next.y
      && previous.width === next.width && previous.height === next.height)) return
    previous = next
    send(next)
  }
  const ancestors: HTMLElement[] = []
  for (let node: HTMLElement | null = anchor; node; node = node.parentElement) ancestors.push(node)
  const schedule = () => { if (!frame) frame = requestAnimationFrame(measure) }
  function measure() {
    frame = 0
    publish(boundsOf(anchor))
    // The panel slides and resizes with CSS transitions; follow them.
    if (document.visibilityState !== 'hidden' && ancestors.some((node) =>
      node.getAnimations?.().some((animation) => animation.playState === 'running'))) schedule()
  }
  const resize = new ResizeObserver(schedule)
  for (const node of ancestors) resize.observe(node)
  const intersection = typeof IntersectionObserver === 'undefined' ? null : new IntersectionObserver(schedule)
  intersection?.observe(anchor)
  const mutations = new MutationObserver(schedule)
  mutations.observe(document.body, {
    subtree: true, childList: true, attributes: true,
    attributeFilter: ['role', 'aria-modal', 'aria-hidden', 'hidden', 'inert', 'open', 'style', 'class', 'data-state'],
  })
  const events = new AbortController()
  const options = { signal: events.signal }
  window.addEventListener('resize', schedule, options)
  window.addEventListener('scroll', schedule, { ...options, capture: true, passive: true })
  document.addEventListener('visibilitychange', schedule, options)
  document.addEventListener('transitionrun', schedule, options)
  document.addEventListener('animationstart', schedule, options)
  window.visualViewport?.addEventListener('resize', schedule, options)
  schedule()
  return () => {
    events.abort()
    cancelAnimationFrame(frame)
    resize.disconnect()
    intersection?.disconnect()
    mutations.disconnect()
    publish(null)
  }
}
