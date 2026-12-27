import { lazy, Suspense } from 'react'
import { useSearchParams } from 'react-router-dom'
import { CallLogModeSwitch, type CallLogMode } from '@/components/admin/call-log-mode'
import { PanelFallback } from '@/components/ui/panel-fallback'

const AdminUsage = lazy(() => import('./AdminUsage'))
const AdminWorkUsage = lazy(() => import('./AdminWorkUsage'))

/** Admin → Audit & logs → Call logs keeps chat and Work calls apart; `?mode=work` opens Work. */
function useCallLogMode(): [CallLogMode, (mode: CallLogMode) => void] {
  const [params, setParams] = useSearchParams()
  const mode: CallLogMode = params.get('mode') === 'work' ? 'work' : 'chat'
  const setMode = (next: CallLogMode) => {
    setParams((current) => {
      const updated = new URLSearchParams(current)
      if (next === 'work') updated.set('mode', 'work')
      else updated.delete('mode')
      return updated
    }, { replace: true })
  }
  return [mode, setMode]
}

/** Admin → Audit & logs → Call logs: chat calls by default, Work calls with `?mode=work`. */
export default function AdminCallLogs() {
  const [mode, setMode] = useCallLogMode()
  const modeSwitch = <CallLogModeSwitch mode={mode} onChange={setMode} />
  return (
    <Suspense fallback={<PanelFallback />}>
      {mode === 'work' ? <AdminWorkUsage modeSwitch={modeSwitch} /> : <AdminUsage modeSwitch={modeSwitch} />}
    </Suspense>
  )
}
