import { memo, useCallback, useEffect, useId, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import {
  AlertTriangle, AppWindow, Bot, Brain, Check, ChevronLeft, ChevronRight, CircleCheck, CircleX, Clock, CodeXml, Coins, Command, Copy, FileSearch, FileText, Folder, GitBranch,
  Github, Globe, History, Image as ImageIcon, Info, ListChecks, Loader2, Pencil, Puzzle, RefreshCw, Search, Terminal, Undo2, Waypoints, Wrench, type IconComponent,
} from '@/components/icons'
import { ImageLightbox } from '@/components/chat/image-lightbox'
import { Markdown } from '@/components/chat/markdown'
import { ModelIcon } from '@/components/chat/model-icon'
import { Button } from '@/components/ui/button'
import { Tooltip } from '@/components/ui/tooltip'
import actionStyles from '@/components/chat/message-actions.module.css'
import { useCopy } from '@/hooks/use-clipboard'
import { continuousRadius } from '@/lib/continuous-corners'
import type { WorkBlock, WorkFileChange, WorkImage, WorkInterruptedTurn, WorkMessage, WorkMessageBranches, WorkModel, WorkScriptCall, WorkSessionView, WorkStream, WorkStreamTool } from '@/lib/desktop-agent'
import { fileIconFor } from '@/lib/file-icon'
import { cn } from '@/lib/utils'
import { argPath, connectorToolName, fileName, formatDuration, isEditTool, isImageEdit, patchStats, splitAttachedFiles, withAttachedFiles } from './work-format'
import { buildTurns, isConnectionError, modelKey, splitTurn, turnUsage, type TurnUsage, type WorkStep, type WorkTurn } from './work-model'
import { formatWorkCredits, isAccountModel, useWorkAccount } from '@/lib/work-account-state'
import { WorkPathLabel } from './work-ui'
import { DiffStat, GitDiffView } from './workspace/git-diff-view'
import { TurnOutputs, type LoadWorkFile } from './work-outputs'
import { WorkRestoreNotice, WorkRewindDialog } from './work-checkpoint'

function textOf(message: WorkMessage | null | undefined, kind: WorkBlock['kind'] = 'text'): string {
  return message ? message.blocks.filter((block) => block.kind === kind).map((block) => block.text).join('\n\n') : ''
}

// Narration and thinking are secondary: the prose rule is unlayered, so its
// size and colour are scoped through tokens.
const NARRATION_STYLE = { '--text-base': '13.5px', '--color-fg': 'var(--color-fg-muted)' } as CSSProperties
/** An extension's message: narration-sized text, headings only a little larger. */
const EXTENSION_PROSE = { ...NARRATION_STYLE, '--text-md': '13.5px', '--text-lg': '14px', '--text-xl': '14.5px', '--text-2xl': '15px' } as CSSProperties

const TOOL_ICONS: Record<string, IconComponent> = {
  bash: Terminal, pwsh: Terminal, powershell: Terminal, read: FileText, write: Pencil, edit: Pencil,
  grep: Search, find: FileSearch, glob: FileSearch, ls: Folder, fetch: Globe, web_fetch: Globe, web_search: Globe,
  publish_artifact: AppWindow, generate_image: ImageIcon, memory: Brain, subagent: Bot,
  todo: ListChecks, submit_plan: Waypoints, github_issue: Github, codemode: CodeXml, tool_search: Search, search_skills: Search,
}
const SHELL_TOOLS = new Set(['bash', 'pwsh', 'powershell'])
const OUTPUT_TOOLS = new Set(['read', 'grep', 'find', 'glob', 'ls'])
const NO_STREAM_TOOLS: Record<string, WorkStreamTool> = {}

function parseArgs(text: string): Record<string, unknown> | null {
  try {
    const value = JSON.parse(text) as unknown
    return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null
  } catch { return null }
}
function prettyArgs(text: string): string {
  const parsed = parseArgs(text)
  return parsed ? JSON.stringify(parsed, null, 2) : text
}
function shortModel(model: string | undefined) {
  return model ? model.slice(model.indexOf('/') + 1) : ''
}
function lineCount(text: string) {
  if (!text) return 0
  return text.endsWith('\n') ? text.split('\n').length - 1 : text.split('\n').length
}

interface WorkTranscriptProps {
  view: WorkSessionView
  stream: WorkStream
  models?: readonly WorkModel[]
  onSwitchBranch?: (userId: string) => void
  onEdit?: (userId: string, text: string) => Promise<boolean>
  /** Starts a new task with the conversation before this message of the user's, and the message as its draft. */
  onFork?: (userId: string) => void
  onRetry?: () => void
  /** Opens the workspace panel on its changes tab. */
  onOpenChanges?: () => void
  /** Fetches a user image of an earlier message; views carry no image data. */
  onLoadImage?: (messageId: string, index: number) => Promise<WorkImage>
  /** Reads an image the agent saved in the task's folder (generated images). */
  onLoadFile?: LoadWorkFile
  /** File checkpoints: what rewinding to before a message would change, doing it, and undoing it. */
  onPreviewRewind?: (userId: string) => Promise<{ files: WorkFileChange[]; total: number }>
  onRewind?: (userId: string) => Promise<void>
  onUndoRewind?: (entryId: string) => Promise<void>
}

export function WorkTranscript({ view, stream, models, onSwitchBranch, onEdit, onFork, onRetry, onOpenChanges, onLoadImage, onLoadFile, onPreviewRewind, onRewind, onUndoRewind }: WorkTranscriptProps) {
  const turns = useMemo(() => buildTurns(view.messages), [view.messages])
  const tools = useMemo(() => Object.fromEntries(stream.tools.map((tool) => [tool.toolCallId, tool])), [stream.tools])
  const { byId: account } = useWorkAccount()
  const modelNames = useMemo(() => {
    const available = view.model ? [view.model, ...(models ?? [])] : models
    return new Map(available?.map((model) => [modelKey(model), model.name]))
  }, [models, view.model])
  const [rewinding, setRewinding] = useState<string | null>(null)
  const loadRewind = useCallback(() => {
    if (!rewinding || !onPreviewRewind) return Promise.resolve({ files: [], total: 0 })
    return onPreviewRewind(rewinding)
  }, [rewinding, onPreviewRewind])
  const canRewind = Boolean(onPreviewRewind && onRewind)
  return (
    <div className="flex flex-col gap-10">
      {canRewind && (
        <WorkRewindDialog open={rewinding !== null} onOpenChange={(open) => { if (!open) setRewinding(null) }} load={loadRewind}
          onConfirm={async () => { if (rewinding && onRewind) await onRewind(rewinding) }} />
      )}
      {turns.map((turn, index) => {
        const last = index === turns.length - 1
        const current = last && view.running
        const retry = view.retry && (view.retry.userId === turn.user?.id || turn.additions.some(({ id }) => id === view.retry?.userId))
          ? view.retry : undefined
        const model = turn.assistants.at(-1)?.model ?? ''
        const id = shortModel(model)
        const catalogModel = isAccountModel(model) ? account.get(id) : undefined
        const name = catalogModel?.label || modelNames.get(model) || id
        return <TurnView key={turn.key} turn={turn} live={current ? stream.message : null} running={current} tools={current ? tools : NO_STREAM_TOOLS}
          modelName={name} modelIcon={catalogModel?.icon}
          retry={retry} branches={view.branches} disabled={view.running || view.readOnly}
          onSwitchBranch={onSwitchBranch} onEdit={onEdit} onFork={onFork} onRetry={onRetry} onOpenChanges={onOpenChanges}
          onRequestRewind={canRewind ? setRewinding : undefined} onUndoRewind={onUndoRewind}
          imageScope={view.sessionId} onLoadImage={onLoadImage} onLoadFile={onLoadFile} />
      })}
    </div>
  )
}

interface TurnProps {
  turn: WorkTurn
  live: WorkMessage | null
  running: boolean
  modelName: string
  modelIcon?: string
  tools: Record<string, WorkStreamTool>
  retry?: WorkInterruptedTurn
  branches?: WorkSessionView['branches']
  disabled: boolean
  onSwitchBranch?: WorkTranscriptProps['onSwitchBranch']
  onEdit?: WorkTranscriptProps['onEdit']
  onFork?: WorkTranscriptProps['onFork']
  onRetry?: WorkTranscriptProps['onRetry']
  onOpenChanges?: WorkTranscriptProps['onOpenChanges']
  /** Opens the rewind dialog for a user message saved with a checkpoint. */
  onRequestRewind?: (userId: string) => void
  onUndoRewind?: WorkTranscriptProps['onUndoRewind']
  imageScope: string
  onLoadImage?: WorkTranscriptProps['onLoadImage']
  onLoadFile?: LoadWorkFile
}

const TurnView = memo(function TurnView({ turn, live, running, modelName, modelIcon, tools, retry, branches, disabled, onSwitchBranch, onEdit, onFork, onRetry, onOpenChanges, onRequestRewind, onUndoRewind, imageScope, onLoadImage, onLoadFile }: TurnProps) {
  const { t } = useTranslation('work')
  const { steps, answer } = splitTurn(turn, live)
  const last = turn.assistants.at(-1)
  const toolOf = useCallback((block: WorkBlock) => block.toolCallId ? tools[block.toolCallId] ?? retry?.tools?.find(({ toolCallId }) => toolCallId === block.toolCallId) : undefined, [tools, retry?.tools])
  const usage = useMemo(() => turnUsage(turn.assistants, live, turn.results, toolOf), [turn.assistants, live, turn.results, toolOf])
  const tokens = usage.tokens
  const answerText = textOf(answer)
  const stopped = !running && (retry?.status === 'aborted' || last?.stopReason === 'aborted')
  const error = running ? null : retry?.error || last?.error
  const connectionError = isConnectionError(error)
  const legacyWorkProofError = error?.includes('The Aivory work request could not be verified.')
  const errorSummary = connectionError ? 'session.connectionError' : legacyWorkProofError ? 'session.legacyWorkProofError' : null
  const elapsed = useMemo(() => {
    const start = Date.parse(turn.user?.timestamp ?? '')
    const times = [...turn.assistants, ...Object.values(turn.results)].map((message) => Date.parse(message.timestamp)).filter(Number.isFinite)
    const end = times.length ? Math.max(...times) : NaN
    return start > 0 && end > start ? end - start : null
  }, [turn])
  const userId = turn.user?.checkpoint ? turn.user.id : null
  const rewind = userId && onRequestRewind ? () => onRequestRewind(userId) : undefined

  return (
    <section className="group/turn flex flex-col gap-3" data-work-turn>
      {turn.user ? (
        <div className="flex flex-col gap-1">
          <UserBubble message={turn.user} branch={branches?.[turn.user.id]} disabled={disabled} onSwitchBranch={onSwitchBranch} onEdit={onEdit} onFork={onFork}
            onRewind={rewind} imageScope={imageScope} onLoadImage={onLoadImage} />
          {turn.additions.map((message) => (
            <UserBubble key={message.id} message={message} branch={branches?.[message.id]} disabled={disabled} onSwitchBranch={onSwitchBranch} onEdit={onEdit} onFork={onFork}
              onRewind={message.checkpoint && onRequestRewind ? () => onRequestRewind(message.id) : undefined} imageScope={imageScope} onLoadImage={onLoadImage} />
          ))}
        </div>
      ) : null}
      {turn.command ? <CommandChip message={turn.command} /> : null}

      {steps.length > 0 ? (
        <WorkLog steps={steps} results={turn.results} toolOf={toolOf} running={running} elapsed={running ? null : elapsed}
          interruptedLabel={stopped ? t('session.aborted') : error ? t('session.tool.failed') : undefined} />
      ) : running && !answerText ? (
        <p role="status" className="inline-flex items-center gap-2 px-1 text-[13.5px]">
          <Loader2 size={14} aria-hidden className="animate-spin text-[var(--color-fg-muted)]" />
          <span className="work-shimmer">{t('session.working')}</span>
        </p>
      ) : null}

      {answerText ? <Markdown content={answerText} live={answer === live} className="prose-full" /> : null}
      <TurnOutputs steps={steps} results={turn.results} toolOf={toolOf} onLoadFile={onLoadFile} />
      {turn.notices.filter((notice) => notice.kind === 'custom').map((notice) => <ExtensionMessage key={notice.id} message={notice} />)}
      {!running && (answerText || tokens > 0 || usage.account) ? (
        <TurnFooter text={answerText} usage={usage} modelName={modelName} modelIcon={modelIcon} timestamp={last?.timestamp} elapsed={steps.length ? null : elapsed} />
      ) : null}

      {!running && <ChangeSummary steps={steps} results={turn.results} onOpenChanges={onOpenChanges} onRewind={rewind} disabled={disabled} />}

      {error ? (
        <div role="alert" className="flex items-start gap-2 rounded-[12px] bg-[var(--color-danger-soft)] px-3 py-2 text-[13px] text-[var(--color-danger)]">
          <AlertTriangle size={14} aria-hidden className="mt-0.5 shrink-0" />
          {errorSummary ? (
            <div className="min-w-0 flex-1" data-work-connection-error={connectionError || undefined}>
              <p>{t(errorSummary)}</p>
              <details className="mt-1 text-[12px] opacity-80">
                <summary className="cursor-pointer select-none">{t('session.errorDetails')}</summary>
                <p className="mt-1 break-words">{error}</p>
              </details>
            </div>
          ) : <span className="min-w-0 flex-1 break-words">{error}</span>}
        </div>
      ) : null}

      {stopped || (retry && onRetry && !disabled) ? (
        <div className="flex flex-wrap items-center gap-2">
          {stopped && (
            <span className="inline-flex h-6 items-center rounded-full bg-[var(--color-bg-muted)] px-2.5 text-[12px] text-[var(--color-fg-muted)]">{t('session.aborted')}</span>
          )}
          {retry && onRetry && !disabled && (
            <Button size="xs" variant="secondary" onClick={onRetry} leadingIcon={<RefreshCw size={13} aria-hidden />}>
              {t(retry.resumable ? 'session.resumeTask' : 'session.retryRequest')}
            </Button>
          )}
        </div>
      ) : null}

      {running && tokens > 0 ? <LiveUsage usage={usage} /> : null}

      {turn.notices.filter((notice) => notice.kind === 'restore').map((notice) => (
        <WorkRestoreNotice key={notice.id} message={notice} disabled={disabled} onUndo={onUndoRewind} />
      ))}

      {turn.notices.some((notice) => notice.kind === 'compaction') ? (
        <p className="self-center rounded-full bg-[var(--color-bg-muted)] px-3 py-1 text-[12px] text-[var(--color-fg-subtle)]">{t('session.compacted')}</p>
      ) : null}
    </section>
  )
})

/** An extension command the user ran from the composer. */
function CommandChip({ message }: { message: WorkMessage }) {
  const { t } = useTranslation('work')
  return (
    <div className="flex justify-end" data-work-command>
      <p aria-label={t('session.commandRan')} className="inline-flex max-w-[85%] items-center gap-2 rounded-[16px] bg-[var(--color-bg-muted)] px-3 py-1.5">
        <Command size={13} aria-hidden className="shrink-0 text-[var(--color-fg-subtle)]" />
        <span className="min-w-0 truncate font-mono text-[12.5px] text-[var(--color-fg)]">{textOf(message)}</span>
      </p>
    </div>
  )
}

/** A message an extension added to the conversation (pi.sendMessage with display). */
function ExtensionMessage({ message }: { message: WorkMessage }) {
  const { t } = useTranslation('work')
  const text = textOf(message)
  if (!text.trim()) return null
  return (
    <section data-work-extension-message={message.source ?? ''} aria-label={t('session.extensionMessage')}
      className="w-full max-w-[40rem] rounded-[18px] bg-[var(--color-bg-muted)] p-1">
      <p className="flex min-h-8 items-center gap-2 px-2.5 pt-1 text-[12px] text-[var(--color-fg-muted)]">
        <Puzzle size={13} aria-hidden className="shrink-0 text-[var(--color-accent)]" />
        <span className="truncate font-medium">{message.source || t('session.extensionMessage')}</span>
      </p>
      <div className="rounded-[14px] bg-[var(--color-surface)] px-3.5 py-2.5 shadow-[var(--shadow-xs)] [&_.prose-aivory>:first-child]:mt-0" style={EXTENSION_PROSE}>
        <Markdown content={text} className="prose-full" />
      </div>
    </section>
  )
}

const FOOTER_ACTION = 'interactive inline-flex size-7 shrink-0 items-center justify-center rounded-[8px] text-[var(--color-fg-subtle)] hover:bg-[var(--color-bg-muted)] hover:text-[var(--color-fg)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)] max-sm:size-9'

/** Actions on the left; the model, cost, time taken and time on the right of a quiet divider. */
function TurnFooter({ text, usage, modelName, modelIcon, timestamp, elapsed }: {
  text: string
  usage: TurnUsage
  modelName: string
  modelIcon?: string
  timestamp?: string
  /** Shown here only when the turn has no work log (which shows its own time). */
  elapsed?: number | null
}) {
  const { t, i18n } = useTranslation('work')
  const { copied, copy } = useCopy()
  const time = Date.parse(timestamp ?? '')
  const locale = i18n?.resolvedLanguage ?? i18n?.language
  const number = new Intl.NumberFormat(locale)
  const tokens = usage.tokens > 0 ? t('session.tokens', { count: usage.tokens, formatted: number.format(usage.tokens) }) : ''
  const credits = formatWorkCredits(usage.credits)
  const meta: { key: string; node: ReactNode }[] = []
  if (elapsed) {
    meta.push({ key: 'elapsed', node: (
      <span className="inline-flex items-center gap-1 tabular-nums" title={t('session.elapsed')}>
        <Clock size={11} aria-hidden />{formatDuration(elapsed)}
      </span>
    ) })
  }
  if (Number.isFinite(time)) {
    meta.push({ key: 'time', node: (
      <time dateTime={new Date(time).toISOString()} className="whitespace-nowrap tabular-nums">
        {new Intl.DateTimeFormat(locale, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }).format(time)}
      </time>
    ) })
  }
  return (
    <div data-work-reply-footer className="-mt-1 flex min-h-8 min-w-0 flex-wrap items-center gap-x-2 gap-y-1.5 text-[12px] text-[var(--color-fg-subtle)]">
      {(text || tokens) && (
        <div className="flex items-center gap-0.5" data-work-reply-actions>
          {text && (
            <Tooltip content={copied ? t('session.copied') : t('session.copy')}>
              <button type="button" onClick={() => void copy(text)} aria-label={copied ? t('session.copied') : t('session.copy')} className={FOOTER_ACTION}>
                {copied ? <Check size={14} aria-hidden /> : <Copy size={14} aria-hidden />}
              </button>
            </Tooltip>
          )}
          {tokens && <UsageInfo usage={usage} format={number.format} />}
        </div>
      )}
      {(text || tokens) && (modelName || usage.account || meta.length > 0) && <span aria-hidden className="h-3.5 w-px bg-[var(--color-divider)]" />}
      {modelName && (
        <span className="inline-flex h-6 min-w-0 max-w-[16rem] items-center gap-1.5 rounded-full bg-[var(--color-bg-muted)] pl-1 pr-2.5 text-[var(--color-fg-muted)]" title={modelName} data-work-reply-model>
          <span className="inline-flex size-[18px] shrink-0 items-center justify-center rounded-full bg-[var(--color-surface)]"><ModelIcon icon={modelIcon} size={13} /></span>
          <span className="min-w-0 truncate">{modelName}</span>
        </span>
      )}
      {usage.account && (
        <span className="inline-flex h-6 shrink-0 items-center gap-1 rounded-full bg-[var(--color-accent-soft)] px-2 font-medium tabular-nums text-[var(--color-accent)]"
          title={tokens ? `${t('account.spent')} · ${tokens}` : t('account.spent')} data-work-reply-credits>
          <Coins size={12} aria-hidden />
          <span>{t('account.credits', { credits })}</span>
        </span>
      )}
      {meta.length > 0 && (
        <span className="inline-flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-1">
          {meta.map(({ key, node }, index) => (
            <span key={key} className="inline-flex items-center gap-1.5">
              {index > 0 && <span aria-hidden className="text-[var(--color-fg-faint)]">·</span>}
              {node}
            </span>
          ))}
        </span>
      )}
    </div>
  )
}

