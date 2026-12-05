import { useState, useSyncExternalStore } from 'react'
import { useTranslation } from 'react-i18next'
import { Bot, Check, ChevronDown, Eye, History, MessageSquare, ShieldAlert, ShieldCheck, Waypoints, Zap, type IconComponent } from '@/components/icons'
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Tooltip } from '@/components/ui/tooltip'
import type { WorkApproval, WorkApprovalDecision, WorkPermission } from '@/lib/desktop-agent'
import { builtinKey, setWorkToolEnabled, subscribeWorkTools, workToolsSnapshot } from '@/lib/work-tools'
import { cn } from '@/lib/utils'
import { COMPOSER_CHIP } from './work-format'

const MODES: WorkPermission[] = ['ask', 'plan', 'read-only', 'full']

const MODE_ICON: Record<WorkPermission, IconComponent> = { ask: ShieldCheck, plan: Waypoints, 'read-only': Eye, full: Zap }
const MODE_TONE: Record<WorkPermission, string> = {
  ask: 'bg-[var(--color-tool-idle)] text-[var(--color-fg-muted)] hover:text-[var(--color-fg)]',
  plan: 'bg-[var(--color-accent-soft)] text-[var(--color-accent)] hover:brightness-[0.98]',
  'read-only': 'bg-[var(--color-info-soft)] text-[var(--color-info)] hover:brightness-[0.98]',
  full: 'bg-[var(--color-warning-soft)] text-[var(--color-fg)] hover:brightness-[0.98]',
}
const ICON_TONE: Record<WorkPermission, string> = {
  ask: 'text-[var(--color-fg-muted)]',
  plan: 'text-[var(--color-accent)]',
  'read-only': 'text-[var(--color-info)]',
  full: 'text-[var(--color-warning)]',
}

/** Safety switches beside the modes: guardrails for risky actions and file checkpoints. */
const SAFETY = [
  { id: 'guard', icon: ShieldAlert },
  { id: 'checkpoints', icon: History },
] as const

/** A switch's look inside a menu item, which is the control (role menuitemcheckbox). */
function MenuSwitch({ on }: { on: boolean }) {
  return (
    <span aria-hidden data-state={on ? 'checked' : 'unchecked'}
      className="mt-1 inline-flex h-[18px] w-[32px] shrink-0 items-center rounded-full bg-[var(--color-surface-sunken)] shadow-[inset_0_0_0_1px_var(--color-border)] transition-colors duration-200 data-[state=checked]:bg-[var(--color-accent)] data-[state=checked]:shadow-none">
      <span className={cn('block size-[14px] rounded-full bg-[var(--color-surface-raised)] shadow-[0_1px_2px_rgba(0,0,0,0.18)] transition-transform duration-200 ease-[cubic-bezier(0.2,0.8,0.2,1)]',
        on ? 'translate-x-[16px]' : 'translate-x-[2px]')} />
    </span>
  )
}

