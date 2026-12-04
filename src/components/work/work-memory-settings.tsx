import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { useTranslation } from 'react-i18next'
import { Brain, ChevronRight, Folder, FolderOpen, Loader2, RotateCcw } from '@/components/icons'
import { SettingsRow, SettingsSection } from '@/components/settings/settings-section'
import { Button } from '@/components/ui/button'
import { Switch } from '@/components/ui/switch'
import { toast } from '@/hooks/use-toast'
import { AgentError, agentCall, type WorkMemoryFile, type WorkMemoryProject } from '@/lib/desktop-agent'
import { builtinKey, setWorkToolEnabled, subscribeWorkTools, workToolsSnapshot } from '@/lib/work-tools'
import { cn, formatBytes } from '@/lib/utils'

type Target = { scope: 'global' } | { scope: 'project'; path: string }

const encoder = new TextEncoder()
const sizeOf = (text: string) => encoder.encode(text).length
/** Saved files end with a newline; an editor draft need not. */
const same = (a: string, b: string) => a.replace(/\s+$/, '') === b.replace(/\s+$/, '')

/**
 * Edits one memory file. Reloads when the window regains focus (the agent may
 * have changed it) unless there are unsaved edits; a save made over a newer
 * file is refused and the newer text is loaded.
 */
function MemoryEditor({ target, placeholder, onSaved }: { target: Target; placeholder?: string; onSaved?: () => void }) {
  const { t } = useTranslation('work')
  const [file, setFile] = useState<WorkMemoryFile | null>(null)
  const [draft, setDraft] = useState('')
  const [failed, setFailed] = useState(false)
  const [saving, setSaving] = useState(false)
  const params = target.scope === 'project' ? { scope: 'project', path: target.path } : { scope: 'global' }
  const key = JSON.stringify(params)
  const dirty = file ? !same(draft, file.text) : false
  const dirtyRef = useRef(dirty)
  dirtyRef.current = dirty

  const load = useCallback(async () => {
    try {
      const next = await agentCall<WorkMemoryFile>('memory.get', JSON.parse(key))
      setFile(next)
      setDraft(next.text)
      setFailed(false)
    } catch {
      setFailed(true)
    }
  }, [key])

  useEffect(() => {
    void load()
    const refresh = () => { if (!dirtyRef.current) void load() }
    window.addEventListener('focus', refresh)
    return () => window.removeEventListener('focus', refresh)
  }, [load])

  const size = sizeOf(draft)
  const limit = file?.limit ?? 32 * 1024
  const over = size > limit

  const save = async () => {
    if (!file || !dirty || over || saving) return
    setSaving(true)
    try {
      const next = await agentCall<WorkMemoryFile>('memory.put', { ...JSON.parse(key), text: draft, version: file.version })
      setFile(next)
      setDraft(next.text)
      toast.success(t('memory.saved'))
      onSaved?.()
    } catch (error) {
      const code = error instanceof AgentError ? error.code : ''
      if (code === 'memory_conflict') {
        toast.warning(t('memory.conflict'))
        await load()
      } else {
        toast.error(code === 'memory_too_large' ? t('memory.tooLarge', { size: formatBytes(limit) }) : t('memory.saveFailed'))
      }
    } finally {
      setSaving(false)
    }
  }

  if (failed) {
    return (
      <div className="flex items-center justify-between gap-3 rounded-[14px] bg-[var(--color-surface)] px-3.5 py-3 text-[13px] text-[var(--color-fg-muted)]">
        {t('memory.loadFailed')}
        <Button variant="ghost" size="xs" onClick={() => void load()}>{t('memory.retry')}</Button>
      </div>
    )
  }

  return (
    <div data-work-memory-editor={target.scope} className="flex flex-col gap-1.5">
      <div className="relative">
        <textarea
          aria-label={target.scope === 'global' ? t('memory.globalTitle') : t('memory.projectEditor', { name: file?.name ?? 'AGENTS.md' })}
          value={draft}
          disabled={!file}
          spellCheck={false}
          placeholder={placeholder}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => {
            if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's') { event.preventDefault(); void save() }
          }}
          className={cn(
            'block min-h-[13.5rem] w-full resize-y rounded-[14px] bg-[var(--color-surface)] px-3.5 py-3 font-mono text-[12.5px] leading-[1.65] text-[var(--color-fg)] shadow-[var(--shadow-xs)]',
            'placeholder:text-[var(--color-fg-faint)] outline-none transition-shadow focus-visible:ring-2 focus-visible:ring-[var(--color-ring)] disabled:opacity-60',
          )}
        />
        {!file && (
          <span className="pointer-events-none absolute inset-0 flex items-center justify-center text-[var(--color-fg-faint)]">
            <Loader2 size={16} aria-hidden className="animate-spin motion-reduce:animate-none" />
          </span>
        )}
      </div>
      <div className="flex min-h-8 flex-wrap items-center justify-between gap-2 px-1">
        <span className={cn('text-[11.5px] tabular-nums', over ? 'text-[var(--color-danger)]' : 'text-[var(--color-fg-subtle)]')} data-work-memory-size>
          {t('memory.size', { size: formatBytes(size), limit: formatBytes(limit) })}
          {file && !file.exists && <span className="text-[var(--color-fg-faint)]"> · {t('memory.notCreated')}</span>}
        </span>
        <span className="flex items-center gap-1.5">
          {dirty && (
            <Button variant="ghost" size="xs" leadingIcon={<RotateCcw size={13} aria-hidden />} onClick={() => file && setDraft(file.text)}>
              {t('memory.revert')}
            </Button>
          )}
          <Button size="xs" onClick={() => void save()} disabled={!dirty || over} loading={saving} data-work-memory-save>
            {t('memory.save')}
          </Button>
        </span>
      </div>
    </div>
  )
}