/** The turn's token usage behind an info button: fresh input, cache reads and writes, output and the total. */
function UsageInfo({ usage, format }: { usage: TurnUsage; format: (value: number) => string }) {
  const { t } = useTranslation('work')
  const rows: [string, number][] = [
    [t('session.usage.input'), usage.input],
    [t('session.usage.cacheRead'), usage.cacheRead],
    [t('session.usage.cacheWrite'), usage.cacheWrite],
    [t('session.usage.output'), usage.output],
  ]
  const content = (
    <div className="min-w-[10.5rem] py-0.5 font-normal" data-work-usage-details>
      <dl className="grid grid-cols-[1fr_auto] gap-x-4 gap-y-1 tabular-nums">
        {rows.map(([label, value]) => (
          <div key={label} className="contents">
            <dt className="opacity-70">{label}</dt>
            <dd className="text-right">{format(value)}</dd>
          </div>
        ))}
        <div className="contents">
          <dt className="mt-1 border-t border-current/20 pt-1 font-medium">{t('session.usage.total')}</dt>
          <dd className="mt-1 border-t border-current/20 pt-1 text-right font-medium">{format(usage.tokens)}</dd>
        </div>
      </dl>
      {usage.calls > 1 && <p className="mt-1.5 opacity-70">{t('session.usage.calls', { count: usage.calls })}</p>}
    </div>
  )
  return (
    <Tooltip content={content}>
      <button type="button" aria-label={t('session.usage.label')} className={FOOTER_ACTION} data-work-reply-usage>
        <Info size={14} aria-hidden />
      </button>
    </Tooltip>
  )
}

