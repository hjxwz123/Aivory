import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from '@/hooks/use-toast'
import { agentCall, subscribeAgent, type WorkLoginMethod, type WorkLoginView } from '@/lib/desktop-agent'
import { useWork } from '@/store/work'
import { workErrorMessage } from './work-errors'

export function useProviderLogin(open: boolean) {
  const { t } = useTranslation('work')
  const [view, setView] = useState<WorkLoginView | null>(null)
  const [busy, setBusy] = useState(false)
  const active = view?.status === 'running' || view?.status === 'waiting'

  useEffect(() => subscribeAgent(({ event, data }) => {
    if (event === 'host.exit') setView(null)
    if (event !== 'auth.update') return
    setView(data)
    if (data.status === 'done') {
      const store = useWork.getState()
      void Promise.all([store.loadProviders(), store.loadModels()]).catch((error) => toast.error(workErrorMessage(t, error)))
    }
  }), [t])

  useEffect(() => {
    if (!open) return
    let live = true
    void agentCall<WorkLoginView | null>('providers.loginActive').then((result) => {
      if (live && result) setView((previous) => {
        if (!previous) return result
        if (previous.id === result.id || previous.status === 'running' || previous.status === 'waiting') return previous
        return result
      })
    }).catch((error) => { if (live) toast.error(workErrorMessage(t, error)) })
    return () => { live = false }
  }, [open, t])

  const start = async (providerId: string, method: WorkLoginMethod) => {
    setBusy(true)
    try {
      const next = await agentCall<WorkLoginView>('providers.login', { providerId, method })
      setView((previous) => previous?.id === next.id ? previous : next)
    } catch (error) {
      toast.error(workErrorMessage(t, error))
    } finally { setBusy(false) }
  }

  const logout = async (providerId: string) => {
    setBusy(true)
    try {
      await agentCall('providers.logout', { providerId })
      const store = useWork.getState()
      await Promise.all([store.loadProviders(), store.loadModels()])
      setView((previous) => previous?.providerId === providerId ? null : previous)
    } catch (error) {
      toast.error(workErrorMessage(t, error))
    } finally { setBusy(false) }
  }

  return { view, busy, active, start, logout }
}
