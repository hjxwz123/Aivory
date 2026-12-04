const CHAT_SHELL_PREFIXES = ['/chat', '/projects', '/files', '/skills', '/kb', '/ppt', '/subscription'] as const

/** Routes rendered inside ChatLayout and therefore needing its sidebar caches/realtime stream. */
export function isChatShellPath(pathname: string): boolean {
  if (pathname === '/' || pathname === '/private-chat') return true
  return CHAT_SHELL_PREFIXES.some((prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`))
}

/** Work mode: the local agent on desktop, device sessions on the web. */
export function isWorkPath(pathname: string): boolean {
  return pathname === '/work' || pathname.startsWith('/work/')
}
