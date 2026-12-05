import { useEffect, useRef, useState, type CSSProperties } from 'react'
import { useTranslation } from 'react-i18next'
import { AppWindow, ArrowUpRight, Bot, Brain, Check, ChevronRight, CircleCheck, CircleX, Image as ImageIcon, Link2, Loader2 } from '@/components/icons'
import { ImageLightbox } from '@/components/chat/image-lightbox'
import { Markdown } from '@/components/chat/markdown'
import { Tooltip } from '@/components/ui/tooltip'
import { useCopy } from '@/hooks/use-clipboard'
import { useOpenSettings } from '@/hooks/use-open-settings'
import type { WorkArtifact, WorkBlock, WorkGeneratedImage, WorkImage, WorkMemoryChange, WorkMessage, WorkPlan, WorkStreamTool, WorkSubagentRun, WorkSubagentTask } from '@/lib/desktop-agent'
import { cn, formatBytes } from '@/lib/utils'
import type { WorkStep } from './work-model'
import { WorkPlanCard } from './work-plan'

/** Loads an image the agent saved in the task's folder (workspace-relative path). */
export type LoadWorkFile = (path: string) => Promise<WorkImage>

/** The plans, Artifacts, images and memory changes a turn produced, shown under the answer. */
export function TurnOutputs({ steps, results, toolOf, onLoadFile }: {
  steps: WorkStep[]
  results: Record<string, WorkMessage>
  /** The live state of a tool still running (a subagent run in progress). */
  toolOf?: (block: WorkBlock) => WorkStreamTool | undefined
  onLoadFile?: LoadWorkFile
}) {
  const artifacts: { id: string; artifact: WorkArtifact }[] = []
  const images: WorkGeneratedImage[] = []
  const memories: { id: string; memory: WorkMemoryChange }[] = []
  const subagents: { id: string; run: WorkSubagentRun; live: boolean }[] = []
  const plans: { id: string; plan: WorkPlan }[] = []
  for (const step of steps) {
    if (step.type !== 'tool' || !step.block.toolCallId) continue
    const result = results[step.block.toolCallId]
    if (step.block.toolName === 'subagent') {
      const run = result?.subagent ?? (result ? undefined : toolOf?.(step.block)?.subagent)
      if (run) subagents.push({ id: step.block.toolCallId, run, live: !result })
    }
    if (!result || result.isError) continue
    if (result.artifact) artifacts.push({ id: step.block.toolCallId, artifact: result.artifact })
    if (result.images?.length) images.push(...result.images)
    if (result.memory) memories.push({ id: step.block.toolCallId, memory: result.memory })
    if (result.plan) plans.push({ id: step.block.toolCallId, plan: result.plan })
  }
  if (!artifacts.length && !images.length && !memories.length && !subagents.length && !plans.length) return null
  return (
    <div className="flex flex-col gap-2.5" data-work-outputs>
      {plans.map(({ id, plan }) => <WorkPlanCard key={id} plan={plan} />)}
      {subagents.map(({ id, run, live }) => <SubagentRunCard key={id} run={run} live={live} />)}
      {artifacts.map(({ id, artifact }) => <ArtifactCard key={id} artifact={artifact} />)}
      {images.length > 0 && <GeneratedImages images={images} onLoadFile={onLoadFile} />}
      {memories.length > 0 && <MemoryChanges changes={memories} />}
    </div>
  )
}

const MEMORY_ACTION = { add: 'outputs.memoryAdd', replace: 'outputs.memoryReplace', remove: 'outputs.memoryRemove' } as const

