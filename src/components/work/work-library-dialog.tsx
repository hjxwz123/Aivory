import { useEffect, useState, useSyncExternalStore } from 'react'
import { useTranslation } from 'react-i18next'
import { Blocks, Download, FileArchive, FileText, Loader2 } from '@/components/icons'
import { Button } from '@/components/ui/button'
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { SegmentedControl } from '@/components/ui/segmented-control'
import { cn } from '@/lib/utils'
import { Textarea } from '@/components/ui/textarea'
import { toast } from '@/hooks/use-toast'
import { agentCall, AgentError, type WorkMcpView, type WorkSkillEntry } from '@/lib/desktop-agent'
import { activateWorkTools, importWorkConnector, importWorkSkill, subscribeWorkTools, workToolsSnapshot } from '@/lib/work-tools'
import { useAuth } from '@/store/auth'
import { isPersonalCatalogItem } from './use-work-official'
import { workLibraryErrorKey } from './work-errors'
import { WorkResourceRow } from './work-library-ui'

type Source = 'account' | 'file' | 'text'
type ImportProps = {
  installedIds: string[]
  onClose: () => void
} & (
  | { kind: 'mcp'; onImport: (view: WorkMcpView) => void }
  | { kind: 'skill'; onImport: (view: WorkSkillEntry[]) => void }
)

const archiveLimit = 10 * 1024 * 1024
const configLimit = 256 * 1024

async function readArchive(file: File) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result).split(',')[1])
    reader.onerror = () => reject(reader.error)
    reader.readAsDataURL(file)
  })
}