/** While the agent works: tokens so far and, on account models, the credits they cost. */
function LiveUsage({ usage }: { usage: TurnUsage }) {
  const { t } = useTranslation('work')
  const credits = usage.account && usage.credits > 0
  return (
    <p data-work-live-usage aria-live="off" className="-mt-1 inline-flex min-h-7 items-center gap-1.5 px-1 text-[12px] tabular-nums text-[var(--color-fg-subtle)]">
      <span aria-hidden className="relative inline-flex size-1.5">
        <span className="absolute inset-0 animate-ping rounded-full bg-[var(--color-accent)] opacity-60 motion-reduce:animate-none" />
        <span className="relative inline-flex size-1.5 rounded-full bg-[var(--color-accent)]" />
      </span>
      {credits
        ? t('account.liveUsage', { credits: formatWorkCredits(usage.credits), tokens: usage.tokens.toLocaleString() })
        : t('account.liveTokens', { tokens: usage.tokens.toLocaleString() })}
    </p>
  )
}

// ---- The work log: everything the agent did on the way to its answer -------------

function WorkLog({ steps, results, toolOf, running, elapsed, interruptedLabel }: {
  steps: WorkStep[]
  results: Record<string, WorkMessage>
  toolOf: (block: WorkBlock) => WorkStreamTool | undefined
  running: boolean
  elapsed: number | null
  interruptedLabel?: string
}) {
  const { t } = useTranslation('work')
  const [open, setOpen] = useState<boolean | null>(null)
  const id = useId()
  const expanded = open ?? running
  const toolSteps = steps.filter((step) => step.type === 'tool')
  const failed = toolSteps.filter((step) => step.block.toolCallId && results[step.block.toolCallId]?.isError).length
  const activeTool = running ? [...toolSteps].reverse().find((step) => !step.block.toolCallId || !results[step.block.toolCallId]) : undefined
  const activeName = activeTool?.block.toolName ?? ''

  let label: ReactNode
  if (running) {
    label = <>
      <span className="work-shimmer shrink-0">{toolSteps.length ? t('session.working') : t('session.log.thinking')}</span>
      {activeTool && (
        <span className="min-w-0 truncate text-[var(--color-fg-subtle)]">
          {connectorToolName(activeName) ?? t(`session.toolNames.${activeName}`, { defaultValue: activeName })}
          {activeTool.block.summary ? <span className="font-mono text-[12px]"> {activeTool.block.summary}</span> : null}
        </span>
      )}
    </>
  } else {
    label = <>
      <span className="shrink-0">{interruptedLabel ?? (toolSteps.length ? t('session.log.done') : t('session.process.thinking'))}</span>
      {elapsed ? <span className="shrink-0 tabular-nums">{formatDuration(elapsed)}</span> : null}
    </>
  }

  return (
    <div data-work-log className="min-w-0">
      <button type="button" aria-expanded={expanded} aria-controls={id} onClick={() => setOpen(!expanded)}
        className="interactive flex min-h-8 w-fit max-w-full items-center gap-1.5 rounded-[8px] px-1 py-1 text-left text-[13px] text-[var(--color-fg-muted)] hover:text-[var(--color-fg)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)]">
        {running ? <Loader2 size={14} aria-hidden className="shrink-0 animate-spin text-[var(--color-accent)]" /> : failed > 0 ? (
          <AlertTriangle size={13} role="img" aria-label={t('session.log.failed', { count: failed })} className="shrink-0 text-[var(--color-danger)]" />
        ) : null}
        <span className="flex min-w-0 items-baseline gap-1.5">{label}</span>
        <ChevronRight size={13} aria-hidden className={cn('shrink-0 transition-transform duration-150 motion-reduce:transition-none', expanded && 'rotate-90')} />
      </button>
      <Disclosure open={expanded} id={id}>
        <ol className="flex min-w-0 flex-col gap-0.5 px-2 pb-2">
          {steps.map((step) => (
            <li key={step.key} className="min-w-0">
              {step.type === 'tool' ? (
                <ToolStep block={step.block} result={step.block.toolCallId ? results[step.block.toolCallId] : undefined} live={toolOf(step.block)} turnRunning={running} />
              ) : step.type === 'thinking' ? (
                <ThinkingStep block={step.block} running={running} />
              ) : (
                <div style={NARRATION_STYLE} className="py-1 pl-9 pr-2"><Markdown content={step.block.text} className="prose-full" /></div>
              )}
            </li>
          ))}
        </ol>
      </Disclosure>
    </div>
  )
}

