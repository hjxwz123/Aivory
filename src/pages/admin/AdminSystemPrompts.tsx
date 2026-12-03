import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { adminApi, ApiError } from '@/api'
import type { ApiSystemPrompt, ApiSystemPromptConfig } from '@/api/types'
import { AdminPageHeader } from '@/components/admin/admin-page-header'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { Field } from '@/components/ui/label'
import { PanelFallback } from '@/components/ui/panel-fallback'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { toast } from '@/hooks/use-toast'
import { cn } from '@/lib/utils'

const GROUPS = ['routing', 'memory', 'moderation', 'conversation', 'rag', 'research', 'image', 'tools']
const ENGINES = ['chat', 'decision', 'shared'] as const
const STATUSES = ['all', 'custom', 'unsaved'] as const
/** Prompt languages the server supports, in display order. Names are shown in their own language. */
const LANGUAGE_NAMES: Record<string, string> = { zh: '简体中文', 'zh-Hant': '繁體中文', en: 'English', ja: '日本語', fr: 'Français' }
const LANGUAGE_ORDER = Object.keys(LANGUAGE_NAMES)

type Family = {
  /** Shared key: the prompt ID without its language suffix. */
  key: string
  name: string
  group: string
  engine: ApiSystemPrompt['engine']
  /** Language versions, ordered by LANGUAGE_ORDER. A single-language prompt has one entry. */
  variants: ApiSystemPrompt[]
}

/** `conversation.identity.zh` → `conversation.identity`; un-suffixed prompts stand alone. */
function familyKey(prompt: ApiSystemPrompt) {
  return prompt.locale && prompt.id.endsWith(`.${prompt.locale}`) ? prompt.id.slice(0, -(prompt.locale.length + 1)) : prompt.id
}

function buildFamilies(prompts: ApiSystemPrompt[]): Family[] {
  const byKey = new Map<string, Family>()
  for (const prompt of prompts) {
    const key = familyKey(prompt)
    const family = byKey.get(key) ?? { key, name: prompt.name, group: prompt.group, engine: prompt.engine, variants: [] }
    family.variants.push(prompt)
    byKey.set(key, family)
  }
  for (const family of byKey.values()) {
    family.variants.sort((a, b) => LANGUAGE_ORDER.indexOf(a.locale ?? '') - LANGUAGE_ORDER.indexOf(b.locale ?? ''))
  }
  return [...byKey.values()]
}

/**
 * The first line of the real upstream text, used as the title so the page shows
 * what is actually sent to the model rather than a description of it.
 */
function headline(text: string, fallback: string) {
  const line = text.split('\n').map((l) => l.trim()).find(Boolean)
  if (!line) return fallback
  return line.length > 90 ? `${line.slice(0, 89)}…` : line
}

/** Prefer the language the admin is working in, then English, then whatever exists. */
function pickVariant(family: Family, locale: string | undefined, uiLocale: string) {
  return family.variants.find((v) => v.locale === locale)
    ?? family.variants.find((v) => v.locale === uiLocale)
    ?? family.variants.find((v) => v.locale === 'en')
    ?? family.variants[0]
}

