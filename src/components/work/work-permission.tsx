import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Check, ChevronDown, Eye, ShieldAlert, ShieldCheck, Zap, type IconComponent } from '@/components/icons'
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Tooltip } from '@/components/ui/tooltip'
import type { WorkApproval, WorkPermission } from '@/lib/desktop-agent'
import { cn } from '@/lib/utils'
import { COMPOSER_CHIP } from './work-format'

const MODES: WorkPermission[] = ['ask', 'read-only', 'full']

const MODE_ICON: Record<WorkPermission, IconComponent> = { ask: ShieldCheck, 'read-only': Eye, full: Zap }
const MODE_TONE: Record<WorkPermission, string> = {
  ask: 'bg-[var(--color-tool-idle)] text-[var(--color-fg-muted)] hover:text-[var(--color-fg)]',
  'read-only': 'bg-[var(--color-info-soft)] text-[var(--color-info)] hover:brightness-[0.98]',
  full: 'bg-[var(--color-warning-soft)] text-[var(--color-fg)] hover:brightness-[0.98]',
}
const ICON_TONE: Record<WorkPermission, string> = {
  ask: 'text-[var(--color-fg-muted)]',
  'read-only': 'text-[var(--color-info)]',
  full: 'text-[var(--color-warning)]',
}

/** What the agent may do without asking, as a composer chip. */
export function WorkPermissionPicker({ value, onChange, disabled }: {
  value: WorkPermission
  onChange: (value: WorkPermission) => void
  disabled?: boolean
}) {
  const { t } = useTranslation('work')
  const Icon = MODE_ICON[value]
  return (
    <DropdownMenu>
      <Tooltip content={t(`permissions.modes.${value}.description`)}>
        <DropdownMenuTrigger asChild disabled={disabled}>
          <button type="button" aria-label={`${t('permissions.title')}: ${t(`permissions.modes.${value}.label`)}`}
            className={cn(COMPOSER_CHIP, MODE_TONE[value])}>
            <Icon size={14} aria-hidden className={cn('shrink-0', ICON_TONE[value])} />
            <span className="min-w-0 truncate">{t(`permissions.modes.${value}.label`)}</span>
            <ChevronDown size={12} aria-hidden className="shrink-0 opacity-70" />
          </button>
        </DropdownMenuTrigger>
      </Tooltip>
      <DropdownMenuContent side="top" align="start" collisionPadding={12} className="w-[19rem] max-w-[calc(100vw-2rem)]">
        <DropdownMenuLabel>{t('permissions.title')}</DropdownMenuLabel>
        {MODES.map((mode) => {
          const ModeIcon = MODE_ICON[mode]
          return (
            <DropdownMenuItem key={mode} onSelect={() => onChange(mode)} aria-checked={mode === value} role="menuitemradio" className="items-start py-2">
              <span className={cn('mt-px inline-flex size-6 shrink-0 items-center justify-center rounded-[7px] bg-[var(--color-bg-muted)]', ICON_TONE[mode])}>
                <ModeIcon size={13} aria-hidden />
              </span>
              <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                <span className="text-[13px] font-medium">{t(`permissions.modes.${mode}.label`)}</span>
                <span className="text-pretty text-[12px] leading-snug text-[var(--color-fg-muted)]">{t(`permissions.modes.${mode}.description`)}</span>
              </span>
              {mode === value && <Check size={14} aria-hidden className="mt-1 shrink-0 text-[var(--color-accent)]" />}
            </DropdownMenuItem>
          )
        })}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

/** A pending tool call waiting for the user, docked above the composer. */
export function WorkApprovalRequest({ request, onRespond }: {
  request: WorkApproval
  onRespond: (id: string, allow: boolean) => Promise<void>
}) {
  const { t } = useTranslation('work')
  const [busy, setBusy] = useState<'allow' | 'deny' | null>(null)
  const respond = async (allow: boolean) => {
    if (busy) return
    setBusy(allow ? 'allow' : 'deny')
    try { await onRespond(request.id, allow) } finally { setBusy(null) }
  }
  const tool = t(`session.toolNames.${request.toolName}`, { defaultValue: request.toolName })
  return (
    <section aria-label={t('permissions.request')} data-work-approval
      className="rounded-[18px] bg-[var(--color-warning-soft)] p-3 shadow-[var(--shadow-sm)]">
      <div className="flex items-start gap-2.5">
        <span className="inline-flex size-7 shrink-0 items-center justify-center rounded-[9px] bg-[var(--color-surface)] text-[var(--color-warning)] shadow-[var(--shadow-xs)]">
          <ShieldAlert size={15} aria-hidden />
        </span>
        <div className="min-w-0 flex-1">
          <p role="status" className="text-[13.5px] font-medium leading-7 text-[var(--color-fg)]">{t('permissions.requestTool', { tool })}</p>
          {request.details && (
            <pre className="mt-1 max-h-36 overflow-auto whitespace-pre-wrap rounded-[10px] bg-[var(--color-surface)] px-3 py-2 font-mono text-[12px] leading-relaxed [overflow-wrap:anywhere] text-[var(--color-fg)]">{request.details}</pre>
          )}
          {request.truncated && <p className="mt-1 text-[12px] text-[var(--color-fg-muted)]">{t('permissions.truncated')}</p>}
        </div>
      </div>
      <div className="mt-2.5 flex items-center justify-end gap-1.5">
        <Button type="button" size="sm" variant="ghost" disabled={busy !== null} loading={busy === 'deny'} onClick={() => void respond(false)}>{t('permissions.deny')}</Button>
        <Button type="button" size="sm" disabled={busy !== null} loading={busy === 'allow'} onClick={() => void respond(true)}>{t('permissions.allow')}</Button>
      </div>
    </section>
  )
}
