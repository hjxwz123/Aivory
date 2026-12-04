import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { AppWindow, ArrowUpRight, Brain, Check, Image as ImageIcon, Link2, Loader2 } from '@/components/icons'
import { ImageLightbox } from '@/components/chat/image-lightbox'
import { Tooltip } from '@/components/ui/tooltip'
import { useCopy } from '@/hooks/use-clipboard'
import { useOpenSettings } from '@/hooks/use-open-settings'
import type { WorkArtifact, WorkGeneratedImage, WorkImage, WorkMemoryChange, WorkMessage } from '@/lib/desktop-agent'
import { cn, formatBytes } from '@/lib/utils'
import type { WorkStep } from './work-model'

/** Loads an image the agent saved in the task's folder (workspace-relative path). */
export type LoadWorkFile = (path: string) => Promise<WorkImage>

/** The Artifacts, images and memory changes a turn produced, shown under the answer. */
export function TurnOutputs({ steps, results, onLoadFile }: {
  steps: WorkStep[]
  results: Record<string, WorkMessage>
  onLoadFile?: LoadWorkFile
}) {
  const artifacts: { id: string; artifact: WorkArtifact }[] = []
  const images: WorkGeneratedImage[] = []
  const memories: { id: string; memory: WorkMemoryChange }[] = []
  for (const step of steps) {
    if (step.type !== 'tool' || !step.block.toolCallId) continue
    const result = results[step.block.toolCallId]
    if (!result || result.isError) continue
    if (result.artifact) artifacts.push({ id: step.block.toolCallId, artifact: result.artifact })
    if (result.images?.length) images.push(...result.images)
    if (result.memory) memories.push({ id: step.block.toolCallId, memory: result.memory })
  }
  if (!artifacts.length && !images.length && !memories.length) return null
  return (
    <div className="flex flex-col gap-2.5" data-work-outputs>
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
