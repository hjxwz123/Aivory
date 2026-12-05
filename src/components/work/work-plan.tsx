import { useState, type CSSProperties } from 'react'
import { useTranslation } from 'react-i18next'
import { Check, ChevronDown, Circle, CircleCheck, CircleDotDashed, ListChecks, Loader2, MessageSquare, ShieldCheck, Waypoints, X, Zap } from '@/components/icons'
import { Markdown } from '@/components/chat/markdown'
import { Button } from '@/components/ui/button'
import type { WorkPlan, WorkQuestion, WorkQuestionAnswer, WorkTodo, WorkTodoStatus } from '@/lib/desktop-agent'
import { cn } from '@/lib/utils'

/** Markdown inside a card: body-sized headings. */
const PLAN_PROSE = { '--text-base': '13px', '--text-md': '13px', '--text-lg': '13.5px', '--text-xl': '14px', '--text-2xl': '15px' } as CSSProperties

function TodoIcon({ status, running }: { status: WorkTodoStatus; running: boolean }) {
  if (status === 'done') return <CircleCheck size={15} aria-hidden className="mt-0.5 shrink-0 text-[var(--color-success)]" />
  if (status === 'in_progress') {
    return running
      ? <Loader2 size={15} aria-hidden className="mt-0.5 shrink-0 animate-spin text-[var(--color-accent)]" />
      : <CircleDotDashed size={15} aria-hidden className="mt-0.5 shrink-0 text-[var(--color-accent)]" />
  }
  return <Circle size={15} aria-hidden className="mt-0.5 shrink-0 text-[var(--color-fg-faint)]" />
}

/** The agent's todo list, docked above the composer while there is work left. */
export function WorkTodoPanel({ todo, running }: { todo: WorkTodo; running: boolean }) {
  const { t } = useTranslation('work')
  const [open, setOpen] = useState(true)
  const total = todo.items.length
  const done = todo.items.filter((item) => item.status === 'done').length
  const current = todo.items.find((item) => item.status === 'in_progress') ?? todo.items.find((item) => item.status === 'pending')
  return (
    <section data-work-todo aria-label={t('todo.title')} className="mb-2.5 rounded-[18px] bg-[var(--color-bg-muted)] p-1">
      <button type="button" aria-expanded={open} onClick={() => setOpen((value) => !value)}
        className="interactive flex min-h-8 w-full min-w-0 items-center gap-2 rounded-[14px] px-2.5 text-left hover:bg-[var(--color-tool-idle)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)]">
        <ListChecks size={14} aria-hidden className="shrink-0 text-[var(--color-accent)]" />
        <span className="shrink-0 text-[12.5px] font-medium text-[var(--color-fg)]">{t('todo.title')}</span>
        <span className="shrink-0 text-[12px] tabular-nums text-[var(--color-fg-subtle)]">{t('todo.progress', { done, total })}</span>
        <span className="min-w-0 flex-1 truncate text-[12.5px] text-[var(--color-fg-muted)]">{!open && current ? current.text : ''}</span>
        <span aria-hidden className="h-1 w-14 shrink-0 overflow-hidden rounded-full bg-[var(--color-surface)]">
          <span className="block h-full rounded-full bg-[var(--color-accent)] transition-[width] duration-300" style={{ width: `${total ? (done / total) * 100 : 0}%` }} />
        </span>
        <ChevronDown size={13} aria-hidden className={cn('shrink-0 text-[var(--color-fg-subtle)] transition-transform duration-150', open && 'rotate-180')} />
      </button>
      {open && (
        <ol className="mt-0.5 flex max-h-44 flex-col overflow-y-auto overscroll-contain rounded-[14px] bg-[var(--color-surface)] px-1.5 py-1 shadow-[var(--shadow-xs)] scrollbar-thin">
          {todo.items.map((item, index) => (
            <li key={index} data-work-todo-item={item.status} className="flex min-w-0 items-start gap-2 rounded-[9px] px-1.5 py-[5px]">
              <TodoIcon status={item.status} running={running} />
              <span className={cn('min-w-0 flex-1 text-[13px] leading-5 [overflow-wrap:anywhere]',
                item.status === 'done' ? 'text-[var(--color-fg-subtle)] line-through decoration-[var(--color-fg-faint)]'
                  : item.status === 'in_progress' ? 'font-medium text-[var(--color-fg)]' : 'text-[var(--color-fg-muted)]')}>
                {item.text}
              </span>
            </li>
          ))}
        </ol>
      )}
    </section>
  )
}

