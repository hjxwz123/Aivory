type WorkSidebarItem<T> =
  | { kind: 'session'; session: T }
  | { kind: 'folder'; folder: string; sessions: T[] }

/** Place each folder at its most recent session and list unfiled sessions individually. */
export function workSidebarItems<T>(sessions: readonly T[], folderOf: (session: T) => string): WorkSidebarItem<T>[] {
  const items: WorkSidebarItem<T>[] = []
  const folders = new Map<string, T[]>()
  for (const session of sessions) {
    const folder = folderOf(session)
    if (!folder) {
      items.push({ kind: 'session', session })
      continue
    }
    const rows = folders.get(folder)
    if (rows) {
      rows.push(session)
    } else {
      const group = [session]
      folders.set(folder, group)
      items.push({ kind: 'folder', folder, sessions: group })
    }
  }
  return items
}
