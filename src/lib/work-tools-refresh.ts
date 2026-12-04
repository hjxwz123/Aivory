/**
 * Desktop work mode reads the same connectors, personal MCP services and
 * skills as chat. After one of them changes, re-sync the catalog the agent
 * sees. Does nothing on the web or before work mode has been opened.
 */
export function refreshWorkTools(): void {
  if (!__AIVORY_DESKTOP_AGENT__) return
  void import('@/lib/work-tools').then((tools) => tools.syncWorkTools()).catch(() => {})
}

/** Library links that open the editor for a new personal item. */
export const ADD_PERSONAL_MCP_PATH = '/skills?create=mcp'
export const ADD_PERSONAL_SKILL_PATH = '/skills?create=skill'
