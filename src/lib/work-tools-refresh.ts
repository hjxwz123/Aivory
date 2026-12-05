/**
 * Refresh the desktop work-mode import catalog after an account resource
 * changes. Installed copies are stored separately on the desktop.
 */
export function refreshWorkTools(): void {
  if (!__AIVORY_DESKTOP_AGENT__) return
  void import('@/lib/work-tools').then((tools) => tools.syncWorkTools()).catch(() => {})
}

/** Library links that open the editor for a new personal item. */
export const ADD_PERSONAL_MCP_PATH = '/skills?create=mcp'
