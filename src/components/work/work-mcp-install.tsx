import { useCallback, useEffect, useId, useMemo, useState, type FormEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { ExternalLink, Loader2 } from '@/components/icons'
import { Button } from '@/components/ui/button'
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { toast } from '@/hooks/use-toast'
import { AgentError, type WorkMarketItem, type WorkMcpDraft, type WorkMcpView } from '@/lib/desktop-agent'
import { configSummary, installMarketMcp, installRegistryMcp, marketMcpDraft, registryMcpDraft } from '@/lib/work-market'
import { workLibraryErrorKey } from './work-errors'
import { WorkCatalogLogo } from './work-market-ui'
import { WorkNotice } from './work-ui'

const NAME = /^[A-Za-z0-9_-]{1,64}$/

function parseConfig(text: string): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(text)
    return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null
  } catch { return null }
}

/**
 * Installs a connector into this computer's mcp.json: shows what will run or
 * be reached and asks for the values its published config leaves open (API
 * keys and the like). A ModelScope config can also be edited; a registry
 * connector's address is read from the registry again by the host.
 */
export function WorkMcpInstallDialog({ item, onClose, onInstalled }: {
  item: WorkMarketItem
  onClose: () => void
  /** The connector list after the install, and the name it was saved under. */
  onInstalled: (view: WorkMcpView, name: string) => void
}) {
  const registry = item.source === 'registry'
  const { t, i18n } = useTranslation('work')
  const [draft, setDraft] = useState<WorkMcpDraft | null>(null)
  const [loadError, setLoadError] = useState<unknown>(null)
  const [name, setName] = useState('')
  const [values, setValues] = useState<Record<string, string>>({})
  const [json, setJson] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const nameId = useId()
  const formId = useId()
  const language = i18n.resolvedLanguage ?? i18n.language

  const load = useCallback(async () => {
    setLoadError(null)
    setDraft(null)
    try {
      const next = registry ? await registryMcpDraft(item.id) : await marketMcpDraft(item.id, language)
      setDraft(next)
      setName(next.name)
      setValues(Object.fromEntries(next.fields.map((field) => [field.key, field.value])))
      setJson(next.config ? JSON.stringify(next.config, null, 2) : '')
    } catch (failure) {
      setLoadError(failure ?? new Error('failed'))
    }
  }, [item.id, language, registry])
  useEffect(() => { void load() }, [load])

  const config = useMemo(() => parseConfig(json), [json])
  const summary = configSummary(config ?? draft?.config ?? null)
  const validName = NAME.test(name)
  const ready = Boolean(draft?.config)

  const install = async (event: FormEvent) => {
    event.preventDefault()
    if (busy || !ready || !validName) return
    if (!registry && !config) {
      setError(t('library.invalidMcp'))
      return
    }
    setBusy(true)
    setError('')
    try {
      if (registry) {
        const result = await installRegistryMcp(item, { name, values })
        onInstalled(result.view, result.name)
      } else {
        onInstalled(await installMarketMcp(item, { name, config: config!, values }), name)
        toast.success(t('library.installedToast', { name: item.name }))
      }
      onClose()
    } catch (failure) {
      setError(failure instanceof AgentError && failure.code === 'mcp_exists' ? t('library.nameTaken') : t(workLibraryErrorKey(failure)))
    } finally { setBusy(false) }
  }

  return (
    <Dialog open onOpenChange={(open) => { if (!open && !busy) onClose() }}>
      <DialogContent size="md" closeDisabled={busy} data-work-mcp-install={item.id}>
        <DialogHeader>
          <div className="flex min-w-0 items-center gap-3 pr-6 max-sm:pr-10">
            <WorkCatalogLogo src={item.logo} name={item.name} seed={item.id} />
            <div className="min-w-0">
              <DialogTitle className="truncate">{t('library.installTitle', { name: item.name })}</DialogTitle>
              <DialogDescription className="mt-0.5">{t(registry ? 'library.registryScope' : 'library.installScope')}</DialogDescription>
            </div>
          </div>
        </DialogHeader>
        <DialogBody className="space-y-5">
          {loadError ? (
            <WorkNotice tone="danger" action={<Button size="xs" variant="ghost" onClick={() => void load()}>{t('memory.retry')}</Button>}>
              {t(workLibraryErrorKey(loadError))}
            </WorkNotice>
          ) : !draft ? (
            <div role="status" aria-label={t('tools.loading')} className="flex h-24 items-center justify-center text-[var(--color-fg-faint)]">
              <Loader2 size={16} aria-hidden className="animate-spin motion-reduce:animate-none" />
            </div>
          ) : !draft.config ? (
            <WorkNotice action={(
              <a href={item.url} target="_blank" rel="noreferrer" className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-sm text-[12.5px] font-medium text-[var(--color-fg)] hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)]">
                {t('library.openModelScope')}<ExternalLink size={12} aria-hidden />
              </a>
            )}>{t('library.noRunnableConfig')}</WorkNotice>
          ) : (
            <form id={formId} onSubmit={(event) => void install(event)} className="space-y-5">
              <div className="space-y-1.5">
                <label htmlFor={nameId} className="text-[13px] font-medium">{t('mcp.addName')}</label>
                <Input id={nameId} value={name} onChange={(event) => { setName(event.target.value); setError('') }}
                  invalid={Boolean(name) && !validName} maxLength={64} spellCheck={false} disabled={busy} />
                {Boolean(name) && !validName && <p className="text-xs text-[var(--color-danger)]">{t('library.nameRule')}</p>}
              </div>
              {summary && (
                <div className="space-y-1.5">
                  <p className="text-[13px] font-medium">{t(summary.kind === 'command' ? 'library.willRun' : 'library.willConnect')}</p>
                  <p className="rounded-[10px] bg-[var(--color-bg-muted)] px-3 py-2 font-mono text-[12.5px] leading-relaxed [overflow-wrap:anywhere]" data-work-mcp-install-summary>
                    {summary.text}
                  </p>
                  {summary.kind === 'command' && <p className="text-xs leading-relaxed text-[var(--color-fg-muted)]">{t('library.commandWarning')}</p>}
                </div>
              )}
              {draft.fields.length > 0 && (
                <section className="space-y-3" aria-label={t('library.fieldsTitle')}>
                  <h3 className="text-[13px] font-medium">{t('library.fieldsTitle')}</h3>
                  {draft.fields.map((field) => (
                    <label key={field.key} className="block space-y-1.5" data-work-mcp-install-field={field.key}>
                      <span className="flex min-w-0 items-baseline gap-2">
                        <span className="min-w-0 truncate font-mono text-[12.5px]" title={field.key}>{field.key}</span>
                        {field.required && <span className="shrink-0 text-[11.5px] text-[var(--color-warning)]">{t('library.required')}</span>}
                      </span>
                      {field.description && <span className="block text-xs leading-relaxed text-[var(--color-fg-muted)]">{field.description}</span>}
                      <Input type={field.secret ? 'password' : 'text'} autoComplete="off" spellCheck={false} disabled={busy}
                        value={values[field.key] ?? ''} placeholder={t('library.fieldPlaceholder')} className="text-[13px]"
                        onChange={(event) => setValues((current) => ({ ...current, [field.key]: event.target.value }))} />
                    </label>
                  ))}
                </section>
              )}
              {!registry && <details className="group/config">
                <summary className="cursor-pointer rounded-sm text-[13px] text-[var(--color-fg-muted)] hover:text-[var(--color-fg)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)]">
                  {t('library.editConfig')}
                </summary>
                <Textarea aria-label={t('library.mcpConfig')} spellCheck={false} value={json} disabled={busy} maxLength={256 * 1024}
                  aria-invalid={!config || undefined} className="mt-2 min-h-40 resize-y font-mono text-[12.5px]"
                  onChange={(event) => { setJson(event.target.value); setError('') }} />
              </details>}
            </form>
          )}
          {error && !loadError && <p role="alert" className="text-[13px] text-[var(--color-danger)]">{error}</p>}
        </DialogBody>
        <DialogFooter>
          <Button variant="ghost" disabled={busy} onClick={onClose}>{t('library.close')}</Button>
          {ready && (
            <Button type="submit" form={formId} loading={busy} disabled={!validName || (!registry && !config)}>
              {t(registry ? 'mcp.add' : 'library.install')}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