const ROW = 'interactive flex w-full min-w-0 items-center gap-3 rounded-[14px] px-2.5 py-2 text-left hover:bg-[var(--color-tool-idle)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)]'
const TILE = 'inline-flex size-8 shrink-0 items-center justify-center rounded-[10px] bg-[var(--color-surface)] text-[var(--color-fg-muted)] shadow-[var(--shadow-xs)]'

/** Settings → 工作记忆 (desktop only): global memory and each folder's memory. */
export function WorkMemorySettings() {
  const { t } = useTranslation('work')
  const { off } = useSyncExternalStore(subscribeWorkTools, workToolsSnapshot)
  const enabled = !off.has(builtinKey('memory'))
  const [projects, setProjects] = useState<WorkMemoryProject[] | null>(null)
  const [open, setOpen] = useState<string | null>(null)
  const [display, setDisplay] = useState('~/.aivory/AGENTS.md')

  const loadProjects = useCallback(() => {
    agentCall<WorkMemoryProject[]>('memory.projects').then(setProjects, () => setProjects([]))
  }, [])

  useEffect(() => {
    loadProjects()
    agentCall<WorkMemoryFile>('memory.get', { scope: 'global' }).then((file) => setDisplay(file.display), () => {})
  }, [loadProjects])

  const reveal = async (method: 'memory.reveal' | 'workspaces.reveal', path?: string) => {
    try {
      await agentCall(method, path ? { path } : {})
    } catch {
      toast.error(t('memory.revealFailed'))
    }
  }

  return (
    <>
      <SettingsSection title={t('memory.globalTitle')} description={t('memory.globalBody')}>
        <SettingsRow label={t('memory.enabled')} description={t('memory.enabledBody')}>
          <Switch checked={enabled} onCheckedChange={(value) => setWorkToolEnabled(builtinKey('memory'), value)} aria-label={t('memory.enabled')} />
        </SettingsRow>
        <div className="mt-3 rounded-[20px] bg-[var(--color-bg-muted)] p-1.5" data-work-memory-global>
          <div className="flex min-h-10 items-center gap-2.5 px-2 pb-1.5 pt-0.5">
            <span className="inline-flex size-7 shrink-0 items-center justify-center rounded-[9px] bg-[var(--color-surface)] text-[var(--color-accent)] shadow-[var(--shadow-xs)]">
              <Brain size={14} aria-hidden />
            </span>
            <span className="min-w-0 flex-1 truncate font-mono text-[12px] text-[var(--color-fg-muted)]" title={display}>{display}</span>
            <Button variant="ghost" size="xs" leadingIcon={<FolderOpen size={13} aria-hidden />} onClick={() => void reveal('memory.reveal')}>
              {t('memory.reveal')}
            </Button>
          </div>
          <MemoryEditor target={{ scope: 'global' }} placeholder={t('memory.globalPlaceholder')} />
        </div>
      </SettingsSection>

      <SettingsSection title={t('memory.projectTitle')} description={t('memory.projectBody')}>
        <div className="rounded-[20px] bg-[var(--color-bg-muted)] p-1" data-work-memory-projects>
          {projects === null ? (
            <div className="flex h-14 items-center justify-center text-[var(--color-fg-faint)]"><Loader2 size={16} aria-hidden className="animate-spin motion-reduce:animate-none" /></div>
          ) : projects.length === 0 ? (
            <p className="px-3.5 py-4 text-[13px] text-[var(--color-fg-muted)]">{t('memory.noProjects')}</p>
          ) : projects.map((project) => {
            const expanded = open === project.path
            return (
              <div key={project.path} className={cn('rounded-[16px]', expanded && 'bg-[var(--color-tool-idle)] pb-1.5')}>
                <button type="button" className={ROW} disabled={!project.exists} aria-expanded={expanded}
                  data-work-memory-project={project.name}
                  onClick={() => setOpen(expanded ? null : project.path)}>
                  <span className={TILE}><Folder size={15} aria-hidden /></span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[13px] font-medium text-[var(--color-fg)]">{project.name}</span>
                    <span className="block truncate font-mono text-[11px] text-[var(--color-fg-subtle)]" title={project.path}>{project.path}</span>
                  </span>
                  <span className="shrink-0 text-[12px] tabular-nums text-[var(--color-fg-subtle)]">
                    {!project.exists ? t('memory.folderMissing')
                      : project.hasMemory ? `${project.file} · ${formatBytes(project.size)}` : t('memory.empty')}
                  </span>
                  <ChevronRight size={14} aria-hidden className={cn('shrink-0 text-[var(--color-fg-faint)] transition-transform duration-200', expanded && 'rotate-90')} />
                </button>
                {expanded && (
                  <div className="px-1.5 pt-0.5">
                    <div className="flex items-center justify-between gap-2 px-1 pb-1.5">
                      <span className="text-[11.5px] text-[var(--color-fg-subtle)]">{t('memory.projectHint')}</span>
                      <Button variant="ghost" size="xs" leadingIcon={<FolderOpen size={13} aria-hidden />} onClick={() => void reveal('workspaces.reveal', project.path)}>
                        {t('memory.revealFolder')}
                      </Button>
                    </div>
                    <MemoryEditor target={{ scope: 'project', path: project.path }} placeholder={t('memory.projectPlaceholder')} onSaved={loadProjects} />
                  </div>
                )}
              </div>
            )
          })}
        </div>
      </SettingsSection>
    </>
  )
}

export default WorkMemorySettings
