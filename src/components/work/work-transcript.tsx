import { memo, useMemo, useState, type CSSProperties, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { AlertTriangle, Brain, ChevronDown, ChevronRight, CircleCheck, CircleX, FileText, Folder, Loader2, Pencil, Search, Terminal, Wrench, type IconComponent } from '@/components/icons'
import { Markdown } from '@/components/chat/markdown'
import type { WorkBlock, WorkMessage, WorkSessionView, WorkStream, WorkStreamTool } from '@/lib/desktop-agent'
import { buildTurns, splitTurn, type WorkTurn } from './work-model'
import { GitDiffView } from './workspace/git-diff-view'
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
}

export function WorkTranscript({ view, stream }: WorkTranscriptProps) {
  const turns = useMemo(() => buildTurns(view.messages), [view.messages])
  const tools = useMemo(() => Object.fromEntries(stream.tools.map((tool) => [tool.toolCallId, tool])), [stream.tools])
  return (
    <div className="flex flex-col gap-9">
      {turns.map((turn, index) => {
        const current = index === turns.length - 1 && view.running
        return <TurnView key={turn.key} turn={turn} live={current ? stream.message : null} running={current} tools={tools} />
      })}
    </div>
  )
}

const TurnView = memo(function TurnView({ turn, live, running, tools }: {
  turn: WorkTurn
  live: WorkMessage | null
  running: boolean
  tools: Record<string, WorkStreamTool>
}) {
  const { t } = useTranslation('work')
  const { steps, answer } = splitTurn(turn, live)
  const [open, setOpen] = useState<boolean | null>(null)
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
      {turn.user ? <UserBubble message={turn.user} /> : null}

      {steps.length > 0 ? (
        <div className="flex flex-col gap-1">
          <button
            type="button"
            aria-expanded={expanded}
            onClick={() => setOpen(!expanded)}
            className="inline-flex w-fit items-center gap-1.5 rounded-[8px] px-1.5 py-1 text-[13px] text-[var(--color-fg-muted)] interactive hover:bg-[var(--color-bg-muted)] hover:text-[var(--color-fg)]"
          >
            {running ? <Loader2 size={13} aria-hidden className="animate-spin" /> : null}
            <span>{label}</span>
            {expanded ? <ChevronDown size={13} aria-hidden /> : <ChevronRight size={13} aria-hidden />}
          </button>
          {expanded ? (
            <ol className="ml-2 flex flex-col gap-1 border-l border-[var(--color-border-subtle)] pl-3">
              {steps.map((step) => (
                <li key={step.key}>
                  {step.type === 'tool' ? (
                    <ToolStep block={step.block} result={step.block.toolCallId ? turn.results[step.block.toolCallId] : undefined} live={step.block.toolCallId ? tools[step.block.toolCallId] : undefined} turnRunning={running} />
                  ) : step.type === 'thinking' ? (
                    <ThinkingStep block={step.block} />
                  ) : (
                    // Narration between tool calls is secondary: the prose rule is
                    // unlayered, so its size and colour are scoped through tokens.
                    <div style={NARRATION_STYLE}><Markdown content={step.block.text} className="prose-full" /></div>
                  )}
                </li>
              ))}
            </ol>
          ) : null}
        </div>
      ) : null}

      {answerText ? <Markdown content={answerText} live={answer === live} className="prose-full" /> : null}

      {running && !answerText && steps.length === 0 ? (
        <p className="inline-flex items-center gap-2 text-[13px] text-[var(--color-fg-muted)]">
          <Loader2 size={13} aria-hidden className="animate-spin" />
          {t('session.working')}
        </p>
      ) : null}

      {last?.error ? (
        <p role="alert" className="flex items-start gap-2 rounded-[10px] bg-[var(--color-danger-soft,var(--color-bg-muted))] px-3 py-2 text-[13px] text-[var(--color-danger)]">
          <AlertTriangle size={14} aria-hidden className="mt-0.5 shrink-0" />
          <span className="min-w-0 break-words">{last.error}</span>
        </p>
      ) : null}

      {!running && last?.stopReason === 'aborted' ? <p className="text-[12.5px] text-[var(--color-fg-subtle)]">{t('session.aborted')}</p> : null}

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

function UserBubble({ message }: { message: WorkMessage }) {
  const { t } = useTranslation('work')
  const text = textOf(message)
  const images = message.blocks.filter((block) => block.kind === 'image').length
  return (
    <div className="flex justify-end">
      <div className="max-w-[85%] whitespace-pre-wrap break-words rounded-[16px] bg-[var(--color-bg-muted)] px-4 py-2.5 text-[15px] leading-6 text-[var(--color-fg)]">
        {text}
        {images > 0 ? <span className="ml-1 text-[var(--color-fg-subtle)]">{t('session.imagePlaceholder')}</span> : null}
      </div>
    </div>
  )
}

function ThinkingStep({ block }: { block: WorkBlock }) {
  const { t } = useTranslation('work')
  const [open, setOpen] = useState(false)
  if (block.redacted) {
    return <p className="inline-flex items-center gap-1.5 py-1 text-[12.5px] text-[var(--color-fg-subtle)]"><Brain size={13} aria-hidden />{t('session.redacted')}</p>
  }
  return (
    <div className="py-0.5">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className="inline-flex items-center gap-1.5 rounded-[6px] py-1 text-[12.5px] text-[var(--color-fg-muted)] hover:text-[var(--color-fg)]"
      >
        <Brain size={13} aria-hidden />
        {t('session.thought')}
        {open ? <ChevronDown size={12} aria-hidden /> : <ChevronRight size={12} aria-hidden />}
      </button>
      <p className={cn('whitespace-pre-wrap break-words text-[13px] leading-6 text-[var(--color-fg-subtle)]', !open && 'line-clamp-2')}>{block.text}</p>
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
  const name = block.toolName ?? ''
  const Icon = TOOL_ICONS[name] ?? Wrench
  const status = result ? (result.isError ? 'error' : 'done') : live?.status ?? (turnRunning ? 'running' : 'idle')
  const output = result ? textOf(result) : live?.output ?? ''
  const shell = name === 'bash' || name === 'pwsh'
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
      </button>
      {open ? (
        <div className="ml-6 mt-1 overflow-hidden rounded-[10px] border border-[var(--color-border-subtle)] bg-[var(--color-surface-sunken,var(--color-bg-muted))] font-mono text-[12px] leading-5">
          <div className="border-b border-[var(--color-border-subtle)] px-3 py-2">
            <div className="mb-1 text-[12px] font-sans text-[var(--color-fg-subtle)]">{t('session.tool.input')}</div>
            <pre className="max-h-48 overflow-auto whitespace-pre-wrap break-words text-[var(--color-fg)]">{shell && block.summary ? `$ ${block.summary}` : prettyArgs(block.text)}</pre>
          </div>
          {result?.patch ? <div className="p-2"><GitDiffView value={{ kind: 'text', patch: result.patch }} /></div> : <div className="px-3 py-2">
            <div className="mb-1 text-[12px] font-sans text-[var(--color-fg-subtle)]">{t('session.tool.output')}</div>
            <pre className={cn('max-h-72 overflow-auto whitespace-pre-wrap break-words', status === 'error' ? 'text-[var(--color-danger)]' : 'text-[var(--color-fg)]')}>
              {output || (status === 'running' ? t('session.tool.running') : '—')}
            </pre>
          </div>}
        </div>
      ) : null}
    </div>
  )
}