/** What the agent saved to, changed in or removed from memory — always visible. */
function MemoryChanges({ changes }: { changes: { id: string; memory: WorkMemoryChange }[] }) {
  const { t } = useTranslation('work')
  const openSettings = useOpenSettings()
  return (
    <section data-work-memory aria-label={t('outputs.memoryTitle')} className="w-full max-w-[36rem] rounded-[18px] bg-[var(--color-bg-muted)] p-1">
      <ul className="flex flex-col">
        {changes.map(({ id, memory }) => (
          <li key={id} data-work-memory-change={memory.action} className="flex min-w-0 items-start gap-3 rounded-[14px] px-2.5 py-2">
            <span className="mt-0.5 inline-flex size-8 shrink-0 items-center justify-center rounded-[10px] bg-[var(--color-surface)] text-[var(--color-accent)] shadow-[var(--shadow-xs)]">
              <Brain size={15} aria-hidden />
            </span>
            <div className="min-w-0 flex-1">
              <p className="flex min-w-0 items-center gap-1.5 text-[12px] leading-5 text-[var(--color-fg-muted)]">
                <span className="shrink-0 font-medium text-[var(--color-fg)]">{t(MEMORY_ACTION[memory.action])}</span>
                <span aria-hidden className="text-[var(--color-fg-faint)]">·</span>
                <span className="min-w-0 truncate" title={memory.file}>{t(memory.scope === 'global' ? 'outputs.memoryGlobal' : 'outputs.memoryProject')}</span>
                <span className="min-w-0 truncate font-mono text-[11px] text-[var(--color-fg-faint)]" title={memory.file}>{memory.file}</span>
              </p>
              {memory.action !== 'remove' && memory.text && (
                <p className="mt-0.5 break-words text-[13.5px] leading-snug text-[var(--color-fg)]">{memory.text}</p>
              )}
              {memory.action !== 'add' && memory.previous && (
                <p className="mt-0.5 break-words text-[12.5px] leading-snug text-[var(--color-fg-subtle)] line-through decoration-[var(--color-fg-faint)]">{memory.previous}</p>
              )}
            </div>
            {memory.scope === 'global' && __AIVORY_DESKTOP_AGENT__ && (
              <button type="button" onClick={() => openSettings('memory')} data-work-memory-view
                className="interactive inline-flex h-7 shrink-0 items-center rounded-full px-2.5 text-[12px] text-[var(--color-fg-muted)] hover:bg-[var(--color-tool-idle)] hover:text-[var(--color-fg)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)]">
                {t('outputs.memoryView')}
              </button>
            )}
          </li>
        ))}
      </ul>
    </section>
  )
}

const ICON_BUTTON = 'interactive inline-flex size-8 shrink-0 items-center justify-center rounded-[9px] text-[var(--color-fg-muted)] hover:bg-[var(--color-tool-idle)] hover:text-[var(--color-fg)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)]'

export function ArtifactCard({ artifact }: { artifact: WorkArtifact }) {
  const { t } = useTranslation('work')
  const { copied, copy } = useCopy()
  const frame = useRef<HTMLDivElement>(null)
  const [visible, setVisible] = useState(false)
  const [loaded, setLoaded] = useState(false)
  const title = artifact.title || t('outputs.artifact')
  const meta = t('outputs.artifactMeta', { count: artifact.files, size: formatBytes(artifact.size) })

  // The live preview loads once the card scrolls into view.
  useEffect(() => {
    const node = frame.current
    if (!node || visible) return
    if (typeof IntersectionObserver === 'undefined') { setVisible(true); return }
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) { setVisible(true); observer.disconnect() }
    }, { rootMargin: '200px' })
    observer.observe(node)
    return () => observer.disconnect()
  }, [visible])

  return (
    <article data-work-artifact className="group/artifact w-full max-w-[36rem] overflow-hidden rounded-[18px] bg-[var(--color-bg-muted)]">
      <a href={artifact.url} target="_blank" rel="noopener noreferrer" tabIndex={-1} aria-hidden
        className="relative m-1.5 mb-0 block aspect-[16/8.5] overflow-hidden rounded-[13px] bg-[var(--color-preview-canvas,var(--color-surface))]">
        <div ref={frame} className="absolute inset-0">
          {visible && (
            <iframe src={artifact.url} title={title} loading="lazy" sandbox="allow-scripts" referrerPolicy="no-referrer" tabIndex={-1}
              onLoad={() => setLoaded(true)}
              className={cn('pointer-events-none absolute left-0 top-0 h-[250%] w-[250%] origin-top-left scale-[0.4] border-0 bg-white transition-opacity duration-300',
                loaded ? 'opacity-100' : 'opacity-0')} />
          )}
          {!loaded && (
            <span className="absolute inset-0 flex items-center justify-center text-[var(--color-fg-faint)]">
              <AppWindow size={26} strokeWidth={1.6} aria-hidden />
            </span>
          )}
        </div>
        <span aria-hidden className="absolute inset-0 bg-[var(--color-fg)] opacity-0 transition-opacity duration-200 group-hover/artifact:opacity-[0.03]" />
      </a>
      <div className="flex min-w-0 items-center gap-3 px-3.5 py-2.5">
        <span className="inline-flex size-9 shrink-0 items-center justify-center rounded-[11px] bg-[var(--color-surface)] text-[var(--color-accent)] shadow-[var(--shadow-xs)]">
          <AppWindow size={17} aria-hidden />
        </span>
        <div className="min-w-0 flex-1">
          <p className="truncate text-[13.5px] font-medium text-[var(--color-fg)]" title={title}>{title}</p>
          <p className="truncate text-[12px] text-[var(--color-fg-muted)]" title={artifact.folder ? t('outputs.savedTo', { folder: artifact.folder }) : undefined}>
            <span className="font-medium text-[var(--color-fg-subtle)]">{t('outputs.artifact')}</span> · {meta}
          </p>
        </div>
        <Tooltip content={copied ? t('outputs.linkCopied') : t('outputs.copyLink')}>
          <button type="button" className={ICON_BUTTON} aria-label={copied ? t('outputs.linkCopied') : t('outputs.copyLink')} onClick={() => void copy(artifact.url)}>
            {copied ? <Check size={15} aria-hidden /> : <Link2 size={15} aria-hidden />}
          </button>
        </Tooltip>
        <a href={artifact.url} target="_blank" rel="noopener noreferrer" data-work-artifact-open
          className="interactive inline-flex h-8 shrink-0 items-center gap-1 rounded-full bg-[var(--color-fg)] pl-3 pr-2.5 text-[12.5px] font-medium text-[var(--color-fg-inverted)] hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)]">
          {t('outputs.open')}<ArrowUpRight size={13} aria-hidden />
        </a>
      </div>
    </article>
  )
}