function PlanSteps({ steps, className }: { steps: string[]; className?: string }) {
  return (
    <ol className={cn('flex flex-col gap-1', className)}>
      {steps.map((step, index) => (
        <li key={index} className="flex min-w-0 items-start gap-2.5 text-[13px] leading-5 text-[var(--color-fg)]">
          <span aria-hidden className="mt-px inline-flex size-[18px] shrink-0 items-center justify-center rounded-full bg-[var(--color-surface)] text-[10.5px] font-semibold tabular-nums text-[var(--color-fg-muted)] shadow-[var(--shadow-xs)]">{index + 1}</span>
          <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{step}</span>
        </li>
      ))}
    </ol>
  )
}

/**
 * A plan the agent submitted in plan mode, docked above the composer: carry it
 * out (asking before changes, or with full access), or say what to change.
 */
export function WorkPlanReview({ request, onAnswer }: {
  request: WorkQuestion
  onAnswer: (id: string, answers: WorkQuestionAnswer[] | null) => Promise<void>
}) {
  const { t } = useTranslation('work')
  const plan = request.plan ?? { summary: '', steps: [] }
  const max = request.questions[0]?.maxText ?? 4000
  const [busy, setBusy] = useState<'ask' | 'full' | 'refine' | 'dismiss' | null>(null)
  const [feedback, setFeedback] = useState<string | null>(null)
  const send = async (choice: 'ask' | 'full' | 'refine' | null) => {
    if (busy) return
    setBusy(choice ?? 'dismiss')
    const text = feedback?.trim()
    try {
      await onAnswer(request.id, choice ? [{ selected: [choice], ...(text ? { text } : {}) }] : null)
    } finally { setBusy(null) }
  }
  return (
    <section data-work-plan-review aria-label={t('plan.reviewTitle')} className="rounded-[18px] bg-[var(--color-surface)] p-3 shadow-[var(--shadow-md)]">
      <div className="flex items-start gap-2.5">
        <span className="inline-flex size-7 shrink-0 items-center justify-center rounded-[9px] bg-[var(--color-accent-soft)] text-[var(--color-accent)]">
          <Waypoints size={15} aria-hidden />
        </span>
        <div className="min-w-0 flex-1">
          <p role="status" className="text-[13.5px] font-medium leading-7 text-[var(--color-fg)]">{t('plan.reviewTitle')}</p>
          <p className="text-[12.5px] leading-snug text-[var(--color-fg-muted)]">{t('plan.reviewBody')}</p>
        </div>
        <button type="button" aria-label={t('plan.dismiss')} title={t('plan.dismiss')} disabled={busy !== null} onClick={() => void send(null)}
          className="interactive inline-flex size-7 shrink-0 items-center justify-center rounded-[8px] text-[var(--color-fg-subtle)] hover:bg-[var(--color-bg-muted)] hover:text-[var(--color-fg)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)] disabled:opacity-50">
          {busy === 'dismiss' ? <Loader2 size={14} aria-hidden className="animate-spin" /> : <X size={14} aria-hidden />}
        </button>
      </div>

      <div className="mt-2.5 max-h-[34vh] overflow-y-auto overscroll-contain rounded-[14px] bg-[var(--color-bg-muted)] px-3 py-2.5 scrollbar-thin">
        {plan.summary && (
          <div className="mb-2.5 [&_.prose-aivory>:first-child]:mt-0 [&_.prose-aivory>:last-child]:mb-0" style={PLAN_PROSE}>
            <Markdown content={plan.summary} className="prose-full" />
          </div>
        )}
        <p className="mb-1.5 text-[11.5px] font-medium text-[var(--color-fg-subtle)]">{t('plan.steps', { count: plan.steps.length })}</p>
        <PlanSteps steps={plan.steps} />
      </div>

      {feedback !== null && (
        <textarea autoFocus rows={2} value={feedback} maxLength={max} readOnly={busy !== null}
          aria-label={t('plan.feedbackLabel')} placeholder={t('plan.feedbackPlaceholder')}
          onChange={(event) => setFeedback(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Escape') { event.preventDefault(); setFeedback(null) }
            if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing && feedback.trim()) { event.preventDefault(); void send('refine') }
          }}
          className="mt-2 block max-h-28 min-h-9 w-full resize-none rounded-[12px] bg-[var(--color-bg-muted)] px-3 py-2 text-[13px] leading-relaxed text-[var(--color-fg)] [field-sizing:content] placeholder:text-[var(--color-fg-subtle)] focus-visible:bg-[var(--color-surface)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)]" />
      )}

      <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
        {feedback === null ? (
          <>
            <Button type="button" size="sm" variant="ghost" disabled={busy !== null} onClick={() => setFeedback('')} data-work-plan-action="refine"
              className="mr-auto text-[var(--color-fg-muted)]">
              <MessageSquare size={14} aria-hidden />{t('plan.refine')}
            </Button>
            <Button type="button" size="sm" variant="secondary" disabled={busy !== null} loading={busy === 'full'} onClick={() => void send('full')} data-work-plan-action="full">
              <Zap size={14} aria-hidden className="text-[var(--color-warning)]" />{t('plan.runFull')}
            </Button>
            <Button type="button" size="sm" disabled={busy !== null} loading={busy === 'ask'} onClick={() => void send('ask')} data-work-plan-action="ask">
              <ShieldCheck size={14} aria-hidden />{t('plan.runAsk')}
            </Button>
          </>
        ) : (
          <>
            <Button type="button" size="sm" variant="ghost" className="ml-auto" disabled={busy !== null} onClick={() => setFeedback(null)}>{t('plan.cancel')}</Button>
            <Button type="button" size="sm" disabled={busy !== null || !feedback.trim()} loading={busy === 'refine'} onClick={() => void send('refine')} data-work-plan-action="send">
              {t('plan.sendFeedback')}
            </Button>
          </>
        )}
      </div>
    </section>
  )
}

