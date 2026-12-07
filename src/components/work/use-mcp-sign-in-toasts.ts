import { useEffect, useRef } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from '@/hooks/use-toast'
import { subscribeAgent, type WorkMcpView } from '@/lib/desktop-agent'

/**
 * How connector sign-ins ended, as toasts: they finish in the browser, often
 * minutes later and from either tab of the page. The list is re-read after each.
 */
export function useMcpSignInToasts(view: WorkMcpView | null, onReload: () => void) {
  const { t } = useTranslation('work')
  const latest = useRef({ view, onReload })
  latest.current = { view, onReload }
  useEffect(() => subscribeAgent((message) => {
    if (message.event !== 'mcp.signIn') return
    const { name, status, message: detail } = message.data
    const server = latest.current.view?.local.find((item) => item.name === name)
    const title = server?.catalog?.title ?? name
    if (status === 'signed-in') toast.success(t('mcp.signedInToast', { name: title }))
    else if (status === 'timeout') toast.error(t('mcp.signInTimeout'))
    else if (status === 'failed') toast.error(detail ? `${t('mcp.signInFailed')}: ${detail}` : t('mcp.signInFailed'))
    latest.current.onReload()
  }), [t])
}
