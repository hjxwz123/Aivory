import type { IconProps } from '@/components/icons'
import { resolveLucideIcon } from '@/lib/lucide-icons'

interface LucideGlyphProps extends IconProps {
  name?: string
}

/** Render an icon stored by Lucide name defensively; unknown names render nothing. */
export function LucideGlyph({ name, ...props }: LucideGlyphProps) {
  const Icon = resolveLucideIcon(name)
  if (!Icon) return null
  return <Icon {...props} />
}
