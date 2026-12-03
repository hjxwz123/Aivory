import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ChevronDown, ShieldCheck } from '@/components/icons'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuLabel, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuSeparator, DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import type { WorkApproval, WorkPermission } from '@/lib/desktop-agent'

const MODES: WorkPermission[] = ['ask', 'read-only', 'full']

export function WorkPermissionPicker({ value, onChange, disabled }: {
  value: WorkPermission
  onChange: (value: WorkPermission) => void
  disabled?: boolean
}) {
  const { t } = useTranslation('work')
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="sm" disabled={disabled} aria-label={t('permissions.title')}
          className="gap-1.5 px-2 text-xs text-[var(--color-fg-muted)]">
          <ShieldCheck size={14} aria-hidden />
          {t(`permissions.modes.${value}.label`)}
          <ChevronDown size={12} aria-hidden />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="max-w-72">
        <DropdownMenuLabel>{t('permissions.title')}</DropdownMenuLabel>
        <DropdownMenuSeparator />
        <DropdownMenuRadioGroup value={value} onValueChange={(next) => {
          const mode = MODES.find((mode) => mode === next)
          if (mode) onChange(mode)
        }}>
          {MODES.map((mode) => <DropdownMenuRadioItem key={mode} value={mode}>
            <span className="flex flex-col">
              <span>{t(`permissions.modes.${mode}.label`)}</span>
              <span className="text-xs text-[var(--color-fg-muted)]">{t(`permissions.modes.${mode}.description`)}</span>
            </span>
          </DropdownMenuRadioItem>)}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

export function WorkApprovalRequest({ request, onRespond }: {
  request: WorkApproval
  onRespond: (id: string, allow: boolean) => Promise<void>
}) {
  const { t } = useTranslation('work')
  const [busy, setBusy] = useState(false)
  const respond = async (allow: boolean) => {
    if (busy) return
    setBusy(true)
    try { await onRespond(request.id, allow) } finally { setBusy(false) }
  }
  return (
    <section aria-label={t('permissions.request')} className="rounded-popup border border-[var(--color-border-subtle)] p-2.5">
      <p role="status" className="flex items-center gap-1.5 text-xs font-medium">
        <ShieldCheck size={14} aria-hidden />
        {t('permissions.requestTool', { tool: t(`session.toolNames.${request.toolName}`, { defaultValue: request.toolName }) })}
      </p>
      {request.details && <pre className="my-2 max-h-32 overflow-auto whitespace-pre-wrap break-words rounded-popup bg-[var(--color-bg-muted)] px-2 py-1.5 text-xs">{request.details}</pre>}
      {request.truncated && <p className="text-xs text-[var(--color-fg-muted)]">{t('permissions.truncated')}</p>}
      <div className="mt-2 flex justify-end gap-2">
        <Button type="button" size="xs" variant="ghost" disabled={busy} onClick={() => void respond(false)}>{t('permissions.deny')}</Button>
        <Button type="button" size="xs" disabled={busy} onClick={() => void respond(true)}>{t('permissions.allow')}</Button>
      </div>
    </section>
  )
}
