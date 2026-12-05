import { useEffect, useId, useState, type FormEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { ExternalLink } from '@/components/icons'
import { Button } from '@/components/ui/button'
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { toast } from '@/hooks/use-toast'
import { marketSettings, MODELSCOPE_TOKEN_URL, setMarketToken, type MarketTokenState } from '@/lib/work-market'

/** The optional ModelScope token catalog requests carry, kept on this computer only. */
export function WorkMarketTokenDialog({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation('work')
  const [state, setState] = useState<MarketTokenState | null>(null)
  const [token, setToken] = useState('')
  const [busy, setBusy] = useState(false)
  const inputId = useId()

  useEffect(() => {
    let live = true
    marketSettings().then((value) => { if (live) setState(value.token) }, () => { if (live) setState('none') })
    return () => { live = false }
  }, [])

  const save = async (value: string) => {
    setBusy(true)
    try {
      setState((await setMarketToken(value)).token)
      setToken('')
      toast.success(t(value ? 'library.tokenSavedToast' : 'library.tokenClearedToast'))
    } catch {
      toast.error(t('library.failed'))
    } finally { setBusy(false) }
  }
  const submit = (event: FormEvent) => {
    event.preventDefault()
    if (token.trim() && !busy) void save(token.trim())
  }

  return (
    <Dialog open onOpenChange={(open) => { if (!open && !busy) onClose() }}>
      <DialogContent size="sm" closeDisabled={busy}>
        <DialogHeader>
          <DialogTitle>{t('library.token')}</DialogTitle>
          <DialogDescription>{t('library.tokenBody')}</DialogDescription>
        </DialogHeader>
        <DialogBody>
          <form onSubmit={submit} className="space-y-2" data-work-market-token>
            <div className="flex items-baseline justify-between gap-3">
              <label htmlFor={inputId} className="text-[13px] font-medium">{t('library.tokenLabel')}</label>
              {state && <span className="text-xs text-[var(--color-fg-muted)]">{t(`library.tokenState.${state}`)}</span>}
            </div>
            <div className="flex items-center gap-1.5">
              <Input id={inputId} type="password" autoComplete="off" spellCheck={false} value={token} disabled={busy}
                placeholder={t('library.tokenPlaceholder')} onChange={(event) => setToken(event.target.value)}
                wrapperClassName="min-w-0 flex-1" className="text-[13px]" />
              <Button type="submit" size="sm" variant="secondary" disabled={busy || !token.trim()}>{t('mcp.save')}</Button>
            </div>
            <a href={MODELSCOPE_TOKEN_URL} target="_blank" rel="noreferrer"
              className="inline-flex items-center gap-1 rounded-sm text-xs text-[var(--color-fg-muted)] hover:text-[var(--color-fg)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)]">
              {t('library.tokenGet')}<ExternalLink size={11} aria-hidden />
            </a>
          </form>
        </DialogBody>
        <DialogFooter>
          {state === 'saved' && <Button variant="ghost" className="mr-auto" disabled={busy} onClick={() => void save('')}>{t('mcp.clear')}</Button>}
          <Button variant="secondary" disabled={busy} onClick={onClose}>{t('library.close')}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
