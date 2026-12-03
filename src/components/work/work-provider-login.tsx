import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Button } from '@/components/ui/button'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Input } from '@/components/ui/input'
import { toast } from '@/hooks/use-toast'
import { agentCall, type WorkLoginView } from '@/lib/desktop-agent'
import { workErrorMessage } from './work-errors'

let opened: { id: string; url: string } | undefined

function openAuthorization(url: string) {
  try {
    if (['https:', 'http:'].includes(new URL(url).protocol)) window.open(url, '_blank', 'noopener,noreferrer')
  } catch { /* Ignore invalid provider URLs. */ }
}

export function WorkProviderLogin({ view, providerName }: { view: WorkLoginView; providerName: string }) {
  const { t } = useTranslation('work')
  const [busy, setBusy] = useState(false)
  const authorization = view.authorization
  const authUrl = authorization?.type === 'auth_url' ? authorization.url : undefined
  const { id } = view

  useEffect(() => {
    if (!authUrl || (opened?.id === id && opened.url === authUrl)) return
    opened = { id, url: authUrl }
    openAuthorization(authUrl)
  }, [id, authUrl])

  const act = async (method: 'providers.loginRespond' | 'providers.loginCancel', value?: string) => {
    setBusy(true)
    try {
      const reply = await agentCall<{ ok: boolean }>(method, { id, value })
      if (!reply.ok) toast.error(t('auth.promptExpired'))
    } catch (error) {
      toast.error(workErrorMessage(t, error))
    } finally { setBusy(false) }
  }
  const copy = async (code: string) => {
    try {
      await navigator.clipboard.writeText(code)
      toast.success(t('auth.copied'))
    } catch { toast.error(t('auth.copyFailed')) }
  }

  const active = view.status === 'running' || view.status === 'waiting'
  return (
    <section className="mb-5 flex flex-col gap-2 text-sm" aria-label={t('auth.title')}>
      <div className="flex flex-wrap items-center gap-2">
        <strong className="min-w-0 flex-1 break-words font-medium">{providerName}</strong>
        <p role={view.status === 'error' ? 'alert' : 'status'} className={view.status === 'error' ? 'text-xs text-[var(--color-danger)]' : 'text-xs text-[var(--color-fg-muted)]'}>{t(`auth.status.${view.status}`)}</p>
        {active && <Button size="xs" variant="ghost" disabled={busy} onClick={() => void act('providers.loginCancel')}>{t('settings.cancel')}</Button>}
      </div>
      {authorization?.type === 'auth_url' && <>
        {authorization.instructions && <p className="text-xs">{authorization.instructions}</p>}
        <Button size="xs" variant="secondary" className="self-start" onClick={() => openAuthorization(authorization.url)}>{t('auth.openBrowser')}</Button>
      </>}
      {authorization?.type === 'device_code' && (
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs">{t('auth.deviceCode')}</span>
          <code className="rounded bg-[var(--color-bg-muted)] px-2 py-1">{authorization.userCode}</code>
          <Button size="xs" variant="secondary" onClick={() => void copy(authorization.userCode)}>{t('auth.copy')}</Button>
          <Button size="xs" variant="secondary" onClick={() => openAuthorization(authorization.verificationUri)}>{t('auth.openBrowser')}</Button>
        </div>
      )}
      {(view.event?.type === 'info' || view.event?.type === 'progress') && <p className="text-xs text-[var(--color-fg-muted)]">{view.event.message}</p>}
      {view.prompt && <LoginPrompt key={JSON.stringify(view.prompt)} prompt={view.prompt} busy={busy} submit={(value) => void act('providers.loginRespond', value)} />}
    </section>
  )
}

function LoginPrompt({ prompt, busy, submit }: { prompt: NonNullable<WorkLoginView['prompt']>; busy: boolean; submit: (value: string) => void }) {
  const { t } = useTranslation('work')
  const [value, setValue] = useState('')
  return (
    <form className="flex flex-col gap-2" onSubmit={(event) => {
      event.preventDefault()
      if (!value.trim() || busy) return
      submit(value)
    }}>
      <label className="flex flex-col gap-1 text-xs">
        {prompt.message}
        {prompt.type === 'select' ? (
          <Select value={value} onValueChange={setValue}>
            <SelectTrigger aria-label={prompt.message}><SelectValue placeholder={t('auth.choose')} /></SelectTrigger>
            <SelectContent>
              {prompt.options.map((option) => <SelectItem key={option.id} value={option.id} title={option.description}>{option.label}</SelectItem>)}
            </SelectContent>
          </Select>
        ) : <Input type={prompt.type === 'secret' ? 'password' : 'text'} autoComplete="off" value={value}
          maxLength={8192} placeholder={prompt.placeholder} onChange={(event) => setValue(event.target.value)} />}
      </label>
      <Button type="submit" size="xs" className="self-start" disabled={busy || !value.trim()}>{t('auth.continue')}</Button>
    </form>
  )
}
