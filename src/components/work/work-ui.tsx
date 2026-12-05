import { forwardRef, type ButtonHTMLAttributes, type ReactNode } from 'react'
import { AlertTriangle, ArrowLeft, Info, Menu, type IconComponent } from '@/components/icons'
import { Tooltip } from '@/components/ui/tooltip'
import { useTranslation } from 'react-i18next'
import { useUI } from '@/store/ui'
import { cn } from '@/lib/utils'

// Small building blocks shared by the work-mode surfaces. They lean on the
// app's tokens: tone and radius separate things, hairlines never do.

interface IconButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  label: string
  /** Tooltip placement; omit the tooltip with `tooltip={false}`. */
  side?: 'top' | 'bottom' | 'left' | 'right'
  tooltip?: boolean
  active?: boolean
  size?: 'sm' | 'md'
}

export const WorkIconButton = forwardRef<HTMLButtonElement, IconButtonProps>(function WorkIconButton(
  { label, side = 'bottom', tooltip = true, active, size = 'md', className, children, ...rest }, ref,
) {
  const button = (
    <button
      ref={ref}
      type="button"
      aria-label={label}
      className={cn(
        'interactive inline-flex shrink-0 items-center justify-center text-[var(--color-fg-muted)]',
        'hover:bg-[var(--color-bg-muted)] hover:text-[var(--color-fg)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)]',
        'disabled:pointer-events-none disabled:opacity-40',
        size === 'md' ? 'size-8 rounded-[9px]' : 'size-7 rounded-[8px]',
        active && 'bg-[var(--color-bg-muted)] text-[var(--color-fg)]',
        className,
      )}
      {...rest}
    >
      {children}
    </button>
  )
  return tooltip ? <Tooltip content={label} side={side}>{button}</Tooltip> : button
})

interface SegmentedProps<T extends string> {
  value: T
  options: ReadonlyArray<{ value: T; label: ReactNode }>
  onChange: (value: T) => void
  label: string
  className?: string
}

/** A compact two-or-three way toggle (changes/history, name/content). */
export function WorkSegmented<T extends string>({ value, options, onChange, label, className }: SegmentedProps<T>) {
  return (
    <div role="radiogroup" aria-label={label} className={cn('inline-flex shrink-0 items-center gap-0.5 rounded-[9px] bg-[var(--color-bg-muted)] p-0.5', className)}>
      {options.map((option) => {
        const selected = option.value === value
        return (
          <button
            key={option.value}
            type="button"
            role="radio"
            aria-checked={selected}
            onClick={() => onChange(option.value)}
            className={cn(
              'inline-flex h-6 items-center gap-1 rounded-[7px] px-2 text-[12px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)]',
              selected ? 'bg-[var(--color-surface)] text-[var(--color-fg)] shadow-[var(--shadow-xs)]' : 'text-[var(--color-fg-muted)] hover:text-[var(--color-fg)]',
            )}
          >
            {option.label}
          </button>
        )
      })}
    </div>
  )
}

export function WorkEmptyState({ icon: Icon, title, description, action, className }: {
  icon: IconComponent
  title: string
  description?: string
  action?: ReactNode
  className?: string
}) {
  return (
    <div className={cn('flex flex-col items-center justify-center gap-2 px-6 py-10 text-center', className)}>
      <span className="mb-1 inline-flex size-10 items-center justify-center rounded-[12px] bg-[var(--color-bg-muted)] text-[var(--color-fg-subtle)]">
        <Icon size={18} aria-hidden />
      </span>
      <p className="text-[13.5px] font-medium text-[var(--color-fg)]">{title}</p>
      {description ? <p className="max-w-[18rem] text-balance text-[12.5px] leading-relaxed text-[var(--color-fg-muted)]">{description}</p> : null}
      {action ? <div className="mt-2">{action}</div> : null}
    </div>
  )
}

