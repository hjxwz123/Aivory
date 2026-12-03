/**
 * Continuous-curvature corners for every rounded element.
 *
 * A circular border-radius meets the straight edge with a jump in curvature,
 * which reads as a visible "kink". `corner-shape: squircle` (a superellipse
 * with exponent 4) has zero curvature where it meets the edge, so the outline
 * is curvature-continuous like iOS / Figma smoothed corners.
 *
 * For every rule that sets a border radius this plugin adds, behind
 * `@supports (corner-shape: squircle)`:
 *   - `corner-shape: squircle` and the radius scaled by SCALE. A squircle of
 *     the same radius looks tighter than a circle; 1.5× starts the curve about
 *     where an iOS continuous corner starts and cuts the diagonal by a similar
 *     depth, so the UI keeps its softness.
 *   - `corner-shape: round` for circles and pills (percentages, 999px+,
 *     `infinity`, --radius-full), which must keep true round ends even when
 *     another rule on the same element asked for a squircle.
 * Browsers without corner-shape keep the original radius untouched.
 */

export const SCALE = 1.5
const SUPPORTS = '(corner-shape: squircle)'
const RADIUS_PROPERTY = /^border(?:-(?:top|bottom)-(?:left|right)|-(?:start|end)-(?:start|end))?-radius$/i
const ZERO = /^-?0(?:\.0+)?(?:px|rem|em)?$/i
// Exponents matter: Lightning CSS (Tailwind's production optimizer) rewrites
// `rounded-full`'s calc(infinity * 1px) to 3.40282e38px.
const LENGTH = /^(-?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)(px|rem|em)$/i
const RESET = /^(?:initial|unset|revert|revert-layer|none)$/i

/** Split a radius value into top-level tokens, keeping functions whole. */
function tokens(value) {
  const out = []
  let depth = 0
  let current = ''
  for (const char of value.trim()) {
    if (char === '(') depth++
    if (char === ')') depth--
    if (depth === 0 && (char === ' ' || char === '\t' || char === '\n' || char === '/')) {
      if (current) out.push(current)
      if (char === '/') out.push('/')
      current = ''
      continue
    }
    current += char
  }
  if (current) out.push(current)
  return out
}

/** 'skip' | 'inherit' | 'round' | 'scale' */
export function classifyRadius(value) {
  const text = value.trim()
  if (/^inherit$/i.test(text)) return 'inherit'
  if (RESET.test(text)) return 'skip'
  const parts = tokens(text).filter((part) => part !== '/')
  if (parts.length === 0 || parts.every((part) => ZERO.test(part))) return 'skip'
  for (const part of parts) {
    if (part.includes('%') || /infinity/i.test(part) || /--radius-full\b/.test(part)) return 'round'
    const length = LENGTH.exec(part)
    if (length && length[2].toLowerCase() === 'px' && Number(length[1]) >= 999) return 'round'
    if (length && length[2].toLowerCase() !== 'px' && Number(length[1]) >= 62) return 'round'
  }
  return 'scale'
}

const trim = (number) => String(Math.round(number * 1000) / 1000)

export function scaleRadius(value, scale = SCALE) {
  return tokens(value)
    .map((part) => {
      if (part === '/' || ZERO.test(part)) return part
      const length = LENGTH.exec(part)
      if (length) return trim(Number(length[1]) * scale) + length[2]
      return `calc(${part} * ${scale})`
    })
    .join(' ')
    .replace(/ \/ /g, ' / ')
}

/** Keyframes cannot hold @supports; corner-shape rules are already handled. */
function excluded(node) {
  for (let parent = node; parent; parent = parent.parent) {
    if (parent.type !== 'atrule') continue
    if (/keyframes$/i.test(parent.name)) return true
    if (parent.name.toLowerCase() === 'supports' && /corner-shape/i.test(parent.params)) return true
  }
  return false
}

function hasRuleAncestor(node) {
  for (let parent = node.parent; parent; parent = parent.parent) {
    if (parent.type === 'rule') return true
  }
  return false
}

export default function continuousCorners(options = {}) {
  const scale = options.scale ?? SCALE
  return {
    postcssPlugin: 'aivory-continuous-corners',
    prepare() {
      const seen = new WeakSet()
      return {
        Declaration(decl, { postcss }) {
          const container = decl.parent
          if (!container || seen.has(container) || !RADIUS_PROPERTY.test(decl.prop)) return
          if (container.type !== 'rule' && !(container.type === 'atrule' && hasRuleAncestor(container))) return
          seen.add(container)
          if (excluded(container)) return

          const radii = []
          container.each((node) => {
            if (node.type === 'decl' && RADIUS_PROPERTY.test(node.prop)) radii.push(node)
          })
          const kinds = radii.map((node) => classifyRadius(node.value))
          let shape
          if (kinds.includes('round')) shape = 'round'
          else if (kinds.includes('scale')) shape = 'squircle'
          else if (kinds.every((kind) => kind === 'inherit')) shape = 'inherit'
          else return

          const important = radii.some((node) => node.important)
          const declarations = [{ prop: 'corner-shape', value: shape, important }]
          if (shape === 'squircle') {
            radii.forEach((node, index) => {
              if (kinds[index] === 'scale') {
                declarations.push({ prop: node.prop, value: scaleRadius(node.value, scale), important: node.important })
              }
            })
          }

          const supports = postcss.atRule({ name: 'supports', params: SUPPORTS })
          const last = radii[radii.length - 1]
          if (container.type === 'rule' && !hasRuleAncestor(container)) {
            // Flat stylesheet: a sibling rule right after the original keeps
            // cascade order without relying on CSS nesting.
            const clone = postcss.rule({ selector: container.selector })
            declarations.forEach((declaration) => clone.append(declaration))
            supports.append(clone)
            supports.raws.before = '\n'
            container.after(supports)
          } else {
            // Already nested (e.g. Tailwind variants): nest beside the radius.
            declarations.forEach((declaration) => supports.append(declaration))
            last.after(supports)
          }
        },
      }
    },
  }
}
continuousCorners.postcss = true
