type WorkSidebarItem<T> =
  | { kind: 'session'; session: T }
  | { kind: 'folder'; folder: string; sessions: T[] }

/** List folders first, followed by standalone sessions in their original order. */
export function workSidebarItems<T>(sessions: readonly T[], folderOf: (session: T) => string): WorkSidebarItem<T>[] {
  const standalone: WorkSidebarItem<T>[] = []
  const folders = new Map<string, T[]>()
  for (const session of sessions) {
    const folder = folderOf(session)
    if (!folder) {
      standalone.push({ kind: 'session', session })
      continue
    }
    const rows = folders.get(folder)
    if (rows) {
      rows.push(session)
    } else {
      folders.set(folder, [session])
    }
  }
  return [
    ...Array.from(folders, ([folder, sessions]): WorkSidebarItem<T> => ({ kind: 'folder', folder, sessions })),
    ...standalone,
  ]
}