function Disclosure({ id, open, children }: { id: string; open: boolean; children: ReactNode }) {
  return (
    <div id={id} inert={!open} aria-hidden={!open || undefined} className={cn(
      'grid min-w-0 transition-[grid-template-rows,opacity] duration-200 ease-out motion-reduce:transition-none',
      open ? 'grid-rows-[1fr] opacity-100' : 'grid-rows-[0fr] opacity-0',
    )}>
      <div className="min-h-0 min-w-0 overflow-hidden">{children}</div>
    </div>
  )
}

const ROW = 'interactive flex w-full min-w-0 items-center gap-2.5 rounded-[10px] px-1.5 py-1.5 text-left text-[13px] hover:bg-[var(--color-bg-muted)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)]'

function StepIcon({ icon: Icon, tone }: { icon: IconComponent; tone?: 'danger' }) {
  return (
    <span className={cn('inline-flex size-6 shrink-0 items-center justify-center rounded-[7px]',
      tone === 'danger' ? 'bg-[var(--color-danger-soft)] text-[var(--color-danger)]' : 'bg-[var(--color-bg-muted)] text-[var(--color-fg-muted)]')}>
      <Icon size={13} aria-hidden />
    </span>
  )
}

function ThinkingStep({ block, running }: { block: WorkBlock; running: boolean }) {
  const { t } = useTranslation('work')
  const [open, setOpen] = useState<boolean | null>(null)
  const expanded = open ?? false
  const id = useId()
  if (block.redacted) {
    return <p className="flex items-center gap-2.5 px-1.5 py-1.5 text-[13px] text-[var(--color-fg-subtle)]"><StepIcon icon={Brain} />{t('session.redacted')}</p>
  }
  const preview = block.text.replace(/\s+/g, ' ').trim()
  return (
    <div>
      <button type="button" aria-expanded={expanded} aria-controls={id} onClick={() => setOpen(!expanded)} className={ROW}>
        <StepIcon icon={Brain} />
        <span className="shrink-0 font-medium text-[var(--color-fg)]">{t('session.thought')}</span>
        <span className={cn('min-w-0 flex-1 truncate text-[12.5px] text-[var(--color-fg-subtle)]', expanded && 'invisible')}>{preview}</span>
        <ChevronRight size={13} aria-hidden className={cn('shrink-0 text-[var(--color-fg-faint)] transition-transform duration-150 motion-reduce:transition-none', expanded && 'rotate-90')} />
      </button>
      <Disclosure id={id} open={expanded}>
        <div style={NARRATION_STYLE} className="pb-1.5 pl-9 pr-2 pt-0.5"><Markdown content={block.text} live={running} breaks className="prose-full" /></div>
      </Disclosure>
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
  const status = result ? (result.isError ? 'error' : 'done') : live?.status ?? (turnRunning ? 'running' : 'idle')
  const title = connectorToolName(name) ?? t(`session.toolNames.${isImageEdit(name, block.text) ? 'edit_image' : name}`, { defaultValue: name })
  const path = isEditTool(name) || name === 'read' ? argPath(block.text, block.summary) : ''
  const stats = result?.patch ? patchStats(result.patch) : null

  return (
    <div data-work-tool={name} data-state={status}>
      <button type="button" aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)} className={ROW}>
        <StepIcon icon={TOOL_ICONS[name] ?? Wrench} tone={status === 'error' ? 'danger' : undefined} />
        <span className="shrink-0 font-medium text-[var(--color-fg)]">{title}</span>
        {path ? (
          <span className="min-w-0 flex-1 truncate font-mono text-[12px] text-[var(--color-fg-muted)]" title={path}>{fileName(path)}</span>
        ) : block.summary ? (
          <span className="min-w-0 flex-1 truncate font-mono text-[12px] text-[var(--color-fg-muted)]" title={block.summary}>{block.summary}</span>
        ) : <span className="flex-1" />}
        {stats ? <DiffStat added={stats.added} removed={stats.removed} /> : null}
        {live?.durationMs != null && status !== 'running' ? (
          <span className="shrink-0 text-[11.5px] tabular-nums text-[var(--color-fg-faint)]">{formatDuration(live.durationMs)}</span>
        ) : null}
        <span className="inline-flex w-4 shrink-0 justify-center">
          {status === 'running' ? <Loader2 size={13} aria-label={t('session.tool.running')} className="animate-spin text-[var(--color-accent)]" />
            : status === 'error' ? <CircleX size={14} aria-label={t('session.tool.failed')} className="text-[var(--color-danger)]" />
              : status === 'done' ? <CircleCheck size={14} aria-hidden className="text-[var(--color-fg-faint)]" /> : null}
        </span>
      </button>
      <Disclosure open={open} id={id}>
        {open && <div className="min-w-0 pb-2 pl-9 pr-1 pt-0.5"><ToolDetail block={block} result={result} live={live} status={status} path={path} /></div>}
      </Disclosure>
    </div>
  )
}

