import { useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import '@/i18n/work-resources'
import { KeyRound, Plus, Search, ShieldCheck, Trash2 } from '@/components/icons'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { SettingsSection } from '@/components/settings/settings-section'
import { useSettingsModal } from '@/store/settings-modal'
import { Input } from '@/components/ui/input'
import { Field } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { toast } from '@/hooks/use-toast'
import type { WorkCustomApi, WorkCustomModel, WorkCustomProvider, WorkProvider, WorkThinkingLevel } from '@/lib/desktop-agent'
import { useWork } from '@/store/work'
import { WorkProviderLogin } from './work-provider-login'
import { useProviderLogin } from './use-provider-login'
import { workErrorMessage } from './work-errors'

const APIS: WorkCustomApi[] = ['openai-completions', 'openai-responses', 'anthropic-messages', 'google-generative-ai', 'deepseek']
const DEFAULT_URLS: Partial<Record<WorkCustomApi, string>> = {
  'google-generative-ai': 'https://generativelanguage.googleapis.com/v1beta',
  deepseek: 'https://api.deepseek.com',
}

function configurableLevels(api: WorkCustomApi, id: string): WorkThinkingLevel[] {
  if (api === 'deepseek' || (api === 'openai-completions' && /(?:^|[/_-])deepseek(?:[/_-]|$)/i.test(id))) {
    return /deepseek-(?:v4|flash|pro)(?:[-.]|$)/i.test(id) ? ['off', 'low', 'high', 'max'] : ['off', 'high']
  }
  if (api === 'google-generative-ai') {
    if (/gemini-3-pro/i.test(id)) return ['low', 'high']
    if (/gemini-3\.1-flash-lite-image/i.test(id)) return ['minimal', 'high']
    if (/gemini-4-(?:neon|hydrogen)/i.test(id)) return ['low', 'medium', 'high', 'xhigh']
    if (/gemini-(?:3\.\d+-pro|3\.8-flash|[4-9])/i.test(id)) return ['low', 'medium', 'high']
    if (/gemini-2\.5-pro/i.test(id)) return ['minimal', 'low', 'medium', 'high']
    if (/gemini-2\.5/i.test(id)) return ['off', 'minimal', 'low', 'medium', 'high']
    return ['minimal', 'low', 'medium', 'high']
  }
  return ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', ...(api === 'anthropic-messages' ? ['max' as const] : [])]
}

/** Models and API keys for work mode. Keys go to the desktop shell, never to the server. */
export default function WorkModelSettings() {
  const { t } = useTranslation('work')
  const open = useSettingsModal((s) => s.open && s.tab === 'models')
  const providers = useWork((s) => s.providers)
  const customProviders = useWork((s) => s.customProviders)
  const [query, setQuery] = useState('')
  const login = useProviderLogin(open)

  useEffect(() => {
    if (!open) return
    void useWork.getState().loadProviders().catch((error) => toast.error(workErrorMessage(t, error)))
  }, [open, t])

  const builtIn = useMemo(() => {
    const term = query.trim().toLowerCase()
    return providers
      .filter((provider) => !provider.custom && (provider.apiKey || provider.oauth))
      .filter((provider) => !term || provider.name.toLowerCase().includes(term) || provider.id.includes(term))
      .sort((a, b) => Number(b.configured) - Number(a.configured) || a.name.localeCompare(b.name))
  }, [providers, query])

  return (
    <SettingsSection title={t('settings.title')}>
      <div className="flex flex-col gap-4 py-2">
        <p className="flex items-center gap-2 text-[13px] text-[var(--color-fg-muted)]">
          <ShieldCheck size={14} aria-hidden />
          {t('settings.persistent')}
        </p>
        {login.view && <WorkProviderLogin key={login.view.id} view={login.view}
          providerName={providers.find((provider) => provider.id === login.view?.providerId)?.name ?? login.view.providerId} />}

        <section aria-labelledby="work-settings-builtin" className="flex flex-col gap-2">
          <div className="flex items-center justify-between gap-3">
            <h3 id="work-settings-builtin" className="text-[14px] font-semibold text-[var(--color-fg)]">{t('settings.builtIn')}</h3>
            <div className="relative w-48">
              <Search size={13} aria-hidden className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-[var(--color-fg-subtle)]" />
              <Input value={query} onChange={(event) => setQuery(event.target.value)} placeholder={t('settings.search')} aria-label={t('settings.search')} className="h-8 pl-7 text-[13px]" />
            </div>
          </div>
          <ul className="flex max-h-[22rem] flex-col overflow-y-auto rounded-popup border border-[var(--color-border-subtle)]">
            {builtIn.map((provider) => <ProviderRow key={provider.id} provider={provider} login={login} />)}
            {builtIn.length === 0 ? <li className="px-3 py-4 text-center text-[13px] text-[var(--color-fg-subtle)]">{t('settings.noMatch')}</li> : null}
          </ul>
        </section>

        <section aria-labelledby="work-settings-custom" className="flex flex-col gap-2">
          <h3 id="work-settings-custom" className="text-[14px] font-semibold text-[var(--color-fg)]">{t('settings.custom')}</h3>
          <p className="text-[12.5px] text-[var(--color-fg-muted)]">{t('settings.customLead')}</p>
          <CustomProviders items={customProviders} />
        </section>
      </div>
    </SettingsSection>
  )
}

function statusLabel(t: (key: string) => string, provider: WorkProvider): { label: string; variant: 'success' | 'neutral' | 'info' } {
  if (!provider.configured) return { label: t('settings.notConfigured'), variant: 'neutral' }
  if (provider.source === 'environment') return { label: t('settings.fromEnvironment'), variant: 'info' }
  return { label: t('settings.configured'), variant: 'success' }
}

function ProviderRow({ provider, login }: { provider: WorkProvider; login: ReturnType<typeof useProviderLogin> }) {
  const { t } = useTranslation('work')
  const [editing, setEditing] = useState(false)
  const [key, setKey] = useState('')
  const [busy, setBusy] = useState(false)
  const status = statusLabel(t, provider)
  const savedHere = provider.configured && provider.source === 'runtime'

  const save = async () => {
    if (!key.trim()) return
    setBusy(true)
    try {
      await useWork.getState().saveKey(provider.id, key)
      setKey('')
      setEditing(false)
      toast.success(t('settings.saved'))
    } catch (error) {
      toast.error(workErrorMessage(t, error))
    } finally {
      setBusy(false)
    }
  }
  const remove = async () => {
    setBusy(true)
    try {
      await useWork.getState().deleteKey(provider.id)
      toast.success(t('settings.removed'))
    } catch (error) {
      toast.error(workErrorMessage(t, error))
    } finally {
      setBusy(false)
    }
  }

  return (
    <li className="flex flex-col gap-2 border-b border-[var(--color-border-subtle)] px-3 py-2.5 last:border-b-0">
      <div className="flex min-w-0 items-center gap-2">
        <span className="min-w-0 flex-1 truncate text-[13.5px] font-medium text-[var(--color-fg)]">{provider.name}</span>
        <Badge size="xs" variant={status.variant}>{status.label}</Badge>
        {provider.apiKey && !editing ? (
          <>
            <Button size="xs" variant="secondary" leadingIcon={<KeyRound size={12} aria-hidden />} onClick={() => setEditing(true)} disabled={busy}>
              {provider.configured ? t('settings.replaceKey') : t('settings.setKey')}
            </Button>
            {savedHere ? (
              <Button size="xs" variant="ghost" aria-label={t('settings.remove')} title={t('settings.remove')} onClick={() => void remove()} disabled={busy}>
                <Trash2 size={12} aria-hidden />
              </Button>
            ) : null}
          </>
        ) : null}
      </div>
      {(provider.methods?.length > 0 || provider.storedCredential) && (
        <div className="flex flex-wrap gap-1">
          {provider.methods.includes('oauth') && <Button size="xs" variant="secondary" disabled={login.busy || login.active}
            onClick={() => void login.start(provider.id, 'oauth')}>{t('auth.signIn')}</Button>}
          {provider.methods.includes('api_key') && <Button size="xs" variant="ghost" disabled={login.busy || login.active}
            onClick={() => void login.start(provider.id, 'api_key')}>{t('auth.guidedKey')}</Button>}
          {provider.storedCredential && <Button size="xs" variant="ghost" disabled={login.busy || login.active}
            onClick={() => void login.logout(provider.id)}>{t('auth.signOut')}</Button>}
        </div>
      )}
      {editing ? (
        <form
          className="flex items-center gap-2"
          onSubmit={(event) => { event.preventDefault(); void save() }}
        >
          <Input
            type="password"
            autoComplete="off"
            autoFocus
            value={key}
            onChange={(event) => setKey(event.target.value)}
            placeholder={t('settings.apiKey')}
            aria-label={`${provider.name} ${t('settings.apiKey')}`}
            className="h-8 flex-1 text-[13px]"
          />
          <Button size="sm" type="submit" loading={busy} disabled={!key.trim()}>{t('settings.save')}</Button>
          <Button size="sm" variant="ghost" type="button" onClick={() => { setEditing(false); setKey('') }}>{t('settings.cancel')}</Button>
        </form>
      ) : null}
    </li>
  )
}

interface CustomDraft {
  id: string
  name: string
  baseUrl: string
  api: WorkCustomApi
  models: string
  modelOptions: Record<string, WorkCustomModel>
  apiKey: string
}

const EMPTY_DRAFT: CustomDraft = { id: '', name: '', baseUrl: '', api: 'openai-completions', models: '', modelOptions: {}, apiKey: '' }

function ModelOptions({ model, api, index, onChange }: {
  model: WorkCustomModel
  api: WorkCustomApi
  index: number
  onChange: (model: WorkCustomModel) => void
}) {
  const { t } = useTranslation('work')
  const levels = configurableLevels(api, model.id)
  const selection = model.thinkingLevels
  const mode = selection ? 'custom' : model.reasoning === false ? 'off' : 'auto'
  const key = `work-custom-model-${index}`
  return (
    <fieldset className="grid min-w-0 gap-2 rounded-popup border border-[var(--color-border-subtle)] p-3 sm:col-span-2 sm:grid-cols-2">
      <legend className="max-w-full truncate px-1 text-[12px] font-medium text-[var(--color-fg-muted)]">{model.id}</legend>
      <Field label={t('settings.contextWindow')} htmlFor={`${key}-context`}>
        <Input id={`${key}-context`} inputMode="numeric" value={model.contextWindow ?? ''} placeholder={t('settings.thinkingAuto')}
          onChange={(event) => onChange({ ...model, contextWindow: Number.parseInt(event.target.value.replace(/\D/g, ''), 10) || undefined })} />
      </Field>
      <Field label={t('session.thinkingLevel')} htmlFor={`${key}-thinking`}>
        <Select value={mode} onValueChange={(value) => onChange({
          ...model,
          reasoning: value === 'off' ? false : undefined,
          thinkingLevels: value === 'custom' ? levels.filter((level) => level === 'low' || level === 'high') : undefined,
        })}>
          <SelectTrigger id={`${key}-thinking`}><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="auto">{t('settings.thinkingAuto')}</SelectItem>
            <SelectItem value="off">{t('settings.thinkingProviderDefault')}</SelectItem>
            <SelectItem value="custom">{t('settings.thinkingCustom')}</SelectItem>
          </SelectContent>
        </Select>
      </Field>
      {selection && (
        <div role="group" aria-label={t('settings.thinkingCustom')} className="flex flex-wrap items-center gap-x-4 gap-y-2 sm:col-span-2">
          {levels.map((level) => (
            <label key={level} className="inline-flex items-center gap-1.5 text-[12px] text-[var(--color-fg-muted)]">
              <Checkbox checked={selection.includes(level)}
                onChange={(event) => onChange({ ...model, thinkingLevels: event.target.checked
                  ? [...selection, level] : selection.filter((item) => item !== level) })} />
              {t(`session.thinkingLevels.${level}`)}
            </label>
          ))}
        </div>
      )}
    </fieldset>
  )
}

function CustomProviders({ items }: { items: WorkCustomProvider[] }) {
  const { t } = useTranslation('work')
  const [draft, setDraft] = useState<CustomDraft | null>(null)
  const [editingId, setEditingId] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const ids = [...new Set(draft?.models.split(/[,\n]/).map((id) => id.trim()).filter(Boolean))].slice(0, 21)
  const models = ids.map((id) => draft && Object.hasOwn(draft.modelOptions, id) ? draft.modelOptions[id] : { id })
  const invalidLevels = models.some((model) => model.thinkingLevels && !model.thinkingLevels.some((level) => level !== 'off'))

  const edit = (provider: WorkCustomProvider) => {
    setEditingId(provider.id)
    setDraft({
      id: provider.id, name: provider.name, baseUrl: provider.baseUrl, api: provider.api,
      models: provider.models.map((model) => model.id).join(', '),
      modelOptions: Object.fromEntries(provider.models.map((model) => [model.id, model])),
      apiKey: '',
    })
  }

  const save = async () => {
    if (!draft) return
    setBusy(true)
    try {
      await useWork.getState().saveCustomProvider({
        id: draft.id.trim(), name: draft.name.trim() || draft.id.trim(), baseUrl: draft.baseUrl.trim(), api: draft.api, models,
        ...(draft.apiKey.trim() ? { apiKey: draft.apiKey.trim() } : {}),
      })
      setDraft(null)
      setEditingId(null)
      toast.success(t('settings.saved'))
    } catch (error) {
      toast.error(workErrorMessage(t, error))
    } finally {
      setBusy(false)
    }
  }

  const remove = async (id: string) => {
    setBusy(true)
    try {
      await useWork.getState().deleteCustomProvider(id)
      toast.success(t('settings.removed'))
    } catch (error) {
      toast.error(workErrorMessage(t, error))
    } finally {
      setBusy(false)
    }
  }

  const update = (patch: Partial<CustomDraft>) => setDraft((current) => (current ? { ...current, ...patch } : current))
  const setModelOptions = (model: WorkCustomModel) => setDraft((current) => current && ({
    ...current, modelOptions: { ...current.modelOptions, [model.id]: model },
  }))

  return (
    <div className="flex flex-col gap-2">
      {items.length > 0 ? (
        <ul className="flex flex-col rounded-popup border border-[var(--color-border-subtle)]">
          {items.map((provider) => (
            <li key={provider.id} className="flex min-w-0 items-center gap-2 border-b border-[var(--color-border-subtle)] px-3 py-2.5 last:border-b-0">
              <div className="min-w-0 flex-1">
                <div className="truncate text-[13.5px] font-medium text-[var(--color-fg)]">{provider.name}</div>
                <div className="truncate font-mono text-[12px] text-[var(--color-fg-subtle)]">{provider.baseUrl} · {provider.models.map((model) => model.id).join(', ')}</div>
              </div>
              <Button size="xs" variant="secondary" onClick={() => edit(provider)} disabled={busy}>{t('settings.edit')}</Button>
              <Button size="xs" variant="ghost" aria-label={t('settings.remove')} title={t('settings.remove')} onClick={() => void remove(provider.id)} disabled={busy}>
                <Trash2 size={12} aria-hidden />
              </Button>
            </li>
          ))}
        </ul>
      ) : null}

      {draft ? (
        <form
          className="grid gap-3 rounded-popup border border-[var(--color-border-subtle)] p-3 sm:grid-cols-2"
          onSubmit={(event) => { event.preventDefault(); void save() }}
        >
          <Field label={t('settings.id')} htmlFor="work-custom-id" hint={t('settings.idHint')}>
            <Input id="work-custom-id" value={draft.id} disabled={editingId !== null} onChange={(event) => update({ id: event.target.value.toLowerCase() })} placeholder="local" required />
          </Field>
          <Field label={t('settings.name')} htmlFor="work-custom-name">
            <Input id="work-custom-name" value={draft.name} onChange={(event) => update({ name: event.target.value })} placeholder={t('settings.namePlaceholder')} />
          </Field>
          <Field label={t('settings.baseUrl')} htmlFor="work-custom-url" className="sm:col-span-2">
            <Input id="work-custom-url" value={draft.baseUrl} onChange={(event) => update({ baseUrl: event.target.value })}
              placeholder={DEFAULT_URLS[draft.api] ?? 'http://127.0.0.1:11434/v1'} required={!DEFAULT_URLS[draft.api]} />
          </Field>
          <Field label={t('settings.api')} htmlFor="work-custom-api">
            <Select value={draft.api} onValueChange={(api) => update({ api: api as WorkCustomApi })}>
              <SelectTrigger id="work-custom-api"><SelectValue /></SelectTrigger>
              <SelectContent>
                {APIS.map((api) => <SelectItem key={api} value={api}>{t(`settings.apis.${api}`)}</SelectItem>)}
              </SelectContent>
            </Select>
          </Field>
          <Field label={t('settings.modelIds')} htmlFor="work-custom-models" hint={t('settings.modelIdsHint')} className="sm:col-span-2">
            <Input id="work-custom-models" value={draft.models} onChange={(event) => update({ models: event.target.value })} placeholder="qwen3-coder, llama3.3" required />
          </Field>
          {models.map((model, index) => (
            <ModelOptions key={model.id} model={model} api={draft.api} index={index} onChange={setModelOptions} />
          ))}
          <Field label={t('settings.keyOptional')} htmlFor="work-custom-key" hint={editingId ? t('settings.keepKey') : undefined} className="sm:col-span-2">
            <Input id="work-custom-key" type="password" autoComplete="off" value={draft.apiKey} onChange={(event) => update({ apiKey: event.target.value })} />
          </Field>
          <div className="flex justify-end gap-2 sm:col-span-2">
            <Button type="button" variant="ghost" onClick={() => { setDraft(null); setEditingId(null) }}>{t('settings.cancel')}</Button>
            <Button type="submit" loading={busy} disabled={!draft.id.trim() || (!draft.baseUrl.trim() && !DEFAULT_URLS[draft.api]) || !models.length || models.length > 20 || invalidLevels}>{t('settings.save')}</Button>
          </div>
        </form>
      ) : (
        <Button variant="secondary" size="sm" className="w-fit" leadingIcon={<Plus size={13} aria-hidden />} onClick={() => { setEditingId(null); setDraft(EMPTY_DRAFT) }}>
          {t('settings.add')}
        </Button>
      )}
    </div>
  )
}