export function WorkImportDialog(props: ImportProps) {
  const { t } = useTranslation('work')
  const signedIn = useAuth((state) => Boolean(state.user))
  const [source, setSource] = useState<Source>(signedIn ? 'account' : 'file')
  const [busy, setBusy] = useState<string | null>(null)
  const [document, setDocument] = useState('')
  const [file, setFile] = useState<File | null>(null)
  const [error, setError] = useState('')
  const { catalog, catalogState } = useSyncExternalStore(subscribeWorkTools, workToolsSnapshot)
  const skills = props.kind === 'skill'
  const options: { value: Source; label: string }[] = [
    { value: 'account', label: t('library.account') },
    { value: 'file', label: t(skills ? 'library.zip' : 'library.json') },
  ]
  if (skills) options.push({ value: 'text', label: t('library.paste') })

  useEffect(() => {
    if (source === 'account' && signedIn) void activateWorkTools()
  }, [source, signedIn])

  const run = async (id?: string) => {
    setBusy(id ?? 'local')
    setError('')
    try {
      let partial = false
      if (id) {
        if (props.kind === 'mcp') props.onImport(await importWorkConnector(id))
        else {
          const result = await importWorkSkill(id)
          props.onImport(result.installed)
          partial = result.partial
        }
      } else if (props.kind === 'mcp') {
        if (!file || !/\.json$/i.test(file.name) || file.size > configLimit) throw new AgentError('invalid_mcp_file', '')
        let config: unknown
        try { config = JSON.parse((await file.text()).replace(/^\uFEFF/, '')) } catch { throw new AgentError('invalid_mcp_file', '') }
        props.onImport(await agentCall<WorkMcpView>('mcp.importLocal', { config }))
      } else {
        if (source === 'file' && (!file || !/\.zip$/i.test(file.name) || file.size > archiveLimit)) throw new AgentError('invalid_skill', '')
        const params = source === 'text' ? { source: 'text', document } : { source: 'zip', data: await readArchive(file!) }
        props.onImport(await agentCall<WorkSkillEntry[]>('skills.import', params))
      }
      if (partial) toast.warning(t('library.partial'))
      else toast.success(t('library.imported'))
      if (!id) props.onClose()
    } catch (failure) { setError(t(workLibraryErrorKey(failure))) }
    finally { setBusy(null) }
  }

  // Official items are added from the library page itself; the account source holds the member's own.
  const items = (skills ? catalog.skills : catalog.servers).filter(isPersonalCatalogItem)
  return (
    <Dialog open onOpenChange={(open) => { if (!open && busy === null) props.onClose() }}>
      <DialogContent size="md" closeDisabled={busy !== null}>
        <DialogHeader>
          <DialogTitle>{t(skills ? 'library.importSkill' : 'library.importMcp')}</DialogTitle>
          <DialogDescription>{t('library.scope')}</DialogDescription>
        </DialogHeader>
        <DialogBody className="space-y-3">
          <SegmentedControl label={t('library.source')} value={source} options={options} onChange={(next) => { if (!busy) { setSource(next); setError('') } }} />
          {source === 'account' ? (
            !signedIn ? <p className="text-sm text-[var(--color-fg-muted)]">{t('library.signIn')}</p>
              : catalogState === 'failed' ? (
                <div className="flex flex-wrap items-center justify-between gap-2 text-sm text-[var(--color-fg-muted)]">
                  {t('library.catalogFailed')}
                  <Button size="sm" variant="secondary" onClick={() => void activateWorkTools()}>{t('memory.retry')}</Button>
                </div>
              ) : catalogState !== 'ready' ? (
                <p role="status" className="flex items-center gap-2 py-2 text-sm text-[var(--color-fg-muted)]">
                  <Loader2 size={14} aria-hidden className="animate-spin motion-reduce:animate-none" />{t('tools.loading')}
                </p>
              ) : items.length === 0 ? <p className="py-2 text-sm text-[var(--color-fg-muted)]">{t('library.noAccountItems')}</p>
                : (
                  <ul className="quiet-list">
                    {items.map((item) => {
                      const installed = props.installedIds.includes(item.id)
                      const unavailable = !skills && (!('connection' in item) || !item.connection)
                      const Icon = skills ? FileText : Blocks
                      return (
                        <WorkResourceRow key={item.id} icon={<Icon size={15} aria-hidden />} name={item.name} detail={item.description}>
                          <Button size="xs" variant="secondary" disabled={Boolean(busy) || installed || unavailable}
                            aria-label={t('library.importNamed', { name: item.name })}
                            loading={busy === item.id} className="max-w-28 whitespace-normal leading-tight sm:max-w-none"
                            onClick={() => void run(item.id)}>
                            {installed ? t('library.installed') : unavailable ? t('library.unavailable') : t('library.import')}
                          </Button>
                        </WorkResourceRow>
                      )
                    })}
                  </ul>
                )
          ) : source === 'text' ? (
            <Textarea aria-label="SKILL.md" className="min-h-40 resize-y font-mono text-[13px]" spellCheck={false} maxLength={configLimit}
              value={document} onChange={(event) => { setDocument(event.target.value); setError('') }}
              placeholder={t('library.pasteHint')} disabled={Boolean(busy)} />
          ) : (
            <div className="space-y-2">
              <label className={cn(
                'flex min-w-0 items-center gap-3 rounded-[12px] bg-[var(--color-bg-muted)] px-3 py-3 text-left',
                'focus-within:ring-2 focus-within:ring-[var(--color-ring)]',
                busy ? 'opacity-60' : 'cursor-pointer hover:bg-[var(--color-tool-idle)] interactive',
              )}>
                <input type="file" accept={skills ? '.zip,application/zip' : '.json,application/json'} disabled={Boolean(busy)}
                  aria-label={t(skills ? 'library.chooseZip' : 'library.chooseJson')}
                  className="sr-only" onClick={(event) => { event.currentTarget.value = '' }}
                  onChange={(event) => { setFile(event.target.files?.[0] ?? null); setError('') }} />
                <span className="grid size-9 shrink-0 place-items-center rounded-[10px] bg-[var(--color-surface)] text-[var(--color-fg-muted)]">
                  {skills ? <FileArchive size={17} aria-hidden /> : <FileText size={17} aria-hidden />}
                </span>
                <span className="flex min-w-0 flex-col">
                  <span className="truncate text-[13px] font-medium" title={file?.name}>{file?.name ?? t(skills ? 'library.chooseZip' : 'library.chooseJson')}</span>
                  {file && <span className="text-xs text-[var(--color-fg-muted)]">{t(skills ? 'library.chooseZip' : 'library.chooseJson')}</span>}
                </span>
              </label>
              <p className="text-xs leading-relaxed text-[var(--color-fg-muted)]">{t(skills ? 'library.zipHint' : 'library.jsonHint')}</p>
            </div>
          )}
          {error && <p role="alert" className="text-[13px] text-[var(--color-danger)]">{error}</p>}
        </DialogBody>
        {source !== 'account' && (
          <DialogFooter>
            <Button size="sm" variant="ghost" disabled={Boolean(busy)} onClick={props.onClose}>{t('library.close')}</Button>
            <Button size="sm" loading={Boolean(busy)} disabled={source === 'file' ? !file : !document.trim()}
              onClick={() => void run()} leadingIcon={<Download size={14} aria-hidden />}>
              {t('library.import')}
            </Button>
          </DialogFooter>
        )}
      </DialogContent>
    </Dialog>
  )
}

export function WorkRemoveResource({ name, busy, onClose, onRemove }: { name: string; busy: boolean; onClose: () => void; onRemove: () => void }) {
  const { t } = useTranslation('work')
  return (
    <Dialog open onOpenChange={(open) => { if (!open && !busy) onClose() }}>
      <DialogContent size="sm" closeDisabled={busy}>
        <DialogHeader>
          <DialogTitle>{t('library.removeTitle', { name })}</DialogTitle>
          <DialogDescription>{t('library.removeDetail')}</DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button variant="ghost" disabled={busy} onClick={onClose}>{t('library.close')}</Button>
          <Button variant="destructive" disabled={busy} onClick={onRemove}>{t('library.remove')}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
