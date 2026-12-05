import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Download, FileArchive, FileText } from '@/components/icons'
import { Button } from '@/components/ui/button'
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { SegmentedControl } from '@/components/ui/segmented-control'
import { cn } from '@/lib/utils'
import { Textarea } from '@/components/ui/textarea'
import { toast } from '@/hooks/use-toast'
import { agentCall, AgentError, type WorkMcpView, type WorkSkillEntry } from '@/lib/desktop-agent'
import { workLibraryErrorKey } from './work-errors'

type Source = 'file' | 'text'
type ImportProps = {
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

/** Imports the member's own skill (ZIP or pasted SKILL.md) or MCP servers (an mcpServers JSON file) to this computer. */
export function WorkImportDialog(props: ImportProps) {
  const { t } = useTranslation('work')
  const [source, setSource] = useState<Source>('file')
  const [busy, setBusy] = useState<string | null>(null)
  const [document, setDocument] = useState('')
  const [file, setFile] = useState<File | null>(null)
  const [error, setError] = useState('')
  const skills = props.kind === 'skill'
  const options: { value: Source; label: string }[] = [{ value: 'file', label: t(skills ? 'library.zip' : 'library.json') }]
  if (skills) options.push({ value: 'text', label: t('library.paste') })

  const run = async () => {
    setBusy('local')
    setError('')
    try {
      if (props.kind === 'mcp') {
        if (!file || !/\.json$/i.test(file.name) || file.size > configLimit) throw new AgentError('invalid_mcp_file', '')
        let config: unknown
        try { config = JSON.parse((await file.text()).replace(/^\uFEFF/, '')) } catch { throw new AgentError('invalid_mcp_file', '') }
        props.onImport(await agentCall<WorkMcpView>('mcp.importLocal', { config }))
      } else {
        if (source === 'file' && (!file || !/\.zip$/i.test(file.name) || file.size > archiveLimit)) throw new AgentError('invalid_skill', '')
        const params = source === 'text' ? { source: 'text', document } : { source: 'zip', data: await readArchive(file!) }
        props.onImport(await agentCall<WorkSkillEntry[]>('skills.import', params))
      }
      toast.success(t('library.imported'))
      props.onClose()
    } catch (failure) { setError(t(workLibraryErrorKey(failure))) }
    finally { setBusy(null) }
  }

  return (
    <Dialog open onOpenChange={(open) => { if (!open && busy === null) props.onClose() }}>
      <DialogContent size="md" closeDisabled={busy !== null}>
        <DialogHeader>
          <DialogTitle>{t(skills ? 'library.importSkill' : 'library.importMcp')}</DialogTitle>
          <DialogDescription>{t('library.scope')}</DialogDescription>
        </DialogHeader>
        <DialogBody className="space-y-3">
          {options.length > 1 && <SegmentedControl label={t('library.source')} value={source} options={options} onChange={(next) => { if (!busy) { setSource(next); setError('') } }} />}
          {source === 'text' ? (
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
        <DialogFooter>
          <Button size="sm" variant="ghost" disabled={Boolean(busy)} onClick={props.onClose}>{t('library.close')}</Button>
          <Button size="sm" loading={Boolean(busy)} disabled={source === 'file' ? !file : !document.trim()}
            onClick={() => void run()} leadingIcon={<Download size={14} aria-hidden />}>
            {t('library.import')}
          </Button>
        </DialogFooter>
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
