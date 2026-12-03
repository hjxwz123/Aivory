import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Eye, LockKeyhole, Mail, Plus, Trash2 } from '@/components/icons'
import { adminApi, ApiError } from '@/api'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Field } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { toast } from '@/hooks/use-toast'
import { PanelFallback } from '@/components/ui/panel-fallback'
import { AdminPageHeader } from '@/components/admin/admin-page-header'
import { SettingsActions, SettingsBlock, SettingsRow, SettingsSection } from '@/components/settings/settings-section'
import { EMAIL_PURPOSES, emailDeliveryFromSettings, isRequiredEmail, type EmailDeliveryConfig, type EmailPurpose, type SMTPAccount } from '@/lib/email-delivery'
import { randomUUID } from '@/lib/random-uuid'

export default function AdminSystemEmail() {
  const { t, i18n } = useTranslation(['admin', 'common'])
  const [draft, setDraft] = useState<EmailDeliveryConfig>(() => emailDeliveryFromSettings({}))
  const [loading, setLoading] = useState(true)
  const [loadFailed, setLoadFailed] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [selectedAccount, setSelectedAccount] = useState('')
  const [previewPurpose, setPreviewPurpose] = useState<EmailPurpose | null>(null)

  async function load() {
    setLoading(true)
    setLoadFailed(false)
    try {
      const settings = await adminApi.settings()
      if (settings.email_delivery_invalid) throw new Error('invalid configuration')
      const config = emailDeliveryFromSettings(settings)
      setDraft(config)
      setSelectedAccount(config.accounts[0]?.id ?? '')
    } catch {
      setLoadFailed(true)
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => { void load() }, [])

  function updateAccount(id: string, patch: Partial<SMTPAccount>) {
    setError('')
    setDraft((current) => ({ ...current, accounts: current.accounts.map((account) => account.id === id ? { ...account, ...patch } : account) }))
  }

  function addAccount() {
    const id = randomUUID()
    const account: SMTPAccount = { id, name: '', host: '', port: '587', user: '', password: '', from: '', tls: false }
    setDraft((current) => ({
      accounts: [...current.accounts, account],
      rules: Object.fromEntries(EMAIL_PURPOSES.map((purpose) => [purpose, {
        ...current.rules[purpose], account_id: current.rules[purpose].account_id || id,
      }])) as EmailDeliveryConfig['rules'],
    }))
    setSelectedAccount(id)
    setError('')
  }

  function updateRule(purpose: EmailPurpose, patch: Partial<EmailDeliveryConfig['rules'][EmailPurpose]>) {
    setError('')
    setDraft((current) => ({ ...current, rules: { ...current.rules, [purpose]: { ...current.rules[purpose], ...patch, ...(isRequiredEmail(purpose) ? { enabled: true } : {}) } } }))
  }

  function removeAccount(id: string) {
    const index = draft.accounts.findIndex((a) => a.id === id)
    const accounts = draft.accounts.filter((a) => a.id !== id)
    setDraft((current) => ({ ...current, accounts: current.accounts.filter((a) => a.id !== id) }))
    setSelectedAccount(accounts[Math.min(index, accounts.length - 1)]?.id ?? '')
  }

  async function save() {
    if (saving) return
    const invalidAccount = draft.accounts.find((a) => !a.name.trim() || !a.host.trim() || !(/^\d+$/.test(a.port) && Number(a.port) >= 1 && Number(a.port) <= 65535) || !(a.from.trim() || a.user.trim()))
    if (!draft.accounts.length || invalidAccount ||
      EMAIL_PURPOSES.some((purpose) => !draft.accounts.some((a) => a.id === draft.rules[purpose].account_id))) {
      // Only one account is open at a time: jump to the one that needs fixing.
      if (invalidAccount) setSelectedAccount(invalidAccount.id)
      setError(t('admin:emailDelivery.invalid'))
      return
    }
    setSaving(true)
    setError('')
    try {
      const settings = await adminApi.updateSettings({ email_delivery: draft })
      setDraft(emailDeliveryFromSettings(settings))
      toast.success(t('admin:settings.saved'))
    } catch (err) {
      setError(err instanceof ApiError && ['invalid_input', 'invalid input'].includes(err.message) ? t('admin:emailDelivery.invalid') : t('admin:common.failed'))
    } finally {
      setSaving(false)
    }
  }

  return (
    <div>
      <AdminPageHeader title={t('admin:menu.emailService')} description={t('admin:emailDelivery.lead')} />
      {loading ? <PanelFallback /> : loadFailed ? (
        <SettingsBlock>
          <p role="alert" className="mb-4 text-sm text-[var(--color-danger)]">{t('admin:emailDelivery.loadFailed')}</p>
          <Button variant="secondary" onClick={() => void load()}>{t('common:actions.tryAgain')}</Button>
        </SettingsBlock>
      ) : (
        <div className="mt-6">
          <SettingsSection id="email-accounts-title" title={t('admin:emailDelivery.accounts')} description={t('admin:emailDelivery.accountsHint')}
            actions={<Button variant="secondary" size="sm" disabled={saving || draft.accounts.length >= 20} leadingIcon={<Plus size={14} aria-hidden />} onClick={addAccount}>{t('admin:emailDelivery.addAccount')}</Button>}>
            {draft.accounts.length === 0 ? (
              <p className="py-5 text-sm text-[var(--color-fg-muted)]">{t('admin:emailDelivery.empty')}</p>
            ) : (() => {
              const index = Math.max(0, draft.accounts.findIndex((a) => a.id === selectedAccount))
              const account = draft.accounts[index]
              const accountName = (a: SMTPAccount, i: number) => a.name.trim() || t('admin:emailDelivery.untitled', { number: i + 1 })
              const accountUsage = (a: SMTPAccount) => EMAIL_PURPOSES.filter((purpose) => draft.rules[purpose].account_id === a.id)
              const usedBy = accountUsage(account)
              return (
                <div data-email-account={account.id}>
                  {/* One account is edited at a time; the picker chooses which. */}
                  <SettingsBlock className="flex flex-col gap-2 pt-1 sm:flex-row sm:items-center sm:gap-4">
                    <label htmlFor="email-account-picker" className="shrink-0 text-sm font-medium sm:w-24">{t('admin:emailDelivery.editing')}</label>
                    <Select value={account.id} disabled={saving} onValueChange={(id) => { setSelectedAccount(id); setError('') }}>
                      <SelectTrigger id="email-account-picker" className="h-auto min-h-12 py-2 sm:max-w-md">
                        <SelectValue>
                          <span className="flex min-w-0 items-center gap-3">
                            <Mail size={16} aria-hidden className="shrink-0 text-[var(--color-fg-muted)]" />
                            <span className="flex min-w-0 flex-col text-left">
                              <span className="truncate text-sm font-medium text-[var(--color-fg)]">{accountName(account, index)}</span>
                              <span className="truncate text-xs text-[var(--color-fg-muted)]">{account.from || account.user || t('admin:emailDelivery.notConfigured')}</span>
                            </span>
                          </span>
                        </SelectValue>
                      </SelectTrigger>
                      <SelectContent className="w-[var(--radix-select-trigger-width)] max-w-[calc(100vw-2rem)]">
                        {draft.accounts.map((item, i) => {
                          const count = accountUsage(item).length
                          return (
                            <SelectItem key={item.id} value={item.id} className="py-2">
                              <span className="block font-medium">{accountName(item, i)}</span>
                              <span className="mt-0.5 block text-xs text-[var(--color-fg-muted)]">
                                {item.from || item.user || t('admin:emailDelivery.notConfigured')}
                                {' · '}
                                {count ? t('admin:emailDelivery.usedByCount', { count }) : t('admin:emailDelivery.unused')}
                              </span>
                            </SelectItem>
                          )
                        })}
                      </SelectContent>
                    </Select>
                    {draft.accounts.length > 1 ? (
                      <span className="text-xs tabular-nums text-[var(--color-fg-subtle)]">{index + 1} / {draft.accounts.length}</span>
                    ) : null}
                  </SettingsBlock>
                  <div id={`email-account-${account.id}`} className="mt-1 border-t border-[var(--color-border-subtle)] pt-2">
                    <SettingsBlock className="flex flex-col gap-5 pb-2">
                      <Field label={t('admin:emailDelivery.accountName')} htmlFor={`name-${account.id}`}>
                        <Input id={`name-${account.id}`} value={account.name} maxLength={100} disabled={saving} placeholder={t('admin:emailDelivery.namePlaceholder')} onChange={(e) => updateAccount(account.id, { name: e.target.value })} />
                      </Field>
                      <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
                        <Field label={t('admin:settings.fields.smtpHost')} htmlFor={`host-${account.id}`} className="sm:col-span-2">
                          <Input id={`host-${account.id}`} data-admin-tour="email-smtp-host" value={account.host} disabled={saving} placeholder="smtp.example.com" onChange={(e) => updateAccount(account.id, { host: e.target.value })} />
                        </Field>
                        <Field label={t('admin:settings.fields.smtpPort')} htmlFor={`port-${account.id}`} hint={t('admin:settings.fields.smtpPortHint')}>
                          <Input id={`port-${account.id}`} inputMode="numeric" value={account.port} disabled={saving} onChange={(e) => updateAccount(account.id, { port: e.target.value })} />
                        </Field>
                      </div>
                      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                        <Field label={t('admin:settings.fields.smtpUser')} htmlFor={`user-${account.id}`}>
                          <Input id={`user-${account.id}`} autoComplete="off" value={account.user} disabled={saving} onChange={(e) => updateAccount(account.id, { user: e.target.value })} />
                        </Field>
                        <Field label={t('admin:settings.fields.smtpPassword')} htmlFor={`password-${account.id}`} hint={t('admin:emailDelivery.passwordHint')}>
                          <Input id={`password-${account.id}`} type="password" autoComplete="new-password" value={account.password} disabled={saving} onFocus={(e) => e.target.select()} onChange={(e) => updateAccount(account.id, { password: e.target.value })} />
                        </Field>
                      </div>
                      <Field label={t('admin:settings.fields.smtpFrom')} htmlFor={`from-${account.id}`} hint={t('admin:settings.fields.smtpFromHint')}>
                        <Input id={`from-${account.id}`} value={account.from} disabled={saving} placeholder="Aivory <noreply@example.com>" onChange={(e) => updateAccount(account.id, { from: e.target.value })} />
                      </Field>
                    </SettingsBlock>
                    <SettingsRow label={t('admin:settings.fields.smtpTls')} description={t('admin:settings.fields.smtpTlsHint')} htmlFor={`tls-${account.id}`}>
                      <Switch id={`tls-${account.id}`} checked={account.tls} disabled={saving} onCheckedChange={(tls) => updateAccount(account.id, { tls })} />
                    </SettingsRow>
                    <div className="flex flex-col items-start gap-2 py-3 sm:flex-row sm:items-center sm:justify-between">
                      <p className="text-xs leading-5 text-[var(--color-fg-muted)]">
                        {usedBy.length ? t('admin:emailDelivery.usedBy', { types: usedBy.map((purpose) => t(`admin:emailDelivery.types.${purpose}.title`)).join(' · ') }) : t('admin:emailDelivery.unused')}
                        {usedBy.length ? <span className="block">{t('admin:emailDelivery.removeHint')}</span> : null}
                      </p>
                      <Button variant="ghost" size="sm" className="shrink-0 text-[var(--color-danger)]" disabled={saving || usedBy.length > 0} leadingIcon={<Trash2 size={14} aria-hidden />} onClick={() => removeAccount(account.id)}>
                        {t('admin:emailDelivery.deleteAccount')}
                      </Button>
                    </div>
                  </div>
                </div>
              )
            })()}
          </SettingsSection>

          <SettingsSection id="email-types-title" title={t('admin:emailDelivery.typesTitle')} description={t('admin:emailDelivery.typesHint')}>
            {EMAIL_PURPOSES.map((purpose) => {
              const required = isRequiredEmail(purpose)
              const rule = draft.rules[purpose]
              return (
                <div key={purpose} data-email-purpose={purpose} className="flex flex-col gap-4 border-b border-[var(--color-border-subtle)] py-5 last:border-b-0 lg:flex-row lg:items-start lg:gap-8">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-3">
                      <h3 className="text-sm font-medium">{t(`admin:emailDelivery.types.${purpose}.title`)}</h3>
                      {required ? <span className="inline-flex items-center gap-1 text-xs text-[var(--color-fg-muted)]"><LockKeyhole size={12} aria-hidden />{t('admin:emailDelivery.required')}</span> : null}
                    </div>
                    <p className="mt-1 max-w-xl text-xs leading-relaxed text-[var(--color-fg-muted)]">{t(`admin:emailDelivery.types.${purpose}.description`)}</p>
                    <Button variant="ghost" size="sm" className="-ml-2 mt-2" leadingIcon={<Eye size={14} aria-hidden />} onClick={() => setPreviewPurpose(purpose)}>{t('admin:emailDelivery.preview')}</Button>
                  </div>
                  <div className="flex w-full flex-col gap-3 lg:w-72 lg:shrink-0">
                    <Field label={t('admin:emailDelivery.sender')} htmlFor={`sender-${purpose}`}>
                      <Select value={rule.account_id || undefined} disabled={saving || !draft.accounts.length} onValueChange={(account_id) => updateRule(purpose, { account_id })}>
                        <SelectTrigger id={`sender-${purpose}`} className="min-w-0 [&>span:first-child]:min-w-0 [&>span:first-child]:truncate"><SelectValue placeholder={t('admin:emailDelivery.chooseAccount')} /></SelectTrigger>
                        <SelectContent className="w-[var(--radix-select-trigger-width)] max-w-[calc(100vw-2rem)]">{draft.accounts.map((account, index) => <SelectItem key={account.id} value={account.id} className="[overflow-wrap:anywhere]">{account.name || t('admin:emailDelivery.untitled', { number: index + 1 })}</SelectItem>)}</SelectContent>
                      </Select>
                    </Field>
                    {!required ? <div className="flex items-center justify-between gap-3"><label htmlFor={`enabled-${purpose}`} className="text-xs text-[var(--color-fg-muted)]">{t('admin:emailDelivery.sendEnabled')}</label><Switch id={`enabled-${purpose}`} checked={rule.enabled} disabled={saving} onCheckedChange={(enabled) => updateRule(purpose, { enabled })} /></div> : null}
                  </div>
                </div>
              )
            })}
          </SettingsSection>
          {error ? <p role="alert" className="mt-5 text-sm text-[var(--color-danger)]">{error}</p> : null}
          <SettingsActions><Button loading={saving} onClick={() => void save()}>{t('common:actions.save')}</Button></SettingsActions>
        </div>
      )}
      <EmailPreview purpose={previewPurpose} locale={i18n.resolvedLanguage ?? i18n.language} onClose={() => setPreviewPurpose(null)} />
    </div>
  )
}

function EmailPreview({ purpose, locale, onClose }: { purpose: EmailPurpose | null; locale: string; onClose: () => void }) {
  const { t } = useTranslation('admin')
  const [preview, setPreview] = useState<{ subject: string; html: string } | null>(null)
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    let active = true
    setPreview(null)
    setFailed(false)
    if (purpose) void adminApi.emailPreview(purpose, locale).then((value) => { if (active) setPreview(value) }).catch(() => { if (active) setFailed(true) })
    return () => { active = false }
  }, [purpose, locale])
  return (
    <Dialog open={purpose !== null} onOpenChange={(open) => { if (!open) onClose() }}>
      <DialogContent size="lg" mobileFullscreen>
        <DialogHeader><DialogTitle>{purpose ? t(`emailDelivery.types.${purpose}.title`) : t('emailDelivery.preview')}</DialogTitle><DialogDescription>{t('emailDelivery.previewHint')}</DialogDescription></DialogHeader>
        {failed ? <p role="alert" className="text-sm text-[var(--color-danger)]">{t('emailDelivery.previewFailed')}</p> : preview ? <>
          <p className="text-sm font-medium">{preview.subject}</p>
          <iframe title={t('emailDelivery.preview')} sandbox="" srcDoc={preview.html} className="h-[min(65dvh,680px)] w-full rounded-lg border border-[var(--color-border)] bg-white" />
        </> : <PanelFallback />}
      </DialogContent>
    </Dialog>
  )
}
