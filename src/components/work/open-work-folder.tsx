import { useEffect, useRef } from 'react'
import { useTranslation } from 'react-i18next'
import { useNavigate } from 'react-router-dom'
import { workErrorMessage } from '@/components/work/work-errors'
import { toast } from '@/hooks/use-toast'
import { useAuth } from '@/store/auth'
import { useWorkspaces } from '@/store/workspaces'

export function OpenWorkFolder({ local = false }: { local?: boolean }) {
  const authenticated = useAuth((state) => state.status === 'authenticated')
  const navigate = useNavigate()
  const { t } = useTranslation('work')
  const ui = useRef({ navigate, t })
  useEffect(() => { ui.current = { navigate, t } }, [navigate, t])

  useEffect(() => {
    const desktop = window.aivoryDesktop
    if (!(local || authenticated) || !desktop?.takeWorkFolder || !desktop.onWorkFolderOpened) return
    const takeFolder = desktop.takeWorkFolder
    let active = true
    let opening = Promise.resolve()
    const open = () => {
      opening = opening.then(async () => {
        if (!active) return
        const cwd = await takeFolder()
        if (!cwd || !active) return
        if (!local && !useWorkspaces.getState().loaded) await useWorkspaces.getState().load()
        if (!active) return
        const scope = useWorkspaces.getState()
        if (scope.lockedWorkspaceId) {
          toast.error(ui.current.t('errors.unavailable'))
          return
        }
        // Work tasks run in the personal space. Let the normal workspace
        // switch finish its navigation before opening the new task.
        if (scope.activeId) await scope.switchTo(null)
        if (!active || useWorkspaces.getState().activeId) return
        const { useWork } = await import('@/store/work')
        await useWork.getState().loadWorkspaces()
        const current = useWorkspaces.getState()
        if (active && !current.activeId && !current.lockedWorkspaceId) ui.current.navigate('/work', { state: { cwd } })
      }).catch((error) => { if (active) toast.error(workErrorMessage(ui.current.t, error)) })
    }
    const unsubscribe = desktop.onWorkFolderOpened(open)
    open()
    return () => { active = false; unsubscribe() }
  }, [authenticated, local])

  return null
}
