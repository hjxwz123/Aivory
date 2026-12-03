export interface GitPatchLine {
  kind: 'add' | 'remove' | 'context' | 'meta'
  text: string
  oldLine: number | null
  newLine: number | null
}

export interface GitPreviewLine extends Omit<GitPatchLine, 'kind'> {
  kind: 'add' | 'remove' | 'context' | 'hunk'
  change: number | null
  noNewline?: boolean
}

export interface GitPatchNotice {
  kind: 'mode' | 'rename' | 'copy' | 'added' | 'deleted'
  from: string
  to: string
}

// Each hunk gives a starting line and length on both sides. An omitted length is one.
const HUNK_HEADER = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@[ \t]?(.*)\r?$/
const FILE_METADATA = /^(old mode|new mode|new file mode|deleted file mode|rename from|rename to|copy from|copy to) (.*)$/

type PatchRow = GitPatchLine | (GitPatchLine & { kind: 'meta'; heading: string })

function* readPatch(patch: string): Generator<PatchRow> {
  const rows = patch.split('\n')
  if (rows.at(-1) === '') rows.pop()

  let oldLine = 0
  let newLine = 0
  let oldRemaining = 0
  let newRemaining = 0
  for (const text of rows) {
    const header = HUNK_HEADER.exec(text)
    if (header) {
      const [, oldStart, oldLength, newStart, newLength, heading] = header
      oldLine = Number(oldStart)
      newLine = Number(newStart)
      oldRemaining = Number(oldLength ?? 1)
      newRemaining = Number(newLength ?? 1)
      yield { kind: 'meta', text, oldLine, newLine, heading }
      continue
    }
    if (text[0] === ' ' && oldRemaining > 0 && newRemaining > 0) {
      oldRemaining--
      newRemaining--
      yield { kind: 'context', text, oldLine: oldLine++, newLine: newLine++ }
    } else if (text[0] === '-' && oldRemaining > 0) {
      oldRemaining--
      yield { kind: 'remove', text, oldLine: oldLine++, newLine: null }
    } else if (text[0] === '+' && newRemaining > 0) {
      newRemaining--
      yield { kind: 'add', text, oldLine: null, newLine: newLine++ }
    } else {
      if (text.startsWith('diff --git ')) {
        oldRemaining = 0
        newRemaining = 0
      }
      yield { kind: 'meta', text, oldLine: null, newLine: null }
    }
  }
}

export function parseGitPatch(patch: string): GitPatchLine[] {
  return Array.from(readPatch(patch), (row) =>
    'heading' in row ? { kind: 'meta', text: row.text, oldLine: null, newLine: null } : row,
  )
}

export function previewGitPatch(patch: string): { lines: GitPreviewLine[]; changes: number[]; notices: GitPatchNotice[] } {
  const lines: GitPreviewLine[] = []
  const changes: number[] = []
  const notices: GitPatchNotice[] = []
  let change: number | null = null
  let previousMetadata: Partial<Record<'mode' | 'rename' | 'copy', string>> = {}
  for (const row of readPatch(patch)) {
    if ('heading' in row) {
      change = null
      lines.push({ kind: 'hunk', text: row.heading, oldLine: row.oldLine, newLine: row.newLine, change })
      continue
    }
    if (row.kind !== 'meta') {
      if (row.kind === 'context') {
        change = null
      } else if (change === null) {
        change = changes.length
        changes.push(lines.length)
      }
      lines.push({ ...row, kind: row.kind, change })
      continue
    }
    if (row.text.startsWith('diff --git ')) {
      change = null
      previousMetadata = {}
      continue
    }
    if (row.text === '\\ No newline at end of file') {
      const previous = lines.at(-1)
      if (previous && previous.kind !== 'hunk') previous.noNewline = true
      continue
    }
    const metadata = FILE_METADATA.exec(row.text)
    if (!metadata) continue
    const [, field, value] = metadata
    switch (field) {
      case 'old mode':
        previousMetadata.mode = value
        break
      case 'rename from':
        previousMetadata.rename = value
        break
      case 'copy from':
        previousMetadata.copy = value
        break
      case 'new mode':
        notices.push({ kind: 'mode', from: previousMetadata.mode ?? '', to: value })
        break
      case 'rename to':
        notices.push({ kind: 'rename', from: previousMetadata.rename ?? '', to: value })
        break
      case 'copy to':
        notices.push({ kind: 'copy', from: previousMetadata.copy ?? '', to: value })
        break
      case 'new file mode':
        notices.push({ kind: 'added', from: '', to: value })
        break
      case 'deleted file mode':
        notices.push({ kind: 'deleted', from: value, to: '' })
        break
    }
  }
  return {
    lines,
    changes,
    notices: changes.length ? notices.filter(({ kind }) => kind !== 'added' && kind !== 'deleted') : notices,
  }
}
