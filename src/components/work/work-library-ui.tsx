import { useId, type HTMLAttributes } from 'react'
import { useTranslation } from 'react-i18next'
import { MoreHorizontal, Settings2, Trash2 } from '@/components/icons'
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'

/** A titled group in the work library (folder and package skills), with an optional count. */
export function WorkLibrarySection({ title, count, children, ...props }: Omit<HTMLAttributes<HTMLElement>, 'title'> & {
  title: string
  count?: number
}) {
  const id = useId()
  return (
    <section aria-labelledby={id} {...props}>
      <h2 id={id} className="mb-1 flex items-baseline gap-1.5 px-0.5 text-[13px] font-medium text-[var(--color-fg-muted)] sm:px-2">
        {title}
        {count ? <span className="text-[12px] font-normal tabular-nums text-[var(--color-fg-subtle)]">{count}</span> : null}
      </h2>
      {children}
    </section>
  )
}

export function WorkResourceMenu({ name, busy, onConfigure, onRemove }: {
  name: string
  busy?: boolean
  onConfigure?: () => void
  onRemove: () => void
}) {
  const { t } = useTranslation('work')
  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild>
        <Button size="icon" variant="ghost" className="size-8 rounded-[8px] text-[var(--color-fg-muted)] pointer-fine:opacity-0 pointer-fine:group-hover:opacity-100 pointer-fine:focus-visible:opacity-100 data-[state=open]:opacity-100"
          disabled={busy} aria-label={t('library.rowActions', { name })}><MoreHorizontal size={17} aria-hidden /></Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        {onConfigure && (
          <>
            <DropdownMenuItem onSelect={onConfigure}><Settings2 size={14} aria-hidden />{t('library.configure')}</DropdownMenuItem>
            <DropdownMenuSeparator />
          </>
        )}
        <DropdownMenuItem onSelect={onRemove} destructive><Trash2 size={14} aria-hidden />{t('library.remove')}</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
