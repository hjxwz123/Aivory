import { useCallback, useEffect, useState } from 'react'
import { agentCall, subscribeAgent, type WorkMcpView, type WorkSkillEntry, type WorkSkillView } from '@/lib/desktop-agent'

export interface WorkLibrary {
  skills: WorkSkillView | null
  skillsFailed: boolean
  connectors: WorkMcpView | null
  connectorsFailed: boolean
  reloadSkills: () => Promise<void>
  reloadConnectors: () => Promise<void>
  setInstalledSkills: (installed: WorkSkillEntry[]) => void
  setConnectors: (view: WorkMcpView) => void
}

/**
 * What is installed on this computer for work mode: skills (with the folder
 * and package skills Pi finds) and the servers in mcp.json. Re-read when the
 * agent reports a change and when the window regains focus. Nothing is
 * asked of the agent while `enabled` is false (outside the personal space).
 */
export function useWorkLibrary(enabled: boolean): WorkLibrary {
  const [skills, setSkills] = useState<WorkSkillView | null>(null)
  const [skillsFailed, setSkillsFailed] = useState(false)
  const [connectors, setConnectorsView] = useState<WorkMcpView | null>(null)
  const [connectorsFailed, setConnectorsFailed] = useState(false)

  const reloadSkills = useCallback(async () => {
    try {
      setSkills(await agentCall<WorkSkillView>('skills.list'))
      setSkillsFailed(false)
    } catch { setSkillsFailed(true) }
  }, [])
  const reloadConnectors = useCallback(async () => {
    try {
      setConnectorsView(await agentCall<WorkMcpView>('mcp.list'))
      setConnectorsFailed(false)
    } catch { setConnectorsFailed(true) }
  }, [])

  useEffect(() => {
    if (!enabled) return
    const refresh = () => { void reloadSkills(); void reloadConnectors() }
    const unsubscribe = subscribeAgent((event) => {
      if (event.event === 'packages.changed' || (event.event === 'resources.changed' && event.data.skills)) void reloadSkills()
      if (event.event === 'resources.changed' && event.data.mcp) void reloadConnectors()
    })
    refresh()
    window.addEventListener('focus', refresh)
    return () => { unsubscribe(); window.removeEventListener('focus', refresh) }
  }, [enabled, reloadSkills, reloadConnectors])

  const setInstalledSkills = useCallback((installed: WorkSkillEntry[]) => {
    setSkills((current) => ({ installed, external: current?.external ?? [] }))
    setSkillsFailed(false)
  }, [])
  const setConnectors = useCallback((view: WorkMcpView) => {
    setConnectorsView(view)
    setConnectorsFailed(false)
  }, [])

  return { skills, skillsFailed, connectors, connectorsFailed, reloadSkills, reloadConnectors, setInstalledSkills, setConnectors }
}