export function WorkNotice({ tone = 'neutral', children, action, className }: {
  tone?: 'neutral' | 'danger' | 'warning'
  children: ReactNode
  action?: ReactNode
  className?: string
}) {
  const Icon = tone === 'neutral' ? Info : AlertTriangle
  return (
    <div
      role={tone === 'danger' ? 'alert' : 'status'}
      className={cn(
        'flex items-start gap-2 rounded-[12px] px-3 py-2 text-[12.5px] leading-relaxed',
        tone === 'danger' && 'bg-[var(--color-danger-soft)] text-[var(--color-danger)]',
        tone === 'warning' && 'bg-[var(--color-warning-soft)] text-[var(--color-fg)]',
        tone === 'neutral' && 'bg-[var(--color-bg-muted)] text-[var(--color-fg-muted)]',
        className,
      )}
    >
      <Icon size={14} aria-hidden className={cn('mt-[3px] shrink-0', tone === 'warning' && 'text-[var(--color-warning)]')} />
      <div className="min-w-0 flex-1 break-words">{children}</div>
      {action ? <div className="-my-0.5 shrink-0">{action}</div> : null}
    </div>
  )
}

/** Header of a drill-in view inside the workspace panel. */
export function WorkBackHeader({ backLabel, onBack, children, actions }: {
  backLabel: string
  onBack: () => void
  children: ReactNode
  actions?: ReactNode
}) {
  return (
    <div className="flex min-h-10 min-w-0 shrink-0 items-center gap-1.5 px-3 pb-1 pt-1">
      <WorkIconButton label={backLabel} size="sm" onClick={onBack}><ArrowLeft size={15} aria-hidden /></WorkIconButton>
      <div className="flex min-w-0 flex-1 items-center gap-2">{children}</div>
      {actions ? <div className="flex shrink-0 items-center gap-0.5">{actions}</div> : null}
    </div>
  )
}

const STATE_TONE: Record<string, string> = {
  M: 'text-[var(--color-warning)]',
  A: 'text-[var(--work-diff-add-fg)]',
  D: 'text-[var(--work-diff-del-fg)]',
  R: 'text-[var(--color-info)]',
  C: 'text-[var(--color-info)]',
  U: 'text-[var(--work-diff-del-fg)]',
  '?': 'text-[var(--work-diff-add-fg)]',
  T: 'text-[var(--color-info)]',
}

/** One-letter Git state (M, A, D, R, U, ?) in a colour that reads at a glance. */
export function WorkGitLetter({ letter, title }: { letter: string; title?: string }) {
  const shown = letter === '?' ? 'U' : letter
  return (
    <span title={title} className={cn('inline-flex w-4 shrink-0 justify-center font-mono text-[11.5px] font-semibold', STATE_TONE[letter] ?? 'text-[var(--color-fg-muted)]')}>
      {shown}
    </span>
  )
}

/** File name with its folder beside it, truncating the folder first. */
export function WorkPathLabel({ path, className }: { path: string; className?: string }) {
  const slash = path.lastIndexOf('/')
  const name = slash >= 0 ? path.slice(slash + 1) : path
  const dir = slash >= 0 ? path.slice(0, slash) : ''
  return (
    <span className={cn('flex min-w-0 flex-1 items-baseline gap-1.5', className)} title={path}>
      <span className="shrink-0 truncate text-[13px] text-[var(--color-fg)]">{name}</span>
      {dir ? <span className="min-w-0 truncate text-[11.5px] text-[var(--color-fg-subtle)]" dir="rtl"><bdi>{dir}</bdi></span> : null}
    </span>
  )
}

export function WorkSectionLabel({ children, actions }: { children: ReactNode; actions?: ReactNode }) {
  return (
    <div className="flex h-7 items-center gap-2 px-2">
      <span className="min-w-0 flex-1 truncate text-[12px] font-medium text-[var(--color-fg-subtle)]">{children}</span>
      {actions}
    </div>
  )
}


export function WorkMenuButton() {
  const { t } = useTranslation('chat')
  return (
    <button
      type="button"
      aria-label={t('commandMenu.actions.toggleSidebar')}
      onClick={() => useUI.getState().setNavOpen(true)}
      className="interactive inline-flex size-[var(--tap-min)] shrink-0 items-center justify-center rounded-[10px] text-[var(--color-fg-muted)] hover:bg-[var(--color-bg-muted)] hover:text-[var(--color-fg)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)] lg:hidden max-sm:size-10 max-sm:rounded-[8px]"
    >
      <Menu size={17} aria-hidden />
    </button>
  )
}
