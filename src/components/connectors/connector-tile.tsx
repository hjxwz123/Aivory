import { LucideGlyph } from '@/components/ui/lucide-icon'
import { cn } from '@/lib/utils'

const HEX = /^#[0-9a-f]{6}$/i

/** A connector's mark: its colour as a soft gradient tile with its first letter. */
export function ConnectorTile({ name, color, icon, size = 'md', className }: {
  name: string
  color?: string
  icon?: string
  size?: 'sm' | 'md' | 'lg'
  className?: string
}) {
  const tone = color && HEX.test(color) ? color : 'var(--color-accent)'
  const glyph = Array.from(name.trim())[0]?.toUpperCase() ?? '?'
  const dimension = size === 'lg' ? 'size-12 rounded-[14px] text-[20px]' : size === 'sm' ? 'size-7 rounded-[8px] text-[12px]' : 'size-10 rounded-[12px] text-[16px]'
  return (
    <span aria-hidden data-connector-tile
      style={{ backgroundImage: `linear-gradient(145deg, color-mix(in srgb, ${tone} 88%, white), ${tone})` }}
      className={cn('relative inline-flex shrink-0 select-none items-center justify-center overflow-hidden font-semibold text-white shadow-[var(--shadow-xs)]', dimension, className)}>
      <span className="absolute inset-0 bg-[radial-gradient(120%_80%_at_20%_0%,rgba(255,255,255,0.35),transparent_60%)]" />
      {!color && icon ? <LucideGlyph name={icon} size={size === 'lg' ? 22 : size === 'sm' ? 13 : 17} className="relative" /> : <span className="relative leading-none">{glyph}</span>}
    </span>
  )
}
