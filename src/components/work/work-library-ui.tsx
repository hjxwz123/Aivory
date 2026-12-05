import type { HTMLAttributes, ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { MoreHorizontal, Settings2, Trash2 } from '@/components/icons'
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { cn } from '@/lib/utils'

export function WorkResourceRow({ icon, name, detail, status, onOpen, children, className, ...props }: Omit<HTMLAttributes<HTMLLIElement>, 'title'> & {
  icon: ReactNode
  name: string
  detail?: string
  status?: ReactNode
  onOpen?: () => void
}) {
  return (
    <li className={cn('group flex min-w-0 items-center gap-3 py-2.5 sm:px-2', className)} {...props}>
      <span className="grid size-9 shrink-0 place-items-center rounded-[9px] bg-[var(--color-bg-muted)] text-[var(--color-fg-muted)]">{icon}</span>
      <div className="min-w-0 flex-1">
        {onOpen ? (
          <button type="button" onClick={onOpen} title={name}
            className="block max-w-full truncate rounded-sm text-left text-sm font-medium text-[var(--color-fg)] interactive hover:text-[var(--color-accent)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)]">
            {name}
          </button>
        ) : <p className="truncate text-sm font-medium text-[var(--color-fg)]" title={name}>{name}</p>}
        {detail && <p className="mt-0.5 truncate text-[12.5px] text-[var(--color-fg-muted)]" title={detail}>{detail}</p>}
        {status}
      </div>
      {children && <div className="flex shrink-0 items-center gap-1 sm:gap-2">{children}</div>}
    </li>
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
