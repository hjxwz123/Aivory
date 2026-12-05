import { useState, useSyncExternalStore, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { Blocks, ChevronRight, ImagePlus, Loader2, Paperclip, Plus } from '@/components/icons'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Tooltip } from '@/components/ui/tooltip'
import { cn } from '@/lib/utils'
import { builtinKey, subscribeWorkTools, workToolsSnapshot } from '@/lib/work-tools'
import { WORK_TOOL_BUILTINS, workBuiltinAvailable } from './work-tool-builtins'
import { WorkToolsPanel } from './work-tools-menu'

interface Action {
  onPick: () => void
  disabled?: boolean
  busy?: boolean
}

interface WorkAddMenuProps {
  disabled?: boolean
  /** Attach images from the computer (also by paste and drop). */
  images?: Action
  /** Attach files the agent may read (desktop only). */
  files?: Action
  /** Connectors, MCP services, skills and built-in tools. */
  connectors?: boolean
}

const ITEM = cn(
  'interactive flex w-full min-w-0 items-center gap-3 rounded-[12px] px-2.5 py-2 text-left',
  'hover:bg-[var(--color-bg-muted)] focus-visible:bg-[var(--color-bg-muted)] focus-visible:outline-none disabled:pointer-events-none disabled:opacity-45',
)
const TILE = 'inline-flex size-8 shrink-0 items-center justify-center rounded-[10px] bg-[var(--color-bg-muted)] text-[var(--color-fg-muted)]'

function Item({ icon, title, detail, trailing, onClick, disabled, ...rest }: {
  icon: ReactNode
  title: string
  detail?: string
  trailing?: ReactNode
  onClick: () => void
  disabled?: boolean
  'data-work-add'?: string
}) {
  return (
    <button type="button" className={ITEM} onClick={onClick} disabled={disabled} {...rest}>
      <span className={TILE}>{icon}</span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[13px] font-medium text-[var(--color-fg)]">{title}</span>
        {detail && <span className="block truncate text-[11.5px] text-[var(--color-fg-subtle)]">{detail}</span>}
      </span>
      {trailing}
    </button>
  )
}

/**
 * The composer's "+": add images or files, and reach the connectors panel
 * (which opens in place, with a way back).
 */
export function WorkAddMenu({ disabled, images, files, connectors }: WorkAddMenuProps) {
  const { t } = useTranslation('work')
  const [open, setOpen] = useState(false)
  const [panel, setPanel] = useState<'root' | 'tools'>('root')
  const { catalog, off } = useSyncExternalStore(subscribeWorkTools, workToolsSnapshot)
  const count = connectors ? WORK_TOOL_BUILTINS.filter(({ id }) => workBuiltinAvailable(catalog, id) && !off.has(builtinKey(id))).length : 0
  if (!images && !files && !connectors) return null
  const busy = images?.busy || files?.busy
  const pick = (action: Action) => { setOpen(false); action.onPick() }

  return (
    <Popover open={open} onOpenChange={(value) => { setOpen(value); if (!value) setPanel('root') }}>
      <Tooltip content={t('add.title')}>
        <PopoverTrigger asChild disabled={disabled}>
          <button type="button" aria-label={t('add.title')} data-work-add-menu
            className={cn(
              'interactive inline-flex size-8 shrink-0 items-center justify-center rounded-full text-[var(--color-fg-muted)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)] disabled:pointer-events-none disabled:opacity-40',
              'bg-[var(--color-tool-idle)] hover:text-[var(--color-fg)] data-[state=open]:text-[var(--color-fg)]',
            )}>
            {busy ? <Loader2 size={15} aria-hidden className="animate-spin motion-reduce:animate-none" />
              : <Plus size={16} aria-hidden className="transition-transform duration-200 [[data-state=open]>&]:rotate-45" />}
          </button>
        </PopoverTrigger>
      </Tooltip>
      <PopoverContent side="top" align="start" sideOffset={8} collisionPadding={12}
        className={cn('max-w-[calc(100vw-2rem)] p-1.5', panel === 'tools' ? 'w-[22.5rem]' : 'w-[18.5rem]')}>
        {panel === 'tools' ? (
          <WorkToolsPanel onBack={() => setPanel('root')} onClose={() => { setOpen(false); setPanel('root') }} />
        ) : (
          <div data-work-add-panel className="flex flex-col">
            {images && (
              <Item data-work-add="image" icon={<ImagePlus size={15} aria-hidden />} title={t('add.image')} detail={t('add.imageDetail')}
                onClick={() => pick(images)} disabled={images.disabled} />
            )}
            {files && (
              <Item data-work-add="file" icon={<Paperclip size={15} aria-hidden />} title={t('add.file')} detail={t('add.fileDetail')}
                onClick={() => pick(files)} disabled={files.disabled} />
            )}
            {connectors && (
              <>
                {(images || files) && <div aria-hidden className="mx-2.5 my-1 h-px bg-[var(--color-divider)]" />}
                <Item data-work-add="tools" icon={<Blocks size={15} aria-hidden />} title={t('tools.title')} detail={t('add.toolsDetail')}
                  onClick={() => setPanel('tools')}
                  trailing={<span className="inline-flex shrink-0 items-center gap-1 text-[12px] tabular-nums text-[var(--color-fg-subtle)]">
                    {count > 0 && <span className="rounded-full bg-[var(--color-accent-soft)] px-1.5 py-px text-[11px] font-medium text-[var(--color-accent)]">{count}</span>}
                    <ChevronRight size={14} aria-hidden />
                  </span>} />
              </>
            )}
          </div>
        )}
      </PopoverContent>
    </Popover>
  )
}
