import { boundedResource } from './conversation-capture'
import { buildInlineHTML, inlineHTMLSnapshot, inlineHTMLTheme, INLINE_SNAPSHOT_HEIGHT, INLINE_SNAPSHOT_WIDTH } from './inline-html-document'
import { uid } from './utils'

/** Run a fresh, isolated copy at the export width, never reading the live conversation frame. */
async function captureInlineHTML(code: string, width: number, signal?: AbortSignal): Promise<HTMLImageElement> {
  const channel = uid('share-html')
  const frame = document.createElement('iframe')
  frame.setAttribute('sandbox', 'allow-scripts')
  frame.referrerPolicy = 'no-referrer'
  frame.inert = true
  frame.setAttribute('aria-hidden', 'true')
  frame.style.cssText = `position:fixed;top:0;left:0;width:${width}px;height:120px;opacity:0;pointer-events:none;border:0`
  frame.srcdoc = buildInlineHTML(code, channel, inlineHTMLTheme(), 'image')
  const listeners = new AbortController()
  try {
    const pixels = await boundedResource(() => new Promise<ImageData>((resolve, reject) => {
      window.addEventListener('message', event => {
        if (event.source !== frame.contentWindow || event.data?.channel !== channel) return
        const result = event.data.pixels
        if (result instanceof ImageData && result.width <= INLINE_SNAPSHOT_WIDTH && result.height <= INLINE_SNAPSHOT_HEIGHT) resolve(result)
        else reject(new Error('Could not render interactive response'))
      }, { signal: listeners.signal })
      document.body.append(frame)
    }), signal)
    const canvas = document.createElement('canvas')
    canvas.width = pixels.width
    canvas.height = pixels.height
    const context = canvas.getContext('2d')
    if (!context) throw new Error('Could not create image canvas')
    context.putImageData(pixels, 0, 0)
    const image = new Image()
    image.width = width
    image.src = canvas.toDataURL()
    canvas.height = 0
    return image
  } finally {
    listeners.abort()
    frame.remove()
  }
}

export async function embedInlineHTMLImages(root: HTMLElement, blocks: string[], signal?: AbortSignal) {
  // Keep only one sandbox and its pixel buffers alive at a time.
  for (const placeholder of root.querySelectorAll<HTMLElement>('[data-export-html]')) {
    signal?.throwIfAborted()
    const code = blocks[Number(placeholder.dataset.exportHtml)]
    delete placeholder.dataset.exportHtml
    if (!code?.trim() || inlineHTMLSnapshot(code) === null) continue
    try {
      placeholder.replaceWith(await captureInlineHTML(code, placeholder.clientWidth, signal))
    } catch (error) {
      // Keep the localized fallback for an invalid or timed-out response.
      if (signal?.aborted) throw error
    }
  }
}
