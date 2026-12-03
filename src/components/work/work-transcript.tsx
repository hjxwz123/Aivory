import { memo, useId, useMemo, useState, type CSSProperties, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { AlertTriangle, Brain, ChevronLeft, ChevronRight, CircleCheck, CircleX, FileText, Folder, Loader2, Pencil, RefreshCw, Search, Terminal, Wrench, type IconComponent } from '@/components/icons'
import { Markdown } from '@/components/chat/markdown'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import actionStyles from '@/components/chat/message-actions.module.css'
import type { WorkBlock, WorkInterruptedTurn, WorkMessage, WorkMessageBranches, WorkSessionView, WorkStream, WorkStreamTool } from '@/lib/desktop-agent'
import { buildTurns, splitTurn, type WorkTurn } from './work-model'
import { GitDiffView } from './workspace/git-diff-view'
import { continuousRadius } from '@/lib/continuous-corners'
import { cn } from '@/lib/utils'


function textOf(message: WorkMessage | null | undefined, kind: WorkBlock['kind'] = 'text'): string {
  return message ? message.blocks.filter((block) => block.kind === kind).map((block) => block.text).join('\n\n') : ''
}

const NARRATION_STYLE = { '--text-base': '13.5px', '--color-fg': 'var(--color-fg-muted)' } as CSSProperties

const TOOL_ICONS: Record<string, IconComponent> = {
  bash: Terminal, pwsh: Terminal, read: FileText, write: Pencil, edit: Pencil, grep: Search, find: Search, glob: Search, ls: Folder,
}

function prettyArgs(text: string): string {
  try { return JSON.stringify(JSON.parse(text), null, 2) } catch { return text }
}

interface WorkTranscriptProps {
  view: WorkSessionView
  stream: WorkStream
  onSwitchBranch?: (userId: string) => void
  onEdit?: (userId: string, text: string) => Promise<boolean>
  onRetry?: () => void
}

export function WorkTranscript({ view, stream, onSwitchBranch, onEdit, onRetry }: WorkTranscriptProps) {
  const turns = useMemo(() => buildTurns(view.messages), [view.messages])
  const tools = useMemo(() => Object.fromEntries(stream.tools.map((tool) => [tool.toolCallId, tool])), [stream.tools])
  return (
    <div className="flex flex-col gap-9">
      {turns.map((turn, index) => {
        const current = index === turns.length - 1 && view.running
        const retry = view.retry?.userId === turn.user?.id ? view.retry ?? undefined : undefined
        return <TurnView key={turn.key} turn={turn} live={current ? stream.message : null} running={current} tools={tools}
          retry={retry} branch={turn.user ? view.branches?.[turn.user.id] : undefined} disabled={view.running || view.readOnly}
          onSwitchBranch={onSwitchBranch} onEdit={onEdit} onRetry={onRetry} />
      })}
    </div>
  )
}

const TurnView = memo(function TurnView({ turn, live, running, tools, retry, branch, disabled, onSwitchBranch, onEdit, onRetry }: {
  turn: WorkTurn
  live: WorkMessage | null
  running: boolean
  tools: Record<string, WorkStreamTool>
  retry?: WorkInterruptedTurn
  branch?: WorkMessageBranches
  disabled: boolean
  onSwitchBranch?: WorkTranscriptProps['onSwitchBranch']
  onEdit?: WorkTranscriptProps['onEdit']
  onRetry?: WorkTranscriptProps['onRetry']
}) {
  const { t } = useTranslation('work')
  const { steps, answer } = splitTurn(turn, live)
  const [open, setOpen] = useState<boolean | null>(null)
  const processId = useId()
  const expanded = open ?? running
  const last = turn.assistants.at(-1)
  const toolCount = steps.filter((step) => step.type === 'tool').length
  const textCount = steps.filter((step) => step.type === 'text').length
  const tokens = turn.assistants.reduce((total, message) => total + (message.usage?.totalTokens ?? 0), 0)
  const answerText = textOf(answer)

  const label = [
    toolCount > 0 ? t('session.process.tools', { count: toolCount }) : '',
    textCount > 0 ? t('session.process.messages', { count: textCount }) : '',
  ].filter(Boolean).join(' · ') || t('session.process.thinking')

  return (
    <section className="flex flex-col gap-3" data-work-turn>
      {turn.user ? <UserBubble message={turn.user} branch={branch} disabled={disabled} onSwitchBranch={onSwitchBranch} onEdit={onEdit} /> : null}

      {steps.length > 0 ? (
        <div className="flex flex-col gap-1">
          <button
            type="button"
            aria-expanded={expanded}
            aria-controls={processId}
            onClick={() => setOpen(!expanded)}
            className="inline-flex w-fit items-center gap-1.5 rounded-[8px] px-1.5 py-1 text-[13px] text-[var(--color-fg-muted)] interactive hover:bg-[var(--color-bg-muted)] hover:text-[var(--color-fg)]"
          >
            {running ? <Loader2 size={13} aria-hidden className="animate-spin" /> : null}
            <span>{label}</span>
            <DisclosureArrow open={expanded} />
          </button>
          <DisclosureContent open={expanded} id={processId}>
            <ol className="ml-1.5 mt-1.5 flex min-w-0 flex-col gap-1 pl-3.5">
              {steps.map((step) => (
                <li key={step.key}>
                  {step.type === 'tool' ? (
                    <ToolStep block={step.block} result={step.block.toolCallId ? turn.results[step.block.toolCallId] : undefined} live={step.block.toolCallId ? tools[step.block.toolCallId] ?? retry?.tools?.find(({ toolCallId }) => toolCallId === step.block.toolCallId) : undefined} turnRunning={running} />
                  ) : step.type === 'thinking' ? (
                    <ThinkingStep block={step.block} running={running} />
                  ) : (
                    // Narration between tool calls is secondary: the prose rule is
                    // unlayered, so its size and colour are scoped through tokens.
                    <div style={NARRATION_STYLE}><Markdown content={step.block.text} className="prose-full" /></div>
                  )}
                </li>
              ))}
            </ol>
          </DisclosureContent>
        </div>
      ) : null}

      {answerText ? <Markdown content={answerText} live={answer === live} className="prose-full" /> : null}

      {running && !answerText && steps.length === 0 ? (
        <p className="inline-flex items-center gap-2 text-[13px] text-[var(--color-fg-muted)]">
          <Loader2 size={13} aria-hidden className="animate-spin" />
          {t('session.working')}
        </p>
      ) : null}

      {retry?.error || last?.error ? (
        <p role="alert" className="flex items-start gap-2 rounded-[10px] bg-[var(--color-danger-soft,var(--color-bg-muted))] px-3 py-2 text-[13px] text-[var(--color-danger)]">
          <AlertTriangle size={14} aria-hidden className="mt-0.5 shrink-0" />
          <span className="min-w-0 break-words">{retry?.error || last?.error}</span>
        </p>
      ) : null}

      {!running && (retry?.status === 'aborted' || last?.stopReason === 'aborted') ? <p className="text-[12.5px] text-[var(--color-fg-subtle)]">{t('session.aborted')}</p> : null}
      {retry && onRetry && !disabled && (
        <Button size="sm" variant="secondary" className="self-start" onClick={onRetry} leadingIcon={<RefreshCw size={14} aria-hidden />}>
          {t('session.retryRequest')}
        </Button>
      )}

      {!running && tokens > 0 ? (
        <p className="text-[12px] text-[var(--color-fg-subtle)] tabular-nums">
          {[last?.model, t('session.tokens', { count: tokens, formatted: tokens.toLocaleString() })].filter(Boolean).join(' · ')}
        </p>
      ) : null}

      {turn.notices.some((notice) => notice.kind === 'compaction') ? (
        <p className="text-center text-[12px] text-[var(--color-fg-subtle)]">{t('session.compacted')}</p>
      ) : null}
    </section>
  )
})

function UserBubble({ message, branch, disabled, onSwitchBranch, onEdit }: {
  message: WorkMessage
  branch?: WorkMessageBranches
  disabled: boolean
  onSwitchBranch?: WorkTranscriptProps['onSwitchBranch']
  onEdit?: WorkTranscriptProps['onEdit']
}) {
  const { t } = useTranslation(['work', 'chat'])
  const text = textOf(message)
  const [draft, setDraft] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const images = message.blocks.some((block) => block.kind === 'image')
  const canEdit = onEdit && message.id !== 'pending-user'
  const sendEdit = async () => {
    if (!canEdit || draft === null || disabled || saving) return
    setSaving(true)
    try { if (await onEdit(message.id, draft.trim())) setDraft(null) } finally { setSaving(false) }
  }
  const switchBranch = (delta: number) => {
    if (!branch || !onSwitchBranch) return
    onSwitchBranch(branch.siblings[(branch.index + delta + branch.siblings.length) % branch.siblings.length])
  }
  return (
    <div className="flex flex-col items-end">
      {draft === null ? (
        <div style={continuousRadius(18)} className="w-fit max-w-[85%] whitespace-pre-wrap break-words bg-[var(--color-user-bubble)] px-4 py-2.5 text-[length:var(--text-chat-body)] leading-relaxed text-[var(--color-fg)]">
          {text}
          {images && <span className="ml-1 text-[var(--color-fg-subtle)]">{t('work:session.imagePlaceholder')}</span>}
        </div>
      ) : (
        <form className="flex w-full max-w-[85%] flex-col gap-2" onSubmit={(event) => { event.preventDefault(); void sendEdit() }}>
          <Textarea autoFocus value={draft} maxLength={100_000} onChange={(event) => setDraft(event.target.value)} aria-label={t('chat:actions.edit')} />
          <div className="flex justify-end gap-2">
            <Button size="sm" variant="ghost" type="button" onClick={() => setDraft(null)}>{t('work:settings.cancel')}</Button>
            <Button size="sm" type="submit" loading={saving} disabled={disabled || draft.trim() === text || (!draft.trim() && !images)}>{t('work:session.editAndSend')}</Button>
          </div>
        </form>
      )}
      <div className="mt-1 flex items-center justify-end gap-1">
        {branch && branch.siblings.length > 1 && onSwitchBranch && (
          <span data-message-branch role="group" className={actionStyles.branch} aria-label={t('chat:actions.branch')}>
            <button type="button" disabled={disabled} aria-label={t('chat:actions.prevBranch')} className={actionStyles.branchButton} onClick={() => switchBranch(-1)}>
              <ChevronLeft size={13} aria-hidden />
            </button>
            <span className={actionStyles.count}><span className={actionStyles.current}>{branch.index + 1}</span>/<span>{branch.siblings.length}</span></span>
            <button type="button" disabled={disabled} aria-label={t('chat:actions.nextBranch')} className={actionStyles.branchButton} onClick={() => switchBranch(1)}>
              <ChevronRight size={13} aria-hidden />
            </button>
          </span>
        )}
        {canEdit && draft === null && (
          <button type="button" className={actionStyles.branchButton} disabled={disabled} aria-label={t('chat:actions.edit')} title={t('chat:actions.edit')} onClick={() => setDraft(text)}>
            <Pencil size={13} aria-hidden />
          </button>
        )}
      </div>
    </div>
  )
}

function DisclosureArrow({ open }: { open: boolean }) {
  return <ChevronRight size={13} aria-hidden className={cn('shrink-0 transition-transform duration-150 motion-reduce:transition-none', open && 'rotate-90')} />
}

function DisclosureContent({ id, open, children }: { id: string; open: boolean; children: ReactNode }) {
  return (
    <div id={id} inert={!open} aria-hidden={!open || undefined} className={cn(
      'grid min-w-0 transition-[grid-template-rows,opacity] duration-200 ease-out motion-reduce:transition-none',
      open ? 'grid-rows-[1fr] opacity-100' : 'grid-rows-[0fr] opacity-0',
    )}>
      <div className="min-h-0 min-w-0 overflow-hidden">{children}</div>
    </div>
  )
}

function ThinkingStep({ block, running }: { block: WorkBlock; running: boolean }) {
  const { t } = useTranslation('work')
  const [open, setOpen] = useState<boolean | null>(null)
  const expanded = open ?? running
  const id = useId()
  if (block.redacted) {
    return <p className="inline-flex items-center gap-1.5 py-1 text-[12.5px] text-[var(--color-fg-subtle)]"><Brain size={13} aria-hidden />{t('session.redacted')}</p>
  }
  return (
    <div className="py-0.5">
      <button
        type="button"
        aria-expanded={expanded}
        aria-controls={id}
        onClick={() => setOpen(!expanded)}
        className="inline-flex items-center gap-1.5 rounded-[6px] py-1 text-[12.5px] text-[var(--color-fg-muted)] hover:text-[var(--color-fg)]"
      >
        <Brain size={13} aria-hidden />
        {t('session.thought')}
        <DisclosureArrow open={expanded} />
      </button>
      <DisclosureContent id={id} open={expanded}>
        <div style={NARRATION_STYLE}><Markdown content={block.text} live={running} breaks className="prose-full" /></div>
      </DisclosureContent>
    </div>
  )
}

function ToolStep({ block, result, live, turnRunning }: {
  block: WorkBlock
  result?: WorkMessage
  live?: WorkStreamTool
  turnRunning: boolean
}) {
  const { t } = useTranslation('work')
  const [open, setOpen] = useState(false)
  const id = useId()
  const name = block.toolName ?? ''
  const Icon = TOOL_ICONS[name] ?? Wrench
  const status = result ? (result.isError ? 'error' : 'done') : live?.status ?? (turnRunning ? 'running' : 'idle')
  const output = result ? textOf(result) : live?.output ?? ''
  const shell = name === 'bash' || name === 'pwsh' || name === 'powershell'
  const title = t(`session.toolNames.${name}`, { defaultValue: name })
  let status_: ReactNode = null
  if (status === 'running') status_ = <Loader2 size={13} aria-hidden className="animate-spin text-[var(--color-fg-muted)]" />
  else if (status === 'error') status_ = <CircleX size={13} aria-label={t('session.tool.failed')} className="text-[var(--color-danger)]" />
  else if (status === 'done') status_ = <CircleCheck size={13} aria-hidden className="text-[var(--color-fg-subtle)]" />

  return (
    <div data-work-tool={name} data-state={status}>
      <button
        type="button"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => setOpen(!open)}
        className="flex w-full min-w-0 items-center gap-2 rounded-[8px] px-1.5 py-1 text-left text-[13px] interactive hover:bg-[var(--color-bg-muted)]"
      >
        <Icon size={14} aria-hidden className="shrink-0 text-[var(--color-fg-muted)]" />
        <span className="shrink-0 font-medium text-[var(--color-fg)]">{title}</span>
        {block.summary ? <span className="min-w-0 flex-1 truncate font-mono text-[12px] text-[var(--color-fg-muted)]">{block.summary}</span> : <span className="flex-1" />}
        {live?.durationMs != null && status !== 'running' ? (
          <span className="shrink-0 text-[12px] tabular-nums text-[var(--color-fg-subtle)]">{t('session.tool.duration', { seconds: (live.durationMs / 1000).toFixed(1) })}</span>
        ) : null}
        <span className="shrink-0">{status_}</span>
        <DisclosureArrow open={open} />
      </button>
      <DisclosureContent open={open} id={id}>
        <dl className="ml-6 mt-1.5 min-w-0 space-y-2.5 pb-1">
          <div>
            <dt className="mb-1 text-[12px] text-[var(--color-fg-subtle)]">{t('session.tool.input')}</dt>
            <dd><pre className="max-h-48 overflow-auto whitespace-pre-wrap rounded-[10px] bg-[var(--color-code-bg)] px-3 py-2 font-mono text-[11.5px] leading-relaxed [overflow-wrap:anywhere] text-[var(--color-code-fg)]">
              {shell && block.summary ? `$ ${block.summary}` : prettyArgs(block.text)}
            </pre></dd>
          </div>
          <div>
            <dt className="mb-1 text-[12px] text-[var(--color-fg-subtle)]">{t('session.tool.output')}</dt>
            <dd className="min-w-0">
              {result?.patch ? <GitDiffView value={{ kind: 'text', patch: result.patch }} /> : (
                <pre className={cn(
                  'max-h-72 overflow-auto whitespace-pre-wrap rounded-[10px] bg-[var(--color-code-bg)] px-3 py-2 font-mono text-[11.5px] leading-relaxed [overflow-wrap:anywhere]',
                  status === 'error' ? 'text-[var(--color-danger)]' : 'text-[var(--color-code-fg)]',
                )}>{output || (status === 'running' ? t('session.tool.running') : '—')}</pre>
              )}
            </dd>
          </div>
        </dl>
      </DisclosureContent>
    </div>
  )
}