const DECISION_TONE: Record<WorkPlan['decision'], string> = {
  approved: 'bg-[var(--color-success-soft)] text-[var(--color-success)]',
  refine: 'bg-[var(--color-accent-soft)] text-[var(--color-accent)]',
  dismissed: 'bg-[var(--color-surface)] text-[var(--color-fg-muted)]',
  stopped: 'bg-[var(--color-surface)] text-[var(--color-fg-muted)]',
}

/** A submitted plan in the transcript, with what the user decided. */
export function WorkPlanCard({ plan }: { plan: WorkPlan }) {
  const { t } = useTranslation('work')
  const [open, setOpen] = useState(false)
  const decision = plan.decision === 'approved' ? t(`plan.decision.approved.${plan.mode ?? 'ask'}`) : t(`plan.decision.${plan.decision}`)
  return (
    <section data-work-plan={plan.decision} aria-label={t('plan.title')} className="w-full max-w-[36rem] rounded-[18px] bg-[var(--color-bg-muted)] p-1">
      <button type="button" aria-expanded={open} onClick={() => setOpen((value) => !value)}
        className="interactive flex min-h-9 w-full min-w-0 items-center gap-2 rounded-[14px] px-2.5 text-left hover:bg-[var(--color-tool-idle)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)]">
        <Waypoints size={14} aria-hidden className="shrink-0 text-[var(--color-accent)]" />
        <span className="shrink-0 text-[12.5px] font-medium text-[var(--color-fg)]">{t('plan.title')}</span>
        <span className="min-w-0 flex-1 truncate text-[12px] text-[var(--color-fg-subtle)]">{t('plan.steps', { count: plan.steps.length })}</span>
        <span className={cn('inline-flex h-5 shrink-0 items-center gap-1 rounded-full px-2 text-[11px] font-medium', DECISION_TONE[plan.decision])}>
          {plan.decision === 'approved' && <Check size={11} aria-hidden />}{decision}
        </span>
        <ChevronDown size={13} aria-hidden className={cn('shrink-0 text-[var(--color-fg-subtle)] transition-transform duration-150', open && 'rotate-180')} />
      </button>
      {open && (
        <div className="mt-0.5 rounded-[14px] bg-[var(--color-surface)] px-3 py-2.5 shadow-[var(--shadow-xs)]">
          {plan.summary && (
            <div className="mb-2.5 max-h-72 overflow-y-auto [&_.prose-aivory>:first-child]:mt-0 [&_.prose-aivory>:last-child]:mb-0" style={PLAN_PROSE}>
              <Markdown content={plan.summary} className="prose-full" />
            </div>
          )}
          <PlanSteps steps={plan.steps} />
        </div>
      )}
      {plan.feedback && (
        <p className="flex items-start gap-1.5 px-2.5 pb-1.5 pt-1.5 text-[12.5px] leading-snug text-[var(--color-fg-muted)]">
          <MessageSquare size={12} aria-hidden className="mt-[3px] shrink-0" />
          <span className="min-w-0 flex-1 whitespace-pre-wrap [overflow-wrap:anywhere]">{plan.feedback}</span>
        </p>
      )}
    </section>
  )
}