/** The tools a codemode script called, in order, with how each went. */
function ScriptCalls({ calls, incomplete }: { calls: WorkScriptCall[]; incomplete: boolean }) {
  const { t } = useTranslation('work')
  return (
    <div className="rounded-[10px] bg-[var(--color-code-bg)] px-1.5 py-1.5">
      <p className="px-1.5 pb-1 text-[11.5px] text-[var(--color-fg-muted)]">
        {t('session.scriptCalls', { count: calls.length })}{incomplete ? ` · ${t('session.scriptCallsIncomplete')}` : ''}
      </p>
      <ul className="flex flex-col">
        {calls.map((call) => {
          const Icon = TOOL_ICONS[call.toolName] ?? Wrench
          const title = connectorToolName(call.toolName) ?? t(`session.toolNames.${call.toolName}`, { defaultValue: call.toolName })
          return (
            <li key={call.id} data-work-script-call={call.toolName} data-state={call.status} title={call.error || undefined}
              className="flex min-w-0 items-center gap-2 rounded-[7px] px-1.5 py-1 text-[12px]">
              <Icon size={12.5} aria-hidden className={call.status === 'error' ? 'shrink-0 text-[var(--color-danger)]' : 'shrink-0 text-[var(--color-fg-faint)]'} />
              <span className="shrink-0 text-[var(--color-fg)]">{title}</span>
              <span className="min-w-0 flex-1 truncate font-mono text-[11.5px] text-[var(--color-fg-muted)]">{call.error || call.summary}</span>
              {call.status === 'running' ? <Loader2 size={12} aria-label={t('session.tool.running')} className="shrink-0 animate-spin text-[var(--color-accent)]" />
                : call.status === 'error' ? <CircleX size={12.5} aria-label={t('session.tool.failed')} className="shrink-0 text-[var(--color-danger)]" /> : null}
            </li>
          )
        })}
      </ul>
    </div>
  )
}

