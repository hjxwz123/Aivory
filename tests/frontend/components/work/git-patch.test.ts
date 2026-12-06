import { describe, expect, it } from 'vitest'
import { parseGitPatch, previewGitPatch } from '@/components/work/workspace/git-patch'

describe('workspace unified patches', () => {
  it('retains line numbers, groups neighboring changes and keeps header-like content', () => {
    const patch = ['diff --git a/a b/a', '--- a/a', '+++ b/a', '@@ -5,3 +7,3 @@ fn', ' context', '---source', '+++source', ' last',
      '@@ -22 +24 @@', '-old', '+new', '\\ No newline at end of file', ''].join('\n')
    const { lines, changes } = previewGitPatch(patch)
    expect(changes).toEqual([2, 6])
    expect(lines[2]).toMatchObject({ text: '---source', kind: 'remove', oldLine: 6, newLine: null, change: 0 })
    expect(lines[3]).toMatchObject({ text: '+++source', kind: 'add', oldLine: null, newLine: 8, change: 0 })
    expect(lines.at(-1)).toMatchObject({ noNewline: true, newLine: 24, change: 1 })
  })

  it('resets file metadata and shows renames and permission changes without text differences', () => {
    const patch = ['diff --git a/old b/new', 'rename from old', 'rename to new', 'old mode 100644', 'new mode 100755'].join('\n')
    expect(parseGitPatch(patch).every(({ kind }) => kind === 'meta')).toBe(true)
    expect(previewGitPatch(patch).notices).toEqual([
      { kind: 'rename', from: 'old', to: 'new' }, { kind: 'mode', from: '100644', to: '100755' },
    ])
  })
})

it('uses the hunk ranges to distinguish empty-side changes from file headers', () => {
  const patch = [
    '--- /dev/null', '+++ b/new', '@@ -0,0 +1 @@', '+++source',
    '--- a/old', '+++ /dev/null', '@@ -1 +0,0 @@', '---source',
  ].join('\n')
  expect(parseGitPatch(patch).map(({ kind }) => kind)).toEqual([
    'meta', 'meta', 'meta', 'add', 'meta', 'meta', 'meta', 'remove',
  ])
  expect(previewGitPatch(patch).changes).toEqual([1, 3])
})