const imageUrl = ({ mimeType, data }: WorkImage) => `data:${mimeType || 'image/png'};base64,${data}`

function GeneratedImages({ images, onLoadFile }: { images: WorkGeneratedImage[]; onLoadFile?: LoadWorkFile }) {
  const { t } = useTranslation('work')
  const folder = images[0].path.includes('/') ? images[0].path.slice(0, images[0].path.lastIndexOf('/')) : ''
  return (
    <section data-work-images aria-label={t('outputs.images', { count: images.length })} className="flex flex-col gap-1.5">
      <div className="flex flex-wrap gap-2">
        {images.map((image, index) => <GeneratedImage key={image.path} image={image} index={index} onLoadFile={onLoadFile} />)}
      </div>
      <p className="inline-flex items-center gap-1.5 px-0.5 text-[12px] text-[var(--color-fg-subtle)]">
        <ImageIcon size={12} aria-hidden />
        {t('outputs.imagesSaved', { count: images.length })}
        {folder && <span className="min-w-0 truncate font-mono text-[11.5px]" title={folder}>{folder}/</span>}
      </p>
    </section>
  )
}

function GeneratedImage({ image, index, onLoadFile }: { image: WorkGeneratedImage; index: number; onLoadFile?: LoadWorkFile }) {
  const { t } = useTranslation('work')
  const [src, setSrc] = useState<string | null>(null)
  const [state, setState] = useState<'idle' | 'loading' | 'failed'>(onLoadFile ? 'loading' : 'idle')
  const [open, setOpen] = useState(false)
  const name = image.path.slice(image.path.lastIndexOf('/') + 1)

  useEffect(() => {
    if (!onLoadFile) return
    let alive = true
    onLoadFile(image.path).then(
      (file) => { if (alive) { setSrc(imageUrl(file)); setState('idle') } },
      () => { if (alive) setState('failed') },
    )
    return () => { alive = false }
  }, [image.path, onLoadFile])

  return (
    <>
      <button type="button" data-work-generated-image disabled={!src} onClick={() => setOpen(true)}
        aria-label={t('outputs.imageAlt', { index: index + 1, name })} title={state === 'failed' ? t('session.imageMissing') : name}
        className="interactive relative inline-flex size-36 shrink-0 items-center justify-center overflow-hidden rounded-[16px] bg-[var(--color-bg-muted)] text-[var(--color-fg-faint)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)] enabled:hover:brightness-[0.97] disabled:cursor-default max-sm:size-28">
        {src ? <img src={src} alt="" draggable={false} className="size-full object-cover" />
          : state === 'loading' ? <Loader2 size={16} aria-hidden className="animate-spin motion-reduce:animate-none" />
            : <ImageIcon size={20} aria-hidden />}
      </button>
      {open && src && <ImageLightbox open onOpenChange={setOpen} src={src} alt={name} downloadUrl={src} filename={name} />}
    </>
  )
}

