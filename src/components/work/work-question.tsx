import { useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Check, MessageCircleQuestion, Puzzle } from '@/components/icons'
import { Button } from '@/components/ui/button'
import type { WorkQuestion, WorkQuestionAnswer } from '@/lib/desktop-agent'
import { cn } from '@/lib/utils'

/**
 * A question the agent asked with ask_user, docked above the composer. Several
 * questions page like tabs; options pick with a click or their number key, and
 * a free answer is always possible. The run continues once it is answered.
 *
 * Extensions ask through the same card (Pi's ctx.ui dialogs): a choice without
 * free text, yes/no, a line of text, or a multi-line editor.
 */
export function WorkQuestionCard({ request, onAnswer }: {
  request: WorkQuestion
  onAnswer: (id: string, answers: WorkQuestionAnswer[] | null) => Promise<void>
}) {
  const { t } = useTranslation('work')
  const count = request.questions.length
  const [index, setIndex] = useState(0)
  const [answers, setAnswers] = useState<WorkQuestionAnswer[]>(() => request.questions.map((question) => ({ selected: [], text: question.prefill ?? '' })))
  const extension = request.source === 'extension'
  const [busy, setBusy] = useState<'answer' | 'skip' | null>(null)
  const questionText = useRef<HTMLParagraphElement>(null)
  const item = request.questions[index]
  const answer = answers[index]
  const textOnly = item.kind === 'input' || item.kind === 'editor'
  const showText = item.allowText !== false
  // An extension's text prompt accepts an empty answer; cancelling is the skip button.
  const answered = (value: WorkQuestionAnswer, position = index) => {
    const kind = request.questions[position]?.kind
    return kind === 'input' || kind === 'editor' || value.selected.length > 0 || Boolean(value.text?.trim())
  }
  const complete = answers.every((value, position) => answered(value, position))
  // An extension's single choice is answered by one click, so it needs no send
  // button; a yes/no needs no cancel either, since "no" is the same answer.
  const oneClick = extension && count === 1 && !showText && !item.multiSelect && item.options.length > 0
  const showSkip = !(oneClick && item.kind === 'confirm')
  const optionLabel = (label: string) => item.kind === 'confirm' && (label === 'yes' || label === 'no') ? t(label === 'yes' ? 'questions.yes' : 'questions.no') : label

  const update = (patch: Partial<WorkQuestionAnswer>) => {
    setAnswers((current) => current.map((value, position) => position === index ? { ...value, ...patch } : value))
  }
  const send = async (value: WorkQuestionAnswer[] | null) => {
    if (busy) return
    setBusy(value ? 'answer' : 'skip')
    try {
      await onAnswer(request.id, value && value.map(({ selected, text }, position) => {
        const kind = request.questions[position]?.kind
        // An editor keeps its text exactly; an input may be empty.
        if (kind === 'editor') return { selected: [], text: text ?? '' }
        if (kind === 'input') return { selected: [], text: (text ?? '').trim() }
        return { selected, ...(text?.trim() ? { text: text.trim() } : {}) }
      }))
    } finally { setBusy(null) }
  }
  const goToQuestion = (position: number) => {
    setIndex(position)
    questionText.current?.focus()
  }
  const next = (updatedAnswers: WorkQuestionAnswer[]) => {
    if (busy || !answered(updatedAnswers[index])) return
    if (index < count - 1) goToQuestion(index + 1)
    else if (updatedAnswers.every((value, position) => answered(value, position))) void send(updatedAnswers)
  }
  const choose = (label: string) => {
    if (busy) return
    if (item.multiSelect) {
      update({ selected: answer.selected.includes(label) ? answer.selected.filter((value) => value !== label) : [...answer.selected, label] })
      return
    }
    const updatedAnswers = answers.map((value, position) => position === index ? { ...value, selected: [label] } : value)
    setAnswers(updatedAnswers)
    if (count === 1 || index < count - 1) next(updatedAnswers)
  }

  return (
    <section aria-label={extension ? t('questions.extensionTitle') : t('questions.title')} data-work-question={extension ? 'extension' : 'agent'}
      onKeyDown={(event) => {
        if (event.target instanceof HTMLTextAreaElement || event.metaKey || event.ctrlKey || event.altKey || event.repeat || event.nativeEvent.isComposing) return
        const option = item.options[Number(event.key) - 1]
        if (option) { event.preventDefault(); choose(option.label) }
      }}
      className="rounded-[18px] bg-[var(--color-surface)] p-3 shadow-[var(--shadow-md)]">
      <div className="flex items-start gap-2.5">
        <span className="inline-flex size-7 shrink-0 items-center justify-center rounded-[9px] bg-[var(--color-accent-soft)] text-[var(--color-accent)]">
          {extension ? <Puzzle size={15} aria-hidden /> : <MessageCircleQuestion size={15} aria-hidden />}
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex min-h-7 flex-wrap items-center gap-x-2 gap-y-1">
            <span className="text-[12px] font-medium text-[var(--color-fg-muted)]">{extension ? t('questions.extensionTitle') : t('questions.title')}</span>
            {count > 1 && (
              <div role="tablist" aria-label={t('questions.title')} className="flex flex-wrap items-center gap-1">
                {request.questions.map((question, position) => (
                  <button key={position} type="button" role="tab" aria-selected={position === index}
                    disabled={busy !== null} onClick={() => setIndex(position)}
                    className={cn('interactive inline-flex h-6 items-center gap-1 rounded-full px-2.5 text-[11.5px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)]',
                      position === index ? 'bg-[var(--color-accent-soft)] font-medium text-[var(--color-accent)]' : 'bg-[var(--color-bg-muted)] text-[var(--color-fg-muted)] hover:text-[var(--color-fg)]')}>
                    {answered(answers[position]) && <Check size={11} aria-hidden />}
                    {question.header || t('questions.number', { number: position + 1 })}
                  </button>
                ))}
              </div>
            )}
          </div>
          <p ref={questionText} tabIndex={-1} role="status" className="mt-0.5 whitespace-pre-wrap text-[14px] font-medium leading-relaxed text-[var(--color-fg)] outline-none [overflow-wrap:anywhere]">{item.question}</p>
          {item.detail && <p className="mt-0.5 whitespace-pre-wrap text-[13px] leading-relaxed text-[var(--color-fg-muted)] [overflow-wrap:anywhere]">{item.detail}</p>}
          {item.multiSelect && <p className="mt-0.5 text-[12px] text-[var(--color-fg-muted)]">{t('questions.multi')}</p>}
        </div>
      </div>

      {item.options.length > 0 && (
        <div role={item.multiSelect ? 'group' : 'radiogroup'} aria-label={item.question} className="mt-2.5 grid gap-1.5">
          {item.options.map((option, position) => {
            const selected = answer.selected.includes(option.label)
            return (
              <button key={option.label} type="button" role={item.multiSelect ? 'checkbox' : 'radio'} aria-checked={selected}
                data-work-question-option={option.label} disabled={busy !== null} onClick={() => choose(option.label)}
                className={cn('interactive group flex w-full items-start gap-2.5 rounded-[12px] px-3 py-2 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)]',
                  selected ? 'bg-[var(--color-accent-soft)]' : 'bg-[var(--color-bg-muted)] hover:bg-[var(--color-tool-idle)]')}>
                <span aria-hidden className={cn('mt-[1px] inline-flex size-5 shrink-0 items-center justify-center text-[11px] font-semibold tabular-nums',
                  item.multiSelect ? 'rounded-[6px]' : 'rounded-full',
                  selected ? 'bg-[var(--color-accent)] text-[var(--color-fg-inverted)]' : 'bg-[var(--color-surface)] text-[var(--color-fg-muted)] shadow-[var(--shadow-xs)]')}>
                  {selected ? <Check size={12} /> : position + 1}
                </span>
                <span className="min-w-0 flex-1">
                  <span className={cn('block text-[13.5px] leading-5', selected ? 'font-medium text-[var(--color-fg)]' : 'text-[var(--color-fg)]')}>{optionLabel(option.label)}</span>
                  {option.description && <span className="mt-0.5 block text-[12.5px] leading-snug text-[var(--color-fg-muted)]">{option.description}</span>}
                </span>
              </button>
            )
          })}
        </div>
      )}

      {showText && (
        <textarea
          rows={item.kind === 'editor' ? 8 : 1}
          value={answer.text ?? ''}
          maxLength={item.maxText ?? 4000}
          readOnly={busy !== null}
          spellCheck={item.kind === 'editor' ? false : undefined}
          aria-label={textOnly ? item.question : t('questions.other')}
          placeholder={item.placeholder || (item.options.length ? t('questions.otherPlaceholder') : t('questions.answerPlaceholder'))}
          onChange={(event) => update({ text: event.target.value })}
          onKeyDown={(event) => {
            if (event.key !== 'Enter' || event.nativeEvent.isComposing) return
            // The editor takes new lines; ⌘/Ctrl+Enter sends it.
            if (item.kind === 'editor' ? (event.metaKey || event.ctrlKey) : !event.shiftKey) { event.preventDefault(); next(answers) }
          }}
          className={cn('mt-2 block w-full rounded-[12px] bg-[var(--color-bg-muted)] px-3 py-2 text-[13px] leading-relaxed text-[var(--color-fg)] placeholder:text-[var(--color-fg-subtle)] focus-visible:bg-[var(--color-surface)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)]',
            item.kind === 'editor' ? 'max-h-[40vh] min-h-40 resize-y font-mono text-[12.5px]' : 'max-h-28 min-h-9 resize-none [field-sizing:content]')}
        />
      )}

      {(showSkip || !oneClick) && <div className="mt-2.5 flex items-center gap-1.5">
        {showSkip && (
          <Button type="button" size="sm" variant="ghost" disabled={busy !== null} loading={busy === 'skip'} onClick={() => void send(null)}
            data-work-question-action="skip" className="mr-auto text-[var(--color-fg-muted)]">
            {extension ? t('questions.cancel') : t('questions.skip')}
          </Button>
        )}
        {count > 1 && index > 0 && (
          <Button type="button" size="sm" variant="ghost" disabled={busy !== null} onClick={() => goToQuestion(index - 1)}>{t('questions.back')}</Button>
        )}
        {oneClick ? null : index < count - 1 ? (
          <Button type="button" size="sm" variant="secondary" disabled={busy !== null || !answered(answer)} onClick={() => next(answers)} data-work-question-action="next">
            {t('questions.next')}
          </Button>
        ) : (
          <Button type="button" size="sm" disabled={busy !== null || !complete} loading={busy === 'answer'} onClick={() => void send(answers)} data-work-question-action="submit">
            {t('questions.submit')}
          </Button>
        )}
      </div>}
    </section>
  )
}
