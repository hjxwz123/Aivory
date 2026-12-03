import type { PluginCreator } from 'postcss'

export const SCALE: number
export function classifyRadius(value: string): 'skip' | 'inherit' | 'round' | 'scale'
export function scaleRadius(value: string, scale?: number): string
declare const continuousCorners: PluginCreator<{ scale?: number }>
export default continuousCorners
