import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Check, MessageCircleQuestion } from '@/components/icons'
import { Button } from '@/components/ui/button'
import type { WorkQuestion, WorkQuestionAnswer } from '@/lib/desktop-agent'
import { cn } from '@/lib/utils'

/**
 * A question the agent asked with ask_user, docked above the composer. Several
 * questions page like tabs; options pick with a click or their number key, and
 * a free answer is always possible. The run continues once it is answered.
 */
export function WorkQuestionCard({ request, onAnswer }: {
  request: WorkQuestion
  onAnswer: (id: string, answers: WorkQuestionAnswer[] | null) => Promise<void>
}) {
  const { t } = useTranslation('work')
  const count = request.questions.length
  const [index, setIndex] = useState(0)
  const [answers, setAnswers] = useState<WorkQuestionAnswer[]>(() => request.questions.map(() => ({ selected: [], text: '' })))
  const [busy, setBusy] = useState<'answer' | 'skip' | null>(null)
  const item = request.questions[index]
  const answer = answers[index]
  const answered = (value: WorkQuestionAnswer) => value.selected.length > 0 || Boolean(value.text?.trim())
  const complete = answers.every(answered)

  const update = (patch: Partial<WorkQuestionAnswer>) => {
    setAnswers((current) => current.map((value, position) => position === index ? { ...value, ...patch } : value))
  }
  const toggle = (label: string) => {
    if (item.multiSelect) {
      update({ selected: answer.selected.includes(label) ? answer.selected.filter((value) => value !== label) : [...answer.selected, label] })
    } else {
      update({ selected: answer.selected[0] === label ? [] : [label] })
    }
  }
  const send = async (value: WorkQuestionAnswer[] | null) => {
    if (busy) return
    setBusy(value ? 'answer' : 'skip')
    try {
      await onAnswer(request.id, value && value.map(({ selected, text }) => ({ selected, ...(text?.trim() ? { text: text.trim() } : {}) })))
    } finally { setBusy(null) }
  }
  const next = () => {
    if (!answered(answer)) return
    if (index < count - 1) setIndex(index + 1)
    else if (complete) void send(answers)
  }

  return (
    <section aria-label={t('questions.title')} data-work-question
      onKeyDown={(event) => {
        if (event.target instanceof HTMLTextAreaElement || event.metaKey || event.ctrlKey || event.altKey) return
        const option = item.options[Number(event.key) - 1]
        if (option) { event.preventDefault(); toggle(option.label) }
      }}
      className="rounded-[18px] bg-[var(--color-surface)] p-3 shadow-[var(--shadow-md)]">
      <div className="flex items-start gap-2.5">
        <span className="inline-flex size-7 shrink-0 items-center justify-center rounded-[9px] bg-[var(--color-accent-soft)] text-[var(--color-accent)]">
          <MessageCircleQuestion size={15} aria-hidden />
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex min-h-7 flex-wrap items-center gap-x-2 gap-y-1">
            <span className="text-[12px] font-medium text-[var(--color-fg-muted)]">{t('questions.title')}</span>
            {count > 1 && (
              <div role="tablist" aria-label={t('questions.title')} className="flex flex-wrap items-center gap-1">
                {request.questions.map((question, position) => (
                  <button key={position} type="button" role="tab" aria-selected={position === index}
                    onClick={() => setIndex(position)}
                    className={cn('interactive inline-flex h-6 items-center gap-1 rounded-full px-2.5 text-[11.5px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)]',
                      position === index ? 'bg-[var(--color-accent-soft)] font-medium text-[var(--color-accent)]' : 'bg-[var(--color-bg-muted)] text-[var(--color-fg-muted)] hover:text-[var(--color-fg)]')}>
                    {answered(answers[position]) && <Check size={11} aria-hidden />}
                    {question.header || t('questions.number', { number: position + 1 })}
                  </button>
                ))}
              </div>
            )}
          </div>
          <p role="status" className="mt-0.5 whitespace-pre-wrap text-[14px] font-medium leading-relaxed text-[var(--color-fg)] [overflow-wrap:anywhere]">{item.question}</p>
          {item.multiSelect && <p className="mt-0.5 text-[12px] text-[var(--color-fg-muted)]">{t('questions.multi')}</p>}
        </div>
      </div>

      {item.options.length > 0 && (
        <div role={item.multiSelect ? 'group' : 'radiogroup'} aria-label={item.question} className="mt-2.5 grid gap-1.5">
          {item.options.map((option, position) => {
            const selected = answer.selected.includes(option.label)
            return (
              <button key={option.label} type="button" role={item.multiSelect ? 'checkbox' : 'radio'} aria-checked={selected}
                data-work-question-option={option.label} onClick={() => toggle(option.label)}
                className={cn('interactive group flex w-full items-start gap-2.5 rounded-[12px] px-3 py-2 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)]',
                  selected ? 'bg-[var(--color-accent-soft)]' : 'bg-[var(--color-bg-muted)] hover:bg-[var(--color-tool-idle)]')}>
                <span aria-hidden className={cn('mt-[1px] inline-flex size-5 shrink-0 items-center justify-center text-[11px] font-semibold tabular-nums',
                  item.multiSelect ? 'rounded-[6px]' : 'rounded-full',
                  selected ? 'bg-[var(--color-accent)] text-[var(--color-fg-inverted)]' : 'bg-[var(--color-surface)] text-[var(--color-fg-muted)] shadow-[var(--shadow-xs)]')}>
                  {selected ? <Check size={12} /> : position + 1}
                </span>
                <span className="min-w-0 flex-1">
                  <span className={cn('block text-[13.5px] leading-5', selected ? 'font-medium text-[var(--color-fg)]' : 'text-[var(--color-fg)]')}>{option.label}</span>
                  {option.description && <span className="mt-0.5 block text-[12.5px] leading-snug text-[var(--color-fg-muted)]">{option.description}</span>}
                </span>
              </button>
            )
          })}
        </div>
      )}

      <textarea
        rows={1}
        value={answer.text ?? ''}
        maxLength={4000}
        aria-label={t('questions.other')}
        placeholder={item.options.length ? t('questions.otherPlaceholder') : t('questions.answerPlaceholder')}
        onChange={(event) => update({ text: event.target.value })}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); next() }
        }}
        className="mt-2 block max-h-28 min-h-9 w-full resize-none rounded-[12px] bg-[var(--color-bg-muted)] px-3 py-2 text-[13px] leading-relaxed text-[var(--color-fg)] [field-sizing:content] placeholder:text-[var(--color-fg-subtle)] focus-visible:bg-[var(--color-surface)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)]"
      />

      <div className="mt-2.5 flex items-center gap-1.5">
        <Button type="button" size="sm" variant="ghost" disabled={busy !== null} loading={busy === 'skip'} onClick={() => void send(null)}
          data-work-question-action="skip" className="mr-auto text-[var(--color-fg-muted)]">
          {t('questions.skip')}
        </Button>
        {count > 1 && index > 0 && (
          <Button type="button" size="sm" variant="ghost" disabled={busy !== null} onClick={() => setIndex(index - 1)}>{t('questions.back')}</Button>
        )}
        {index < count - 1 ? (
          <Button type="button" size="sm" variant="secondary" disabled={busy !== null || !answered(answer)} onClick={next} data-work-question-action="next">
            {t('questions.next')}
          </Button>
        ) : (
          <Button type="button" size="sm" disabled={busy !== null || !complete} loading={busy === 'answer'} onClick={() => void send(answers)} data-work-question-action="submit">
            {t('questions.submit')}
          </Button>
        )}
      </div>
    </section>
  )
}
