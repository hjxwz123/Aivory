import type { CSSProperties } from 'react'

/**
 * Runtime twin of postcss/continuous-corners.js for the few radii built in
 * JavaScript (CodeMirror theme, generated UI). Stylesheets are handled at
 * build time; keep SCALE in sync with the plugin.
 */
const SCALE = 1.5

export const supportsContinuousCorners =
  typeof CSS !== 'undefined' && typeof CSS.supports === 'function' && CSS.supports('corner-shape', 'squircle')

export type CornerStyle = CSSProperties & { cornerShape?: 'round' | 'squircle' }

/** A pixel radius as a curvature-continuous squircle where supported. */
export function continuousRadius(px: number): CornerStyle {
  if (!supportsContinuousCorners || px <= 0) return { borderRadius: `${px}px` }
  if (px >= 999) return { borderRadius: `${px}px`, cornerShape: 'round' }
  return { borderRadius: `${Math.round(px * SCALE * 100) / 100}px`, cornerShape: 'squircle' }
}