const PRE = 'max-h-80 overflow-auto whitespace-pre-wrap rounded-[10px] bg-[var(--color-code-bg)] px-3 py-2 font-mono text-[11.5px] leading-relaxed [overflow-wrap:anywhere]'

function ToolDetail({ block, result, live, status, path }: {
  block: WorkBlock
  result?: WorkMessage
  live?: WorkStreamTool
  status: string
  path: string
}) {
  const { t } = useTranslation('work')
  const name = block.toolName ?? ''
  const output = result ? textOf(result) : live?.output ?? ''
  const args = parseArgs(block.text)
  const failed = status === 'error'
  const empty = status === 'running' ? t('session.tool.running') : t('session.tool.noOutput')

  if (SHELL_TOOLS.has(name)) {
    const command = typeof args?.command === 'string' ? args.command : block.summary ?? block.text
    return (
      <pre className={cn(PRE, 'text-[var(--color-code-fg)]')}>
        <span className="select-none text-[var(--color-accent)]">$ </span><span className="text-[var(--color-fg)]">{command}</span>
        {'\n'}
        <span className={failed ? 'text-[var(--color-danger)]' : 'text-[var(--color-fg-muted)]'}>{output || empty}</span>
      </pre>
    )
  }

  if (result?.patch) return <GitDiffView variant="inline" path={path || undefined} value={{ kind: 'text', patch: result.patch }} />

  if (name === 'codemode') {
    const calls = result?.calls ?? live?.calls ?? []
    return (
      <div className="flex flex-col gap-2" data-work-script>
        {typeof args?.code === 'string' ? <pre className={cn(PRE, 'max-h-56 text-[var(--color-code-fg)]')}>{args.code}</pre> : null}
        {calls.length ? <ScriptCalls calls={calls} incomplete={result?.callsIncomplete === true} /> : null}
        <pre className={cn(PRE, failed ? 'text-[var(--color-danger)]' : 'text-[var(--color-fg-muted)]')}>{output || empty}</pre>
      </div>
    )
  }

  if (name === 'write' && typeof args?.content === 'string' && !failed) {
    return (
      <div className="overflow-hidden rounded-[10px] bg-[var(--color-code-bg)]">
        <p className="flex items-center gap-2 px-3 pb-1 pt-2 text-[12px] text-[var(--color-fg-muted)]">
          <span className="min-w-0 flex-1 truncate font-mono">{path}</span>
          <span className="shrink-0 tabular-nums text-[var(--work-diff-add-fg)]">+{lineCount(args.content)}</span>
        </p>
        <pre className={cn(PRE, 'rounded-none bg-transparent pt-0 text-[var(--color-code-fg)]')}>{args.content}</pre>
      </div>
    )
  }

  if (OUTPUT_TOOLS.has(name) || isEditTool(name)) {
    return <pre className={cn(PRE, failed ? 'text-[var(--color-danger)]' : 'text-[var(--color-code-fg)]')}>{output || empty}</pre>
  }

  return (
    <div className="flex flex-col gap-2">
      <pre className={cn(PRE, 'max-h-48 text-[var(--color-fg-muted)]')}>{prettyArgs(block.text)}</pre>
      <pre className={cn(PRE, failed ? 'text-[var(--color-danger)]' : 'text-[var(--color-code-fg)]')}>{output || empty}</pre>
    </div>
  )
}

// ---- Files the turn changed ---------------------------------------------------------

interface FileChange { path: string; added: number | null; removed: number | null; patches: string[] }

function collectChanges(steps: WorkStep[], results: Record<string, WorkMessage>): FileChange[] {
  const files = new Map<string, FileChange>()
  for (const step of steps) {
    if (step.type !== 'tool' || !isEditTool(step.block.toolName) || !step.block.toolCallId) continue
    const result = results[step.block.toolCallId]
    if (!result || result.isError) continue
    const path = argPath(step.block.text, step.block.summary)
    if (!path) continue
    const entry = files.get(path) ?? { path, added: 0, removed: 0, patches: [] }
    if (result.patch) {
      const stats = patchStats(result.patch)
      entry.patches.push(result.patch)
      if (entry.added !== null) entry.added += stats.added
      if (entry.removed !== null) entry.removed += stats.removed
    } else {
      const content = parseArgs(step.block.text)?.content
      if (typeof content === 'string' && entry.added !== null) entry.added += lineCount(content)
      else entry.added = entry.removed = null
    }
    files.set(path, entry)
  }
  return [...files.values()]
}

