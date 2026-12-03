import postcss from 'postcss'
import { describe, expect, it } from 'vitest'
import continuousCorners, { classifyRadius, scaleRadius } from '../../../postcss/continuous-corners.js'

const run = (css: string) => postcss([continuousCorners()]).process(css, { from: undefined }).css
// Compare structure, not the whitespace PostCSS copies from neighbouring nodes.
const squash = (css: string) => css.replace(/\s+/g, '')

describe('continuous corners', () => {
  it('classifies circles and pills as round, lengths as scalable', () => {
    expect(classifyRadius('8px')).toBe('scale')
    expect(classifyRadius('var(--radius-md)')).toBe('scale')
    expect(classifyRadius('16px 16px 0 0')).toBe('scale')
    expect(classifyRadius('50%')).toBe('round')
    expect(classifyRadius('9999px')).toBe('round')
    expect(classifyRadius('calc(infinity * 1px)')).toBe('round')
    // Production builds: Lightning CSS folds calc(infinity * 1px) into a float.
    expect(classifyRadius('3.40282e38px')).toBe('round')
    expect(classifyRadius('3.40282E+38px')).toBe('round')
    expect(classifyRadius('1e2px')).toBe('scale')
    expect(classifyRadius('var(--radius-full)')).toBe('round')
    expect(classifyRadius('0')).toBe('skip')
    expect(classifyRadius('0px 0 0 0')).toBe('skip')
    expect(classifyRadius('inherit')).toBe('inherit')
  })

  it('scales each length and wraps unknown values in calc()', () => {
    expect(scaleRadius('8px')).toBe('12px')
    expect(scaleRadius('16px 16px 0 0')).toBe('24px 24px 0 0')
    expect(scaleRadius('0.375rem')).toBe('0.563rem')
    expect(scaleRadius('var(--radius-md)')).toBe('calc(var(--radius-md) * 1.5)')
    expect(scaleRadius('8px / 4px')).toBe('12px / 6px')
  })

  it('adds a squircle behind @supports and leaves the original radius as fallback', () => {
    expect(squash(run('.card{border-radius:8px;color:red}'))).toBe(
      squash('.card{border-radius:8px;color:red} @supports (corner-shape: squircle){.card{corner-shape: squircle;border-radius: 12px}}'),
    )
  })

  it('keeps circles and pills round so a squircle rule cannot square them off', () => {
    expect(squash(run('.dot{border-radius:50%}'))).toContain(squash('.dot{corner-shape: round}'))
    expect(squash(run('.pill{border-radius:calc(infinity * 1px)}'))).toContain(squash('.pill{corner-shape: round}'))
    expect(run('.dot{border-radius:50%}')).not.toContain('calc(50%')
  })

  it('stays inside layers and media queries and nests when already nested', () => {
    expect(squash(run('@layer utilities{.r{border-radius:6px}}'))).toBe(
      squash('@layer utilities{.r{border-radius:6px} @supports (corner-shape: squircle){.r{corner-shape: squircle;border-radius: 9px}}}'),
    )
    expect(squash(run('.v{@media (width >= 40rem){border-radius:8px}}'))).toBe(
      squash('.v{@media (width >= 40rem){border-radius:8px; @supports (corner-shape: squircle){corner-shape: squircle;border-radius: 12px}}}'),
    )
  })

  it('ignores zero radii, keyframes and hand-written corner-shape blocks', () => {
    expect(run('.flat{border-radius:0}')).not.toContain('@supports')
    expect(run('@keyframes morph{from{border-radius:4px}}')).not.toContain('@supports')
    const authored = '@supports (corner-shape: squircle){.x{border-radius:4px}}'
    expect(squash(run(authored))).toBe(squash(authored))
  })

  it('passes inherit through as an inherited corner shape', () => {
    expect(squash(run('.inner{border-radius:inherit}'))).toContain(squash('.inner{corner-shape: inherit}'))
  })
})