const compact = new Intl.NumberFormat(undefined, { notation: 'compact', maximumFractionDigits: 1 })

/** The agents a subagent call ran: each one's status, recent steps and answer. */
function SubagentRunCard({ run, live }: { run: WorkSubagentRun; live: boolean }) {
  const { t } = useTranslation('work')
  const done = run.tasks.filter((task) => task.status === 'done').length
  const running = run.tasks.some((task) => task.status === 'running' || task.status === 'pending') && live
  return (
    <section data-work-subagent={run.mode} aria-label={t('outputs.subagentTitle')} aria-busy={running || undefined}
      className="w-full max-w-[40rem] rounded-[20px] bg-[var(--color-bg-muted)] p-1">
      <div className="flex min-h-10 items-center gap-2.5 px-2.5 py-1">
        <span className="inline-flex size-7 shrink-0 items-center justify-center rounded-[9px] bg-[var(--color-surface)] text-[var(--color-accent)] shadow-[var(--shadow-xs)]">
          <Bot size={15} aria-hidden />
        </span>
        <span className="min-w-0 flex-1 truncate text-[13px] font-medium text-[var(--color-fg)]">
          {t(`outputs.subagentMode.${run.mode}`, { count: run.tasks.length })}
        </span>
        <span className="shrink-0 text-[12px] tabular-nums text-[var(--color-fg-subtle)]">
          {running ? <span className="work-shimmer">{t('outputs.subagentRunning')}</span> : t('outputs.subagentDone', { done, total: run.tasks.length })}
        </span>
      </div>
      <ol className="flex flex-col gap-1">
        {run.tasks.map((task, index) => <SubagentTaskRow key={index} task={task} index={index} chain={run.mode === 'chain'} single={run.tasks.length === 1} />)}
      </ol>
    </section>
  )
}

/** Markdown inside a card: body text at 13px and headings only a little larger. */
const CARD_PROSE = { '--text-base': '13px', '--text-md': '13px', '--text-lg': '13.5px', '--text-xl': '14px', '--text-2xl': '15px' } as CSSProperties