function ChangeSummary({ steps, results, onOpenChanges, onRewind, disabled }: {
  steps: WorkStep[]
  results: Record<string, WorkMessage>
  onOpenChanges?: () => void
  /** Puts the folder back as it was before this turn (with a confirmation). */
  onRewind?: () => void
  disabled?: boolean
}) {
  const { t } = useTranslation('work')
  const changes = useMemo(() => collectChanges(steps, results), [steps, results])
  const [openPath, setOpenPath] = useState<string>()
  if (!changes.length) return null
  const added = changes.reduce((sum, file) => sum + (file.added ?? 0), 0)
  const removed = changes.reduce((sum, file) => sum + (file.removed ?? 0), 0)
  return (
    <div data-work-changes className="overflow-hidden rounded-[16px] bg-[var(--color-surface)] shadow-[var(--shadow-xs)]">
      <div className="flex min-h-10 items-center gap-2 py-1.5 pl-3.5 pr-2">
        <GitBranch size={14} aria-hidden className="shrink-0 text-[var(--color-fg-muted)]" />
        <span className="min-w-0 flex-1 truncate text-[13px] font-medium text-[var(--color-fg)]">{t('session.changes.title', { count: changes.length })}</span>
        <DiffStat added={added} removed={removed} />
        {onRewind && (
          <Button size="xs" variant="ghost" className="ml-1 text-[var(--color-fg-muted)]" disabled={disabled} onClick={onRewind} data-work-changes-rewind>
            <Undo2 size={12} aria-hidden />{t('rewind.undoTurn')}
          </Button>
        )}
        {onOpenChanges && <Button size="xs" variant="ghost" className={onRewind ? undefined : 'ml-1'} onClick={onOpenChanges}>{t('session.changes.view')}</Button>}
      </div>
      <ul className="flex flex-col gap-px px-2 pb-2">
        {changes.map((file) => {
          const Icon = fileIconFor(fileName(file.path))
          const expandable = file.patches.length > 0
          const expanded = openPath === file.path
          const row = <>
            <Icon size={14} aria-hidden className="shrink-0 text-[var(--color-fg-subtle)]" />
            <WorkPathLabel path={file.path} />
            {file.added !== null && <DiffStat added={file.added} removed={file.removed ?? 0} />}
            {expandable && <ChevronRight size={13} aria-hidden className={cn('shrink-0 text-[var(--color-fg-faint)] transition-transform duration-150', expanded && 'rotate-90')} />}
          </>
          return (
            <li key={file.path}>
              {expandable ? (
                <button type="button" aria-expanded={expanded} onClick={() => setOpenPath(expanded ? undefined : file.path)}
                  className="interactive flex w-full min-w-0 items-center gap-2 rounded-[9px] px-1.5 py-1.5 text-left hover:bg-[var(--color-bg-muted)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)]">
                  {row}
                </button>
              ) : <div className="flex min-w-0 items-center gap-2 px-1.5 py-1.5">{row}</div>}
              {expanded && (
                <div className="px-1 pb-1.5 pt-0.5">
                  {/* Each tool patch carries its own file header; a git header separates them. */}
                  <GitDiffView variant="inline" value={{ kind: 'text', patch: file.patches.map((patch) => `diff --git a/${file.path} b/${file.path}\n${patch}`).join('\n') }} />
                </div>
              )}
            </li>
          )
        })}
      </ul>
    </div>
  )
}

// ---- The user's message --------------------------------------------------------------

/** Small previews of images already seen, so scrolling back does not refetch them. */
const thumbnails = new Map<string, string>()
const THUMBNAIL_LIMIT = 96
const THUMBNAIL_EDGE = 240

const dataUrl = ({ mimeType, data }: WorkImage) => `data:${mimeType || 'image/png'};base64,${data}`

function makeThumbnail(src: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const image = new Image()
    image.onload = () => {
      const scale = Math.min(1, THUMBNAIL_EDGE / Math.max(image.naturalWidth, image.naturalHeight, 1))
      const canvas = document.createElement('canvas')
      canvas.width = Math.max(1, Math.round(image.naturalWidth * scale))
      canvas.height = Math.max(1, Math.round(image.naturalHeight * scale))
      const context = canvas.getContext('2d')
      if (!context) { reject(new Error('canvas unavailable')); return }
      context.drawImage(image, 0, 0, canvas.width, canvas.height)
      resolve(canvas.toDataURL('image/webp', 0.82))
    }
    image.onerror = () => reject(new Error('image decode failed'))
    image.src = src
  })
}

function UserImage({ block, index, messageId, scope, load }: {
  block: WorkBlock
  index: number
  messageId: string
  scope: string
  load?: WorkTranscriptProps['onLoadImage']
}) {
  const { t } = useTranslation('work')
  const key = `${scope}:${messageId}:${index}`
  const direct = block.data ? dataUrl({ mimeType: block.mimeType ?? '', data: block.data }) : null
  const [thumb, setThumb] = useState(() => thumbnails.get(key) ?? null)
  const [state, setState] = useState<'idle' | 'loading' | 'opening' | 'failed'>('idle')
  const [full, setFull] = useState<string | null>(null)
  const ref = useRef<HTMLButtonElement>(null)
  const shown = direct ?? thumb
  const alt = t('session.imageAlt', { index: index + 1 })

  useEffect(() => {
    const node = ref.current
    if (direct || thumb || !load || !node) return
    let cancelled = false
    const fetchThumb = () => {
      setState('loading')
      load(messageId, index)
        .then((image) => makeThumbnail(dataUrl(image)))
        .then((small) => {
          if (cancelled) return
          thumbnails.delete(key)
          thumbnails.set(key, small)
          while (thumbnails.size > THUMBNAIL_LIMIT) thumbnails.delete(thumbnails.keys().next().value!)
          setThumb(small)
          setState('idle')
        }, () => { if (!cancelled) setState('failed') })
    }
    // Images load as they scroll into view; long histories stay light.
    if (typeof IntersectionObserver === 'undefined') {
      fetchThumb()
      return () => { cancelled = true }
    }
    const observer = new IntersectionObserver((entries) => {
      if (!entries.some((entry) => entry.isIntersecting)) return
      observer.disconnect()
      fetchThumb()
    }, { rootMargin: '320px' })
    observer.observe(node)
    return () => { cancelled = true; observer.disconnect() }
  }, [direct, thumb, load, messageId, index, key])

  const open = async () => {
    if (direct) { setFull(direct); return }
    if (!load || state === 'opening') return
    setState('opening')
    try {
      setFull(dataUrl(await load(messageId, index)))
      setState('idle')
    } catch {
      setState('failed')
    }
  }

  const extension = (block.mimeType ?? '').split('/')[1]?.replace('jpeg', 'jpg') || 'png'
  return (
    <>
      <button ref={ref} type="button" aria-label={shown ? alt : t('session.imagePlaceholder')} title={state === 'failed' ? t('session.imageMissing') : undefined}
        disabled={!direct && !load} onClick={() => void open()} data-work-image
        className="interactive relative inline-flex size-20 shrink-0 items-center justify-center overflow-hidden rounded-[12px] bg-[var(--color-bg-muted)] text-[var(--color-fg-subtle)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)] enabled:hover:brightness-[0.97] disabled:cursor-default">
        {shown ? <img src={shown} alt="" draggable={false} className="size-full object-cover" />
          : state === 'loading' ? <span aria-hidden className="absolute inset-0 animate-pulse bg-[var(--color-tool-idle)] motion-reduce:animate-none" />
            : <ImageIcon size={18} aria-hidden />}
        {state === 'opening' && (
          <span aria-hidden className="absolute inset-0 flex items-center justify-center bg-[color-mix(in_oklab,var(--color-fg)_28%,transparent)] text-[var(--color-fg-inverted)]">
            <Loader2 size={16} className="animate-spin motion-reduce:animate-none" />
          </span>
        )}
      </button>
      {full && <ImageLightbox open onOpenChange={(value) => { if (!value) setFull(null) }} src={full} alt={alt}
        downloadUrl={full} filename={`image-${index + 1}.${extension}`} />}
    </>
  )
}

