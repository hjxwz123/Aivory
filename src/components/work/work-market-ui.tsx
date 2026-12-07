import { useState, type HTMLAttributes, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { Check, ExternalLink, type IconComponent } from '@/components/icons'
import { Skeleton } from '@/components/ui/skeleton'
import { logoHue, logoLetter } from '@/lib/work-market'
import { cn } from '@/lib/utils'

/**
 * A catalog item's picture: its ModelScope logo, else the given icon, else
 * its first letter on a tint derived from its id.
 */
export function WorkCatalogLogo({ src, name, seed, icon: Icon, className }: {
  src?: string
  name: string
  seed?: string
  icon?: IconComponent
  className?: string
}) {
  const [failed, setFailed] = useState<string | null>(null)
  const base = cn('grid size-10 shrink-0 place-items-center overflow-hidden rounded-[10px]', className)
  if (src && failed !== src) {
    return (
      <span className={cn(base, 'bg-[var(--color-surface)]')}>
        <img src={src} alt="" loading="lazy" decoding="async" referrerPolicy="no-referrer" draggable={false}
          className="size-full object-cover" onError={() => setFailed(src)} />
      </span>
    )
  }
  if (Icon) {
    return <span className={cn(base, 'bg-[var(--color-surface)] text-[var(--color-fg-muted)]')}><Icon size={17} aria-hidden /></span>
  }
  const hue = logoHue(seed ?? name)
  return (
    <span aria-hidden className={cn(base, 'text-[15px] font-semibold')} style={{
      backgroundColor: `color-mix(in oklab, hsl(${hue} 70% 55%) 16%, var(--color-surface))`,
      color: `color-mix(in oklab, hsl(${hue} 65% 48%) 72%, var(--color-fg))`,
    }}>
      {logoLetter(name)}
    </span>
  )
}

/** Cards in as many columns as the page is wide enough for. */
export function WorkCardGrid({ className, ...props }: HTMLAttributes<HTMLUListElement>) {
  return <ul className={cn('grid grid-cols-1 gap-3 @xl:grid-cols-2 @4xl:grid-cols-3', className)} {...props} />
}

/** A skill or connector: picture, name, a quiet line under it, a two-line description and a footer. */
export function WorkCard({ logo, title, badge, meta, corner, description, footer, action, className, ...props }: Omit<HTMLAttributes<HTMLLIElement>, 'title'> & {
  logo: ReactNode
  title: string
  badge?: ReactNode
  meta?: ReactNode
  /** Top-right controls (switch, menu, link). */
  corner?: ReactNode
  description?: string
  footer?: ReactNode
  action?: ReactNode
}) {
  const { t } = useTranslation('work')
  return (
    <li className={cn(
      'group relative flex min-w-0 flex-col gap-3 rounded-[14px] bg-[var(--color-bg-muted)]/55 p-4 interactive',
      'hover:bg-[var(--color-bg-muted)] focus-within:bg-[var(--color-bg-muted)]',
      className,
    )} {...props}>
      <div className="flex min-w-0 items-start gap-3">
        {logo}
        <div className="min-w-0 flex-1 pt-0.5">
          <div className="flex min-w-0 items-center gap-1">
            <h3 className="truncate text-[14px] font-medium leading-5 text-[var(--color-fg)]" title={title}>{title}</h3>
            {badge}
          </div>
          {meta ? <div className="mt-0.5 truncate text-[12px] leading-4 text-[var(--color-fg-subtle)]">{meta}</div> : null}
        </div>
        {corner ? <div className="-mr-1 -mt-1 flex shrink-0 items-center gap-0.5">{corner}</div> : null}
      </div>
      {description !== undefined && (
        <p className="line-clamp-2 min-h-[2lh] text-[12.5px] leading-[1.55] text-[var(--color-fg-muted)] [overflow-wrap:anywhere]" title={description || undefined}>
          {description || <span className="text-[var(--color-fg-subtle)]">{t('library.noDescription')}</span>}
        </p>
      )}
      {(footer || action) && (
        <div className="mt-auto flex min-h-7 min-w-0 items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-3 overflow-hidden">{footer}</div>
          {action ? <div className="flex shrink-0 items-center">{action}</div> : null}
        </div>
      )}
    </li>
  )
}

export function WorkCardStat({ icon: Icon, value, label }: { icon: IconComponent; value: string; label: string }) {
  return (
    <span className="inline-flex shrink-0 items-center gap-1 text-[12px] tabular-nums text-[var(--color-fg-subtle)]" title={`${label} ${value}`}>
      <Icon size={12} aria-hidden />
      <span aria-hidden>{value}</span>
      <span className="sr-only">{`${label} ${value}`}</span>
    </span>
  )
}

export function WorkInstalledMark() {
  const { t } = useTranslation('work')
  return (
    <span className="inline-flex items-center gap-1 px-1 text-[12.5px] text-[var(--color-fg-muted)]" data-work-market-installed>
      <Check size={13} aria-hidden className="text-[var(--color-success)]" />{t('library.installed')}
    </span>
  )
}

/** Opens an item's ModelScope page in the browser. */
/** The item's page: on ModelScope, or (`site`) a registry connector's own site. */
export function WorkMarketLink({ href, name, site = false }: { href: string; name: string; site?: boolean }) {
  const { t } = useTranslation('work')
  const label = t(site ? 'library.openSite' : 'library.viewOnModelScope', { name })
  return (
    <a href={href} target="_blank" rel="noreferrer" aria-label={label} title={label}
      className="grid size-7 place-items-center rounded-[7px] text-[var(--color-fg-subtle)] interactive hover:bg-[var(--color-surface)] hover:text-[var(--color-fg)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)] pointer-fine:opacity-0 pointer-fine:group-hover:opacity-100 pointer-fine:group-focus-within:opacity-100">
      <ExternalLink size={13} aria-hidden />
    </a>
  )
}

export function WorkCardSkeletons({ count = 6 }: { count?: number }) {
  const { t } = useTranslation('work')
  return (
    <WorkCardGrid role="status" aria-label={t('tools.loading')}>
      {Array.from({ length: count }, (_, index) => (
        <li key={index} className="flex flex-col gap-3 rounded-[14px] bg-[var(--color-bg-muted)]/40 p-4">
          <div className="flex items-start gap-3">
            <Skeleton className="size-10 rounded-[10px]" />
            <div className="flex-1 space-y-2 pt-1"><Skeleton shape="line" className="w-2/5" /><Skeleton shape="line" className="h-2.5 w-1/4" /></div>
          </div>
          <div className="space-y-2"><Skeleton shape="line" className="h-2.5" /><Skeleton shape="line" className="h-2.5 w-4/5" /></div>
          <div className="flex items-center justify-between"><Skeleton shape="line" className="h-2.5 w-20" /><Skeleton className="h-7 w-14" /></div>
        </li>
      ))}
    </WorkCardGrid>
  )
}
