import { createElement, useId, type ReactNode } from 'react'
import { markupAttribute, type MarkupElement, type MarkupNode, type MarkupValue } from '@/lib/generative-markup'
import { markupSVGAttribute, markupSVGTags } from '@/lib/generative-svg'

// Avoid enlarging diagram labels to fill a wide reply. Very tall drawings
// can grow vertically once shrinking further would make the text unreadable.
function diagramWidth(viewBox: unknown, requested: unknown) {
  const fallback = requested ?? '100%'
  if (typeof viewBox !== 'string') return fallback
  const values = viewBox.trim().split(/[\s,]+/).map(Number)
  const [, , width, height] = values
  if (values.length !== 4 || !values.every(Number.isFinite) || width <= 0 || height <= 0) return fallback
  const preferred = Math.min(width * 1.25, Math.max(320, 540 * width / height))
  if (fallback === '100%' || fallback === 'auto') return preferred
  const pixels = Number(String(fallback).replace(/px$/, ''))
  return pixels > preferred ? preferred : fallback
}

export function GenerativeSVG({ node, state, text }: { node: MarkupElement; state: Record<string, MarkupValue>; text: (value: string) => string }) {
  const prefix = `gui-svg-${useId().replace(/[^\w-]/g, '')}-`
  function render(element: MarkupElement, key: string, root = false): ReactNode {
    const tag = markupSVGTags.get(element.tag)
    if (!tag) return null
    const props: Record<string, unknown> = { key }
    for (const name of Object.keys(element.attrs)) {
      const attr = markupSVGAttribute(name, markupAttribute(element, name, state), prefix, element.tag)
      if (attr) props[attr[0]] = attr[1]
    }
    if (root) {
      props.xmlns = 'http://www.w3.org/2000/svg'
      props.className = 'gui-markup-svg'
      props.width = diagramWidth(props.viewBox, props.width)
      props.fill ??= 'currentColor'
      if (!props.viewBox) props.height ??= 180
      props.role ??= props['aria-hidden'] === 'true' ? undefined : 'img'
    }
    if (element.tag === 'image') props.referrerPolicy = 'no-referrer'
    const isText = ['text', 'tspan', 'textpath', 'title', 'desc'].includes(element.tag)
    const children = element.children.map((child: MarkupNode, i) => typeof child === 'string'
      ? isText ? text(child) : null
      : render(child, `${key}-${i}`))
    return createElement(tag, props, children)
  }
  return render(node, 'svg', true)
}