function UserBubble({ message, branch, disabled, onSwitchBranch, onEdit, onFork, onRewind, imageScope, onLoadImage }: {
  message: WorkMessage
  branch?: WorkMessageBranches
  disabled: boolean
  onSwitchBranch?: WorkTranscriptProps['onSwitchBranch']
  onEdit?: WorkTranscriptProps['onEdit']
  onFork?: WorkTranscriptProps['onFork']
  onRewind?: () => void
  imageScope: string
  onLoadImage?: WorkTranscriptProps['onLoadImage']
}) {
  const { t } = useTranslation(['work', 'chat'])
  const { text, files } = splitAttachedFiles(textOf(message))
  const [draft, setDraft] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const { copied, copy } = useCopy()
  const images = message.blocks.filter((block) => block.kind === 'image')
  const canEdit = onEdit && message.id !== 'pending-user'
  const sendEdit = async () => {
    if (!canEdit || draft === null || disabled || saving) return
    setSaving(true)
    try { if (await onEdit(message.id, withAttachedFiles(draft.trim(), files))) setDraft(null) } finally { setSaving(false) }
  }
  const switchBranch = (delta: number) => {
    if (!branch || !onSwitchBranch) return
    onSwitchBranch(branch.siblings[(branch.index + delta + branch.siblings.length) % branch.siblings.length])
  }
  const branches = branch && branch.siblings.length > 1 && onSwitchBranch

  if (draft !== null) {
    return (
      <form className="ml-auto flex w-full max-w-[85%] flex-col gap-2 rounded-[18px] bg-[var(--color-surface)] p-2 shadow-[var(--shadow-sm)] focus-within:shadow-[var(--shadow-md)]"
        onSubmit={(event) => { event.preventDefault(); void sendEdit() }}
        onKeyDown={(event) => { if (event.key === 'Escape') { event.stopPropagation(); setDraft(null) } }}>
        <textarea autoFocus value={draft} maxLength={100_000} onChange={(event) => setDraft(event.target.value)} aria-label={t('chat:actions.edit')}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); void sendEdit() }
          }}
          className="max-h-[40vh] min-h-[3.5rem] w-full resize-none bg-transparent px-2 py-1.5 text-[length:var(--text-chat-body)] leading-relaxed text-[var(--color-fg)] outline-none [field-sizing:content]" />
        <div className="flex justify-end gap-1.5">
          <Button size="sm" variant="ghost" type="button" onClick={() => setDraft(null)}>{t('work:settings.cancel')}</Button>
          <Button size="sm" type="submit" loading={saving} disabled={disabled || draft.trim() === text || (!draft.trim() && !images.length && !files.length)}>{t('work:session.editAndSend')}</Button>
        </div>
      </form>
    )
  }

  return (
    <div className="group/user flex flex-col items-end" data-work-added-instruction={message.steering || undefined}>
      {message.steering && <span className="mb-1 px-1 text-[12px] text-[var(--color-fg-muted)]">{t('work:session.addedInstruction')}</span>}
      {images.length > 0 && (
        <div className="mb-1.5 flex max-w-[85%] flex-wrap justify-end gap-1.5">
          {images.map((image, index) => (
            <UserImage key={index} block={image} index={index} messageId={message.id} scope={imageScope}
              load={message.id === 'pending-user' ? undefined : onLoadImage} />
          ))}
        </div>
      )}
      {files.length > 0 && (
        <ul className="mb-1.5 flex max-w-[85%] flex-wrap justify-end gap-1.5" aria-label={t('work:attachments.files')} data-work-attached-files>
          {files.map((file) => {
            const name = file.split(/[\\/]/).pop() || file
            const Icon = fileIconFor(name)
            return (
              <li key={file} title={file}
                className="inline-flex h-9 max-w-[16rem] items-center gap-2 rounded-[12px] bg-[var(--color-bg-muted)] pl-2.5 pr-3 text-[12.5px] text-[var(--color-fg)]">
                <Icon size={14} aria-hidden className="shrink-0 text-[var(--color-fg-muted)]" />
                <span className="min-w-0 truncate font-medium">{name}</span>
              </li>
            )
          })}
        </ul>
      )}
      {text && (
        <div style={continuousRadius(message.steering ? 14 : 18)} className={cn(
          'w-fit max-w-[85%] whitespace-pre-wrap break-words leading-relaxed text-[var(--color-fg)]',
          message.steering ? 'bg-[var(--color-bg-muted)] px-3 py-2 text-[13.5px]' : 'bg-[var(--color-user-bubble)] px-4 py-2.5 text-[length:var(--text-chat-body)]',
        )}>
          {text}
        </div>
      )}
      <div className="mt-1 flex h-7 items-center justify-end gap-0.5">
        <span className="flex items-center gap-0.5 opacity-0 transition-opacity duration-150 focus-within:opacity-100 group-hover/user:opacity-100 max-lg:opacity-100">
          {text && (
            <button type="button" className={actionStyles.branchButton} aria-label={copied ? t('work:session.copied') : t('work:session.copy')} title={copied ? t('work:session.copied') : t('work:session.copy')} onClick={() => void copy(text)}>
              {copied ? <Check size={13} aria-hidden /> : <Copy size={13} aria-hidden />}
            </button>
          )}
          {canEdit && (
            <button type="button" className={actionStyles.branchButton} disabled={disabled} aria-label={t('chat:actions.edit')} title={t('chat:actions.edit')} onClick={() => setDraft(text)}>
              <Pencil size={13} aria-hidden />
            </button>
          )}
          {onFork && message.id !== 'pending-user' && (
            <button type="button" className={actionStyles.branchButton} disabled={disabled} aria-label={t('work:session.forkHere')} title={t('work:session.forkHere')}
              onClick={() => onFork(message.id)} data-work-user-fork>
              <GitBranch size={13} aria-hidden />
            </button>
          )}
          {onRewind && (
            <button type="button" className={actionStyles.branchButton} disabled={disabled} aria-label={t('work:rewind.button')} title={t('work:rewind.button')}
              onClick={onRewind} data-work-user-rewind>
              <History size={13} aria-hidden />
            </button>
          )}
        </span>
        {branches && (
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
      </div>
    </div>
  )
}