export default function AdminSystemPrompts() {
  const { t, i18n } = useTranslation(['admin', 'common'])
  const uiLocale = LANGUAGE_NAMES[i18n.language] ? i18n.language : 'en'
  const [config, setConfig] = useState<ApiSystemPromptConfig | null>(null)
  const [draft, setDraft] = useState<Record<string, string>>({})
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  const [query, setQuery] = useState('')
  const [group, setGroup] = useState('all')
  const [engine, setEngine] = useState('all')
  const [status, setStatus] = useState<(typeof STATUSES)[number]>('all')
  const [selectedKey, setSelectedKey] = useState('decision.tool_scope.instructions')
  const [selectedLocale, setSelectedLocale] = useState<string | undefined>(undefined)
  const listRef = useRef<HTMLElement>(null)

  const load = useCallback(async () => {
    setLoading(true)
    setError('')
    try {
      const result = await adminApi.systemPrompts()
      setConfig(result)
      setDraft(result.overrides)
    } catch (err) {
      setError(err instanceof ApiError ? err.message : t('admin:common.failed'))
    } finally {
      setLoading(false)
    }
  }, [t])

  useEffect(() => { void load() }, [load])

  const families = useMemo(() => buildFamilies(config?.prompts ?? []), [config])
  const changed = useMemo(() => Object.fromEntries(
    (config?.prompts ?? [])
      .filter((p) => (draft[p.id] ?? '') !== (config?.overrides[p.id] ?? ''))
      .map((p) => [p.id, draft[p.id] ?? '']),
  ), [config, draft])
  const changeCount = Object.keys(changed).length

  useEffect(() => {
    if (!changeCount) return
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = '' }
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [changeCount])

  const isCustom = useCallback((p: ApiSystemPrompt) => (draft[p.id] ?? '').trim() !== '', [draft])
  const isUnsaved = useCallback((p: ApiSystemPrompt) => (draft[p.id] ?? '') !== (config?.overrides[p.id] ?? ''), [config, draft])

  const visible = useMemo(() => {
    const text = query.trim().toLocaleLowerCase()
    return families.filter((family) => {
      if (group !== 'all' && family.group !== group) return false
      if (engine !== 'all' && family.engine !== engine) return false
      if (status === 'custom' && !family.variants.some(isCustom)) return false
      if (status === 'unsaved' && !family.variants.some(isUnsaved)) return false
      if (!text) return true
      return family.variants.some((p) =>
        `${family.name} ${p.id} ${p.format} ${p.notes} ${p.default} ${draft[p.id] ?? ''}`.toLocaleLowerCase().includes(text))
    })
  }, [families, query, group, engine, status, draft, isCustom, isUnsaved])

  const family = visible.find((f) => f.key === selectedKey) ?? visible[0]
  const variant = family ? pickVariant(family, selectedLocale, uiLocale) : undefined
  const isLanguageSet = !!family && family.variants.length > 1

  function selectFamily(next: Family) {
    setSelectedKey(next.key)
    setSelectedLocale(pickVariant(next, undefined, uiLocale).locale)
  }

  useEffect(() => {
    const list = listRef.current
    const item = list?.querySelector<HTMLElement>('[aria-current="true"]')
    if (!list || !item) return
    const frame = list.getBoundingClientRect()
    const row = item.getBoundingClientRect()
    if (row.top < frame.top) list.scrollTop += row.top - frame.top
    else if (row.bottom > frame.bottom) list.scrollTop += row.bottom - frame.bottom
  }, [family?.key])

  const value = variant ? draft[variant.id] ?? '' : ''
  const byteCount = new TextEncoder().encode(value).length
  const maxBytes = variant?.max_bytes ?? config?.max_prompt_bytes ?? 65536
  const tooLong = !!config && config.prompts.some((p) => changed[p.id] !== undefined && new TextEncoder().encode(changed[p.id]).length > (p.max_bytes ?? config.max_prompt_bytes))
  const invalidVariables = !!config && config.prompts.some((p) => changed[p.id]?.trim() && p.variables?.some((variable) => !changed[p.id].includes(variable)))
  const missingVariables = variant?.variables?.filter((name) => value.trim() && !value.includes(name)) ?? []

  async function save() {
    setSaving(true)
    try {
      const result = await adminApi.updateSystemPrompts(changed)
      setConfig(result)
      setDraft(result.overrides)
      toast.success(t('admin:systemPrompts.saved'))
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : t('admin:common.failed'))
    } finally {
      setSaving(false)
    }
  }

  const setValue = (id: string, next: string) => setDraft((old) => ({ ...old, [id]: next }))
  const languageLabel = (p: ApiSystemPrompt) => (p.locale ? LANGUAGE_NAMES[p.locale] ?? p.locale : t('admin:systemPrompts.singleVersion'))

  return (
    <div>
      <AdminPageHeader
        title={t('admin:systemPrompts.title')}
        description={t('admin:systemPrompts.lead')}
        actionsClassName="w-full sm:w-auto"
        actions={(
          <div className="flex items-center gap-2">
            <Button variant="secondary" disabled={!changeCount || saving} onClick={() => setDraft(config?.overrides ?? {})}>
              {t('admin:systemPrompts.discard')}
            </Button>
            <Button disabled={!changeCount || saving || tooLong || invalidVariables} onClick={() => void save()}>
              {saving ? t('admin:common.saving') : t('admin:systemPrompts.save', { count: changeCount })}
            </Button>
          </div>
        )}
      />

      {loading ? <PanelFallback /> : error ? (
        <div role="alert" className="mt-6 space-y-3">
          <p className="text-sm">{error}</p>
          <Button variant="secondary" onClick={() => void load()}>{t('admin:systemPrompts.retry')}</Button>
        </div>
      ) : config ? (
        <>
          <div className="mt-6 grid gap-2 sm:grid-cols-[minmax(0,1fr)_repeat(3,minmax(0,11rem))]">
            <Input aria-label={t('admin:systemPrompts.search')} placeholder={t('admin:systemPrompts.search')} value={query} onChange={(e) => setQuery(e.target.value)} />
            <Select value={group} onValueChange={setGroup}>
              <SelectTrigger aria-label={t('admin:systemPrompts.group')}><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="all">{t('admin:systemPrompts.allGroups')}</SelectItem>
                {GROUPS.map((key) => <SelectItem key={key} value={key}>{t(`admin:systemPrompts.groups.${key}`)}</SelectItem>)}
              </SelectContent>
            </Select>
            <Select value={engine} onValueChange={setEngine}>
              <SelectTrigger aria-label={t('admin:systemPrompts.engine')}><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="all">{t('admin:systemPrompts.allEngines')}</SelectItem>
                {ENGINES.map((key) => <SelectItem key={key} value={key}>{t(`admin:systemPrompts.engines.${key}`)}</SelectItem>)}
              </SelectContent>
            </Select>
            <Select value={status} onValueChange={(v) => setStatus(v as (typeof STATUSES)[number])}>
              <SelectTrigger aria-label={t('admin:systemPrompts.status')}><SelectValue /></SelectTrigger>
              <SelectContent>
                {STATUSES.map((key) => <SelectItem key={key} value={key}>{t(`admin:systemPrompts.statuses.${key}`)}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
          <p className="mt-3 text-xs text-[var(--color-fg-muted)]" aria-live="polite">
            {t('admin:systemPrompts.count', { count: visible.length, total: families.length })}
            {changeCount > 0 && ` · ${t('admin:systemPrompts.unsaved', { count: changeCount })}`}
          </p>

          <div className="mt-4 grid min-w-0 gap-5 lg:grid-cols-[17rem_minmax(0,1fr)] lg:gap-0">
            <nav
              ref={listRef}
              aria-label={t('admin:systemPrompts.list')}
              className="max-h-72 overflow-y-auto overscroll-contain rounded-[12px] border border-[var(--color-border)] p-1.5 lg:max-h-[72vh] lg:rounded-none lg:rounded-l-[10px] lg:border-r-0"
            >
              {visible.length === 0 && <p className="p-3 text-sm text-[var(--color-fg-muted)]">{t('admin:systemPrompts.empty')}</p>}
              {visible.map((f) => {
                const selected = f.key === family?.key
                const customCount = f.variants.filter(isCustom).length
                const unsavedCount = f.variants.filter(isUnsaved).length
                return (
                  <button
                    type="button"
                    key={f.key}
                    aria-current={selected ? 'true' : undefined}
                    onClick={() => selectFamily(f)}
                    className={cn(
                      'flex w-full items-start gap-3 rounded-[8px] px-2.5 py-2 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)]',
                      selected ? 'bg-[var(--color-accent-soft)]' : 'hover:bg-[var(--color-bg-muted)]',
                    )}
                  >
                    <span className="min-w-0 flex-1">
                      <span className={cn('block truncate text-sm', selected ? 'font-semibold text-[var(--color-fg)]' : 'font-medium text-[var(--color-fg)]')}>{headline(pickVariant(f, undefined, uiLocale).default, f.name)}</span>
                      <span className="mt-0.5 block truncate text-xs text-[var(--color-fg-subtle)]">{f.name}</span>
                      <span className="mt-0.5 block truncate text-xs text-[var(--color-fg-muted)]">
                        {t(`admin:systemPrompts.groups.${f.group}`, { defaultValue: f.group })}
                        {' · '}
                        {f.variants.length > 1
                          ? t('admin:systemPrompts.languageCount', { count: f.variants.length })
                          : languageLabel(f.variants[0])}
                      </span>
                    </span>
                    <span className="mt-0.5 flex shrink-0 flex-col items-end gap-1 text-[12px] leading-4">
                      {f.variants.length > 1 && customCount > 0 && (
                        <span className="text-[var(--color-fg-muted)]">{t('admin:systemPrompts.customCount', { custom: customCount, total: f.variants.length })}</span>
                      )}
                      {f.variants.length <= 1 && customCount > 0 && (
                        <span className="text-[var(--color-fg-muted)]">{t('admin:systemPrompts.custom')}</span>
                      )}
                      {unsavedCount > 0 && (
                        <span className="rounded-full bg-[var(--color-warning-soft,var(--color-bg-muted))] px-1.5 py-px text-[var(--color-warning)]">{t('admin:systemPrompts.modified')}</span>
                      )}
                    </span>
                  </button>
                )
              })}
            </nav>

            {family && variant && (
              <section
                aria-labelledby="prompt-editor-heading"
                className="min-w-0 space-y-5 rounded-[12px] border border-[var(--color-border)] p-4 sm:p-5 lg:rounded-l-none lg:border-l-0"
              >
                <header className="space-y-2">
                  <h2 id="prompt-editor-heading" className="break-words text-[15px] font-semibold leading-6 text-[var(--color-fg)]">{headline(variant.default, family.name)}</h2>
                  <p className="text-xs text-[var(--color-fg-muted)]">{family.name}</p>
                  <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-[var(--color-fg-muted)]">
                    <span className="rounded-full bg-[var(--color-bg-muted)] px-2 py-0.5">{t(`admin:systemPrompts.groups.${family.group}`, { defaultValue: family.group })}</span>
                    <span className="rounded-full bg-[var(--color-bg-muted)] px-2 py-0.5">{t(`admin:systemPrompts.engines.${family.engine}`)}</span>
                    <code className="break-all font-mono text-[12px] text-[var(--color-fg-subtle)]">{family.key}</code>
                  </p>
                </header>

                {isLanguageSet ? (
                  <div className="space-y-2">
                    <p className="text-xs font-medium text-[var(--color-fg)]">{t('admin:systemPrompts.languageVersions')}</p>
                    <div role="group" aria-label={t('admin:systemPrompts.languageVersions')} className="inline-flex max-w-full flex-wrap gap-1 rounded-[8px] bg-[var(--color-bg-muted)] p-1">
                      {family.variants.map((v) => {
                        const on = v.id === variant.id
                        const custom = isCustom(v)
                        const unsaved = isUnsaved(v)
                        return (
                          <button
                            type="button"
                            key={v.id}
                            aria-pressed={on}
                            onClick={() => setSelectedLocale(v.locale)}
                            className={cn(
                              'inline-flex items-center gap-1.5 rounded-[8px] px-2.5 py-1 text-[13px] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)]',
                              on ? 'bg-[var(--color-surface)] font-medium text-[var(--color-fg)] shadow-[var(--shadow-xs)]' : 'text-[var(--color-fg-muted)] hover:text-[var(--color-fg)]',
                            )}
                          >
                            {LANGUAGE_NAMES[v.locale ?? ''] ?? v.locale}
                            {(custom || unsaved) && (
                              <span
                                aria-label={unsaved ? t('admin:systemPrompts.modified') : t('admin:systemPrompts.custom')}
                                className={cn('size-1.5 rounded-full', unsaved ? 'bg-[var(--color-warning)]' : 'bg-[var(--color-accent)]')}
                              />
                            )}
                          </button>
                        )
                      })}
                    </div>
                    <p className="text-xs text-[var(--color-fg-muted)]">{t('admin:systemPrompts.languageHint')}</p>
                  </div>
                ) : variant.locale ? (
                  <p className="text-xs text-[var(--color-fg-muted)]">
                    {t('admin:systemPrompts.languageOnly', { language: languageLabel(variant) })}
                  </p>
                ) : null}

                <dl className="grid gap-x-6 gap-y-2 text-xs leading-5 text-[var(--color-fg-muted)] sm:grid-cols-[auto_minmax(0,1fr)]">
                  <dt className="font-medium text-[var(--color-fg)]">{t('admin:systemPrompts.format')}</dt>
                  <dd>{variant.format}</dd>
                  {variant.notes && (<><dt className="font-medium text-[var(--color-fg)]">{t('admin:systemPrompts.about')}</dt><dd>{variant.notes}</dd></>)}
                  {!!variant.variables?.length && (
                    <>
                      <dt className="font-medium text-[var(--color-fg)]">{t('admin:systemPrompts.variables')}</dt>
                      <dd><code className="font-mono">{variant.variables.join(' · ')}</code></dd>
                    </>
                  )}
                </dl>

                <Field label={t('admin:systemPrompts.override')} htmlFor="system-prompt-override" hint={t('admin:systemPrompts.blankHint')}>
                  <Textarea
                    id="system-prompt-override"
                    value={value}
                    rows={12}
                    disabled={saving}
                    onChange={(e) => setValue(variant.id, e.target.value)}
                    placeholder={t('admin:systemPrompts.blankHint')}
                    spellCheck={false}
                    aria-invalid={byteCount > maxBytes || missingVariables.length > 0}
                    aria-describedby="system-prompt-help"
                    className="resize-y font-mono text-[13px] leading-6"
                  />
                  <div id="system-prompt-help" className="mt-2 flex flex-wrap justify-between gap-2 text-xs text-[var(--color-fg-muted)]">
                    <span>{byteCount.toLocaleString()} / {maxBytes.toLocaleString()} bytes</span>
                    <span>{value.trim() ? t('admin:systemPrompts.custom') : t('admin:systemPrompts.defaultStatus')}</span>
                  </div>
                  {missingVariables.length > 0 && <p role="alert" className="mt-2 text-xs text-[var(--color-danger)]">{t('admin:systemPrompts.missingVariables', { variables: missingVariables.join(', ') })}</p>}
                  {tooLong && <p role="alert" className="mt-2 text-xs text-[var(--color-danger)]">{t('admin:systemPrompts.tooLong')}</p>}
                </Field>

                <div className="flex flex-wrap gap-2">
                  <Button variant="secondary" disabled={saving || !value} onClick={() => setValue(variant.id, '')}>{t('admin:systemPrompts.reset')}</Button>
                  <Button variant="ghost" disabled={saving || !variant.default} onClick={() => setValue(variant.id, variant.default)}>{t('admin:systemPrompts.copyDefault')}</Button>
                </div>

                <details key={variant.id} className="border-t border-[var(--color-border)] pt-4">
                  <summary className="cursor-pointer text-sm font-medium">{t('admin:systemPrompts.builtin')}</summary>
                  <pre className="mt-3 max-h-[32rem] overflow-auto whitespace-pre-wrap break-words rounded-md bg-[var(--color-bg-muted)] p-4 font-mono text-xs leading-6">{variant.default || t('admin:systemPrompts.noDefault')}</pre>
                </details>
              </section>
            )}
          </div>
        </>
      ) : null}
    </div>
  )
}