/** The first line of a Markdown answer as plain text, for a one-line preview. */
const previewLine = (markdown: string) => markdown.split('\n').map((line) => line.trim()).find(Boolean)
  ?.replace(/^(#{1,6}|[-*+>]|\d+[.)])\s+/, '').replace(/(\*\*|__|`)/g, '')

function SubagentTaskRow({ task, index, chain, single }: { task: WorkSubagentTask; index: number; chain: boolean; single: boolean }) {
  const { t } = useTranslation('work')
  const [open, setOpen] = useState(false)
  const lastStep = task.steps.at(-1)
  const subtitle = task.status === 'running' && lastStep ? `${t(`session.toolNames.${lastStep.tool}`, { defaultValue: lastStep.tool })} · ${lastStep.summary}`
    : task.status === 'error' ? task.error
      : previewLine(task.output) || task.task
  const usage = task.usage.input + task.usage.output
  return (
    <li data-work-subagent-task={task.agent} data-state={task.status} className="rounded-[16px] bg-[var(--color-surface)] shadow-[var(--shadow-xs)]">
      <button type="button" aria-expanded={open} onClick={() => setOpen(!open)}
        className="interactive flex w-full min-w-0 items-center gap-2.5 rounded-[16px] px-3 py-2 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)]">
        <span className="inline-flex w-4 shrink-0 justify-center">
          {task.status === 'running' ? <Loader2 size={14} aria-label={t('outputs.subagentStatus.running')} className="animate-spin text-[var(--color-accent)] motion-reduce:animate-none" />
            : task.status === 'done' ? <CircleCheck size={14} aria-label={t('outputs.subagentStatus.done')} className="text-[var(--color-success)]" />
              : task.status === 'error' ? <CircleX size={14} aria-label={t('outputs.subagentStatus.error')} className="text-[var(--color-danger)]" />
                : <span aria-label={t(`outputs.subagentStatus.${task.status}`)} className="size-2 rounded-full bg-[var(--color-fg-faint)]" />}
        </span>
        <span className="min-w-0 flex-1">
          <span className="flex min-w-0 items-center gap-1.5">
            {chain && !single && <span className="shrink-0 text-[11.5px] tabular-nums text-[var(--color-fg-subtle)]">{index + 1}.</span>}
            <span className="shrink-0 text-[13px] font-medium text-[var(--color-fg)]">{task.agent}</span>
            {task.source !== 'builtin' && (
              <span className="shrink-0 rounded-full bg-[var(--color-bg-muted)] px-1.5 text-[10.5px] leading-[18px] text-[var(--color-fg-muted)]">{t(`outputs.subagentSource.${task.source}`)}</span>
            )}
            {(task.status === 'aborted' || task.status === 'skipped') && (
              <span className="shrink-0 text-[11.5px] text-[var(--color-fg-subtle)]">{t(`outputs.subagentStatus.${task.status}`)}</span>
            )}
          </span>
          <span className={cn('block truncate text-[12px]', task.status === 'error' ? 'text-[var(--color-danger)]' : 'text-[var(--color-fg-muted)]',
            task.status === 'running' && lastStep && 'font-mono text-[11.5px]')}>{subtitle}</span>
        </span>
        <span className="shrink-0 text-[11.5px] tabular-nums text-[var(--color-fg-subtle)] max-sm:hidden">
          {t('outputs.subagentSteps', { count: task.stepCount })}{usage > 0 ? ` · ${compact.format(usage)}` : ''}
        </span>
        <ChevronRight size={14} aria-hidden className={cn('shrink-0 text-[var(--color-fg-faint)] transition-transform duration-200', open && 'rotate-90')} />
      </button>
      {open && (
        <div className="flex flex-col gap-2.5 px-3 pb-3 pl-9">
          <p className="whitespace-pre-wrap text-[12.5px] leading-relaxed text-[var(--color-fg-muted)] [overflow-wrap:anywhere]">{task.task}</p>
          {task.steps.length > 0 && (
            <ul aria-label={t('outputs.subagentStepsLabel')} className="flex flex-col gap-0.5 rounded-[12px] bg-[var(--color-bg-muted)] px-2.5 py-1.5">
              {task.stepCount > task.steps.length && (
                <li className="text-[11.5px] text-[var(--color-fg-subtle)]">{t('outputs.subagentEarlier', { count: task.stepCount - task.steps.length })}</li>
              )}
              {task.steps.map((step, position) => (
                <li key={position} className="flex min-w-0 items-center gap-2 text-[12px]">
                  <span className={cn('size-1.5 shrink-0 rounded-full', step.status === 'error' ? 'bg-[var(--color-danger)]' : step.status === 'running' ? 'bg-[var(--color-accent)]' : 'bg-[var(--color-fg-faint)]')} aria-hidden />
                  <span className="shrink-0 text-[var(--color-fg)]">{t(`session.toolNames.${step.tool}`, { defaultValue: step.tool })}</span>
                  <span className="min-w-0 truncate font-mono text-[11.5px] text-[var(--color-fg-muted)]" title={step.summary}>{step.summary}</span>
                </li>
              ))}
            </ul>
          )}
          {task.error && <p role="alert" className="rounded-[12px] bg-[var(--color-danger-soft)] px-3 py-2 text-[12.5px] text-[var(--color-danger)]">{task.error}</p>}
          {task.output.trim() && (
            <div className="max-h-80 overflow-y-auto rounded-[12px] bg-[var(--color-bg-muted)] px-3 py-2.5 [&_.prose-aivory>:first-child]:mt-0" style={CARD_PROSE}>
              <Markdown content={task.output} className="prose-full" />
            </div>
          )}
          {(task.usage.turns > 0 || task.model) && (
            <p className="text-[11.5px] tabular-nums text-[var(--color-fg-subtle)]">
              {[task.usage.turns ? t('outputs.subagentTurns', { count: task.usage.turns }) : '',
                usage ? `↑${compact.format(task.usage.input)} ↓${compact.format(task.usage.output)}` : '',
                task.model.slice(task.model.indexOf('/') + 1)].filter(Boolean).join(' · ')}
            </p>
          )}
        </div>
      )}
    </li>
  )
}