/** What the agent may do without asking, as a composer chip. */
export function WorkPermissionPicker({ value, onChange, disabled }: {
  value: WorkPermission
  onChange: (value: WorkPermission) => void
  disabled?: boolean
}) {
  const { t } = useTranslation('work')
  const { off } = useSyncExternalStore(subscribeWorkTools, workToolsSnapshot)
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
        <DropdownMenuSeparator />
        <DropdownMenuLabel>{t('permissions.safety')}</DropdownMenuLabel>
        {SAFETY.map(({ id, icon: SafetyIcon }) => {
          const on = !off.has(builtinKey(id))
          return (
            // Stays open so both switches can be set in one go.
            <DropdownMenuItem key={id} role="menuitemcheckbox" aria-checked={on} data-work-safety={id} className="items-start py-2"
              onSelect={(event) => { event.preventDefault(); setWorkToolEnabled(builtinKey(id), !on) }}>
              <span className={cn('mt-px inline-flex size-6 shrink-0 items-center justify-center rounded-[7px] bg-[var(--color-bg-muted)]', on ? 'text-[var(--color-accent)]' : 'text-[var(--color-fg-subtle)]')}>
                <SafetyIcon size={13} aria-hidden />
              </span>
              <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                <span className="text-[13px] font-medium">{t(`permissions.${id}.label`)}</span>
                <span className="text-pretty text-[12px] leading-snug text-[var(--color-fg-muted)]">{t(`permissions.${id}.description`)}</span>
              </span>
              <MenuSwitch on={on} />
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
  onRespond: (id: string, decision: WorkApprovalDecision) => Promise<void>
}) {
  const { t } = useTranslation('work')
  const [busy, setBusy] = useState<'allow' | 'session' | 'deny' | null>(null)
  const [explaining, setExplaining] = useState(false)
  const [reason, setReason] = useState('')
  const respond = async (kind: 'allow' | 'session' | 'deny', note?: string) => {
    if (busy) return
    setBusy(kind)
    try {
      await onRespond(request.id, kind === 'deny' ? { allow: false, reason: note } : { allow: true, scope: kind === 'session' ? 'session' : 'once' })
    } finally { setBusy(null) }
  }
  const tool = request.label ?? t(`session.toolNames.${request.toolName}`, { defaultValue: request.toolName })
  const scope = request.scope ?? 'exact'
  return (
    <section aria-label={t('permissions.request')} data-work-approval
      className="rounded-[18px] bg-[var(--color-warning-soft)] p-3 shadow-[var(--shadow-sm)]">
      <div className="flex items-start gap-2.5">
        <span className="inline-flex size-7 shrink-0 items-center justify-center rounded-[9px] bg-[var(--color-surface)] text-[var(--color-warning)] shadow-[var(--shadow-xs)]">
          <ShieldAlert size={15} aria-hidden />
        </span>
        <div className="min-w-0 flex-1">
          <p role="status" className="flex flex-wrap items-center gap-x-2 text-[13.5px] font-medium leading-7 text-[var(--color-fg)]">
            {request.agent && (
              <span data-work-approval-agent className="inline-flex h-6 items-center gap-1 rounded-full bg-[var(--color-surface)] px-2 text-[11.5px] font-medium text-[var(--color-fg-muted)] shadow-[var(--shadow-xs)]">
                <Bot size={12} aria-hidden />{t('permissions.fromAgent', { agent: request.agent })}
              </span>
            )}
            <span>{request.toolName === 'subagent' ? t('permissions.requestAgent', { tool }) : t('permissions.requestTool', { tool })}</span>
          </p>
          {request.risk && (
            <p data-work-approval-risk={request.risk} className="mt-0.5 flex flex-wrap items-center gap-x-1.5 text-[12px] leading-5 text-[var(--color-fg-muted)]">
              <span className="font-medium text-[var(--color-warning)]">{t(`permissions.risks.${request.risk}`)}</span>
              <span aria-hidden className="text-[var(--color-fg-faint)]">·</span>
              <span>{t(request.once ? 'permissions.riskOnce' : 'permissions.riskGuard')}</span>
            </p>
          )}
          {request.details && (
            <pre className="mt-1 max-h-36 overflow-auto whitespace-pre-wrap rounded-[10px] bg-[var(--color-surface)] px-3 py-2 font-mono text-[12px] leading-relaxed [overflow-wrap:anywhere] text-[var(--color-fg)]">{request.details}</pre>
          )}
          {request.truncated && <p className="mt-1 text-[12px] text-[var(--color-fg-muted)]">{t('permissions.truncated')}</p>}
        </div>
      </div>
      {explaining ? (
        <form className="mt-2.5" data-work-approval-reason
          onSubmit={(event) => { event.preventDefault(); void respond('deny', reason) }}>
          <textarea
            autoFocus
            rows={2}
            value={reason}
            maxLength={2000}
            aria-label={t('permissions.reasonLabel')}
            placeholder={t('permissions.reasonPlaceholder')}
            onChange={(event) => setReason(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Escape') { event.preventDefault(); setExplaining(false) }
              if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); void respond('deny', reason) }
            }}
            className="block w-full resize-none rounded-[12px] bg-[var(--color-surface)] px-3 py-2 text-[13px] leading-relaxed text-[var(--color-fg)] placeholder:text-[var(--color-fg-subtle)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)]"
          />
          <div className="mt-2 flex items-center justify-end gap-1.5">
            <Button type="button" size="sm" variant="ghost" disabled={busy !== null} onClick={() => setExplaining(false)}>{t('permissions.cancel')}</Button>
            <Button type="submit" size="sm" disabled={busy !== null || !reason.trim()} loading={busy === 'deny'}>{t('permissions.denyAndSend')}</Button>
          </div>
        </form>
      ) : (
        <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
          <Button type="button" size="sm" variant="ghost" disabled={busy !== null} onClick={() => setExplaining(true)} data-work-approval-action="explain"
            className="mr-auto text-[var(--color-fg-muted)]">
            <MessageSquare size={14} aria-hidden />{t('permissions.denyWithReason')}
          </Button>
          <Button type="button" size="sm" variant="ghost" disabled={busy !== null} loading={busy === 'deny'} onClick={() => void respond('deny')} data-work-approval-action="deny">{t('permissions.deny')}</Button>
          {!request.once && (
            <Button type="button" size="sm" variant="secondary" disabled={busy !== null} loading={busy === 'session'} onClick={() => void respond('session')} data-work-approval-action="session">
              {t(`permissions.allowSession.${scope}`)}
            </Button>
          )}
          <Button type="button" size="sm" disabled={busy !== null} loading={busy === 'allow'} onClick={() => void respond('allow')} data-work-approval-action="allow">{t('permissions.allow')}</Button>
        </div>
      )}
    </section>
  )
}
