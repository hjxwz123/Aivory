import type { CSSProperties, ReactNode } from 'react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import './celebration-dialog.css'

type StyleVars = CSSProperties & Record<`--${string}`, string>

const COLORS = [
  'var(--color-accent)',
  'var(--color-project-amber-bar)',
  'var(--color-project-rose-bar)',
  'var(--color-project-teal-bar)',
  'var(--color-info)',
  'var(--color-warning)',
  'var(--color-project-violet-bar)',
  'var(--color-project-sage-bar)',
]

// Deterministic pseudo-random spread so renders stay pure and every burst
// looks the same.
const fraction = (seed: number) => {
  const value = Math.sin(seed * 12.9898) * 43758.5453
  return value - Math.floor(value)
}

const PIECES = Array.from({ length: 40 }, (_, index) => {
  const angle = (-90 + (fraction(index + 1) - 0.5) * 160) * (Math.PI / 180)
  const distance = 70 + fraction(index + 11) * 95
  const shape = index % 3
  return {
    '--tx': `${Math.cos(angle) * distance * 1.5}px`,
    '--ty': `${Math.sin(angle) * distance}px`,
    '--fall': `${110 + fraction(index + 21) * 90}px`,
    '--spin': `${(fraction(index + 31) > 0.5 ? 1 : -1) * (240 + fraction(index + 41) * 360)}deg`,
    '--dur': `${1250 + fraction(index + 51) * 600}ms`,
    '--delay': `${Math.round(fraction(index + 61) * 140)}ms`,
    '--c': COLORS[index % COLORS.length],
    '--w': shape === 2 ? '4px' : '7px',
    '--h': shape === 0 ? '7px' : shape === 1 ? '11px' : '4px',
    '--radius': shape === 2 ? '50%' : '1.5px',
  } satisfies StyleVars
})

const DECORATIONS: StyleVars[] = [
  { left: '9%', top: '20%', '--c': COLORS[1], '--rot': '24deg', '--h': '10px' },
  { left: '20%', top: '62%', '--c': COLORS[3], '--radius': '50%', '--w': '5px', '--h': '5px' },
  { left: '30%', top: '14%', '--c': COLORS[2], '--rot': '-30deg', '--w': '4px', '--h': '9px' },
  { right: '10%', top: '26%', '--c': COLORS[0], '--rot': '40deg', '--h': '10px' },
  { right: '22%', top: '68%', '--c': COLORS[5], '--radius': '50%', '--w': '6px', '--h': '6px' },
  { right: '31%', top: '12%', '--c': COLORS[4], '--rot': '-18deg', '--w': '4px', '--h': '8px' },
  { left: '6%', top: '80%', '--c': COLORS[6], '--rot': '60deg' },
  { right: '5%', top: '78%', '--c': COLORS[7], '--rot': '-50deg', '--w': '4px', '--h': '9px' },
]

const SPARKS: StyleVars[] = [
  { left: 'calc(50% - 3.6rem)', top: '26%', '--c': COLORS[1], '--delay': '0ms' },
  { left: 'calc(50% + 3.1rem)', top: '20%', '--c': COLORS[2], '--delay': '500ms' },
  { left: 'calc(50% + 3.4rem)', top: '66%', '--c': COLORS[3], '--delay': '900ms' },
  { left: 'calc(50% - 3.2rem)', top: '70%', '--c': COLORS[0], '--delay': '1300ms' },
]

export interface CelebrationDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  icon: ReactNode
  title: string
  /** The thing that was gained, shown large: "+10", a group name… */
  highlight?: string
  /** Small caption after the highlight, e.g. the credit pool. */
  highlightLabel?: string
  description?: string
  actionLabel: string
}

/**
 * A celebratory confirmation with a one-shot confetti burst. The burst replays
 * every time the dialog opens because the content remounts.
 */
export function CelebrationDialog({
  open,
  onOpenChange,
  icon,
  title,
  highlight,
  highlightLabel,
  description,
  actionLabel,
}: CelebrationDialogProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="sm" className="overflow-hidden font-sans" data-celebration="">
        <div className="celebration-hero" aria-hidden>
          {DECORATIONS.map((style, index) => (
            <span key={index} className="celebration-deco" style={style} />
          ))}
          {SPARKS.map((style, index) => (
            <span key={index} className="celebration-spark" style={style} />
          ))}
          <div className="celebration-medallion">
            <span className="celebration-ring" />
            <span className="celebration-core [&_svg]:size-7">{icon}</span>
          </div>
          <div className="celebration-burst">
            {PIECES.map((style, index) => (
              <span key={index} className="celebration-piece" style={style} />
            ))}
          </div>
        </div>
        <div className="px-6 pb-6 pt-1 text-center">
          <DialogTitle className="text-[1.0625rem] font-semibold">{title}</DialogTitle>
          {highlight ? (
            <p className="celebration-highlight mt-2 flex flex-wrap items-baseline justify-center gap-x-1.5 break-words [overflow-wrap:anywhere]">
              <span className="bg-[linear-gradient(100deg,var(--color-accent),var(--color-project-rose-bar)_55%,var(--color-project-amber-bar))] bg-clip-text text-[1.75rem] font-semibold leading-tight tabular-nums text-transparent">
                {highlight}
              </span>
              {highlightLabel ? (
                <span className="text-[13px] font-medium text-[var(--color-fg-muted)]">{highlightLabel}</span>
              ) : null}
            </p>
          ) : null}
          {description ? (
            <DialogDescription className="mx-auto mt-2 max-w-[30ch] text-[13px] leading-relaxed text-[var(--color-fg-muted)]">
              {description}
            </DialogDescription>
          ) : null}
          <Button className="mt-5 w-full" onClick={() => onOpenChange(false)}>
            {actionLabel}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  )
}
