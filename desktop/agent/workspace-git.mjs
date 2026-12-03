// Git review for a work-mode session's workspace: status, diffs, stage /
// unstage, commit, branches and history. Modeled on pi-webapp's Git panel.
//
// Every Git call runs without a shell, with prompts, optional locks, external
// diff/textconv drivers and fsmonitor hooks disabled, and with paths taken
// relative to the session folder. Writes carry the `version` the renderer last
// saw and are refused when the repository changed in between.

import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { lstat, realpath } from 'node:fs/promises'
import path from 'node:path'

const MAX_FILES = 1000
const MAX_PATCH_BYTES = 512 * 1024
const MAX_PATCH_LINES = 10_000
const HASH = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/
const LOG_FORMAT = '%H%x00%P%x00%an%x00%aI%x00%s'
const DIFF_OPTIONS = ['--no-ext-diff', '--no-textconv', '--no-renames', '--no-color', '--relative']

export class GitError extends Error {
  constructor(code, message, status = 400) {
    super(message)
    this.code = code
    this.status = status
  }
}

/** Runs git with a clean environment. `write` lengthens the timeout and classifies failures. */
export function git(cwd, args, { limit = 2 * 1024 * 1024, write = false, input, env = process.env } = {}) {
  const clean = Object.fromEntries(Object.entries(env).filter(([key]) => !key.startsWith('GIT_')))
  return new Promise((resolve, reject) => {
    let inputError
    const child = execFile('git', ['--no-pager', '--literal-pathspecs', '-c', 'core.fsmonitor=false', ...args], {
      cwd,
      env: { ...clean, LC_ALL: 'C', GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0', GIT_NO_REPLACE_OBJECTS: '1' },
      encoding: 'utf8', timeout: write ? 30_000 : 10_000, maxBuffer: limit, windowsHide: true,
    }, (error, stdout, stderr) => {
      if (!error) {
        // A successful exit does not prove a commit message reached Git in full.
        if (inputError) return reject(new GitError(write ? 'outcome_unknown' : 'git_failed', 'Git input was not delivered', 503))
        return resolve(stdout)
      }
      const text = String(stderr ?? '')
      if (write) {
        const code = error.killed || error.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER' ? 'outcome_unknown'
          : /index\.lock|cannot lock ref|could not lock/i.test(text) ? 'index_locked'
            : /already exists/i.test(text) ? 'branch_exists'
              : /already checked out|used by worktree/i.test(text) ? 'branch_in_use'
                : /would be overwritten|local changes/i.test(text) ? 'dirty_worktree'
                  : /identity unknown|unable to auto-detect email|empty ident/i.test(text) ? 'identity_missing' : 'git_failed'
        return reject(new GitError(code, text.trim().split('\n').slice(-3).join('\n') || 'Git operation failed', code === 'outcome_unknown' ? 503 : 409))
      }
      if (error.code === 'ENOENT') return reject(new GitError('git_unavailable', 'Git is not installed', 503))
      if (error.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') return reject(new GitError('too_large', 'Git output is too large', 413))
      if (/not a git repository/.test(text)) return reject(new GitError('not_repository', 'Not a Git repository', 404))
      reject(new GitError('git_failed', error.killed ? 'Git timed out' : 'Git could not read the repository', 503))
    })
    // Git can refuse before reading stdin: note stream errors, keep Git's real exit status.
    child.stdin?.on('error', (error) => { inputError = error })
    if (input !== undefined) child.stdin?.end(input)
  })
}

/** The repository containing `cwd`, with the session folder's path inside it. */
export async function gitRepository(cwd, env) {
  const canonical = await realpath(cwd)
  let root
  try {
    root = (await git(canonical, ['rev-parse', '--show-toplevel'], { env })).replace(/\n$/, '')
  } catch (error) {
    if (error.code === 'not_repository') return { kind: 'not-repository' }
    if (error.code === 'git_unavailable') return { kind: 'unavailable' }
    throw error
  }
  const prefix = path.relative(root, canonical).split(path.sep).join('/')
  if (prefix === '..' || prefix.startsWith('../') || path.isAbsolute(prefix)) throw new GitError('outside', 'The repository is outside the workspace', 403)
  return { kind: 'repository', cwd: canonical, root, scope: prefix ? `${prefix}/` : '' }
}

export function validateGitPath(file) {
  if (typeof file !== 'string' || !file || file.length > 4096 || file.includes('\0') || file.includes('\\') || path.isAbsolute(file)
    || path.win32.isAbsolute(file) || file.split('/').some((part) => !part || part === '.' || part === '..')) {
    throw new GitError('invalid_path', 'Invalid workspace path', 403)
  }
}

const scoped = (scope, file) => (file.startsWith(scope) ? file.slice(scope.length) || undefined : undefined)

export async function gitStatus(cwd, env) {
  const repository = await gitRepository(cwd, env)
  if (repository.kind !== 'repository') return repository
  const { root, scope } = repository
  const output = await git(repository.cwd, ['status', '--porcelain=v2', '--branch', '-z', '--untracked-files=all', '--', '.'], { env })
  const status = { kind: 'repository', root, scope, branch: null, head: null, upstream: null, ahead: null, behind: null, entries: [], truncated: false }
  const records = output.split('\0')
  for (let index = 0; index < records.length; index++) {
    const record = records[index]
    if (record.startsWith('# branch.oid ')) { const value = record.slice(13); status.head = value === '(initial)' ? null : value; continue }
    if (record.startsWith('# branch.head ')) { const value = record.slice(14); status.branch = value === '(detached)' ? null : value; continue }
    if (record.startsWith('# branch.upstream ')) { status.upstream = record.slice(18); continue }
    if (record.startsWith('# branch.ab ')) {
      const match = record.match(/\+(\d+) -(\d+)/)
      if (match) { status.ahead = Number(match[1]); status.behind = Number(match[2]) }
      continue
    }
    const type = record[0]
    if (!['1', '2', 'u', '?'].includes(type ?? '')) continue
    // Split only the fixed metadata fields: spaces and newlines in names are literal with -z.
    const fields = type === '?' ? 1 : type === '1' ? 8 : type === '2' ? 9 : 10
    let start = 0
    for (let part = 0; part < fields; part++) start = record.indexOf(' ', start) + 1
    const file = scoped(scope, record.slice(start))
    const original = type === '2' ? records[++index] : undefined
    if (!file) continue
    if (status.entries.length === MAX_FILES) { status.truncated = true; continue }
    const meta = record.slice(0, start).split(' ')
    const change = {
      path: file,
      index: type === '?' ? '?' : meta[1][0],
      worktree: type === '?' ? '?' : meta[1][1],
      conflict: type === 'u',
      untracked: type === '?',
      submodule: type !== '?' && meta[2] !== 'N...',
    }
    const originalPath = original === undefined ? undefined : scoped(scope, original)
    if (originalPath) change.originalPath = originalPath
    status.entries.push(change)
  }
  return status
}

function untrackedPatch(file, text) {
  const lines = text.split('\n')
  const newline = lines.at(-1) === ''
  if (newline) lines.pop()
  const body = lines.map((line) => `+${line}`).join('\n')
  return `--- /dev/null\n+++ b/${file.replace(/[\r\n]/g, ' ')}\n@@ -0,0 +1,${lines.length} @@\n${body}\n${newline ? '' : '\\ No newline at end of file\n'}`
}

/** One file's diff in one area: staged (index vs HEAD), unstaged (worktree vs index) or untracked. */
export async function gitDiff(cwd, file, area, { env, readText } = {}) {
  validateGitPath(file)
  if (!['staged', 'unstaged', 'untracked'].includes(area)) throw new GitError('invalid_input', 'Unknown diff area')
  const status = await gitStatus(cwd, env)
  if (status.kind !== 'repository') throw new GitError('not_repository', 'No Git repository in this workspace', 404)
  const meta = { path: file, area }
  const change = status.entries.find((entry) => entry.path === file)
  if (!change) return { ...meta, kind: 'empty' }
  if (change.conflict) return { ...meta, kind: 'conflict' }
  if (change.submodule) return { ...meta, kind: 'submodule' }
  if (area === 'untracked') {
    if (!change.untracked) return { ...meta, kind: 'empty' }
    if (!(await lstat(path.resolve(cwd, file))).isFile()) return { ...meta, kind: 'unsupported' }
    const preview = await readText(file)
    if (preview.kind === 'too-large') return { ...meta, kind: 'too-large' }
    if (preview.kind !== 'text') return { ...meta, kind: 'binary' }
    if (!preview.text) return { ...meta, kind: 'empty' }
    const patch = untrackedPatch(file, preview.text)
    return Buffer.byteLength(patch) > MAX_PATCH_BYTES || patch.split('\n').length > MAX_PATCH_LINES ? { ...meta, kind: 'too-large' } : { ...meta, kind: 'text', patch }
  }
  if (change.untracked || (area === 'staged' ? change.index : change.worktree) === '.') return { ...meta, kind: 'empty' }
  const paths = area === 'staged' && change.originalPath ? [file, change.originalPath] : [file]
  try {
    // No rename detection, so files outside the session folder cannot enter a scoped diff.
    const patch = await git(cwd, ['diff', ...DIFF_OPTIONS, '--src-prefix=a/', '--dst-prefix=b/', ...(area === 'staged' ? ['--cached'] : []), '--', ...paths], { limit: MAX_PATCH_BYTES, env })
    if (!patch) return { ...meta, kind: 'empty' }
    if (patch.split('\n').length > MAX_PATCH_LINES) return { ...meta, kind: 'too-large' }
    if (/^Binary files /m.test(patch)) return { ...meta, kind: 'binary' }
    return { ...meta, kind: 'text', patch }
  } catch (error) {
    if (error.status === 413) return { ...meta, kind: 'too-large' }
    throw error
  }
}

// ---- Writes -----------------------------------------------------------------------

const leases = new Set()

function fail(code, status = 409) {
  throw new GitError(code, 'The repository state does not allow this action; refresh and check', status)
}

async function exists(file) {
  try { await lstat(file); return true } catch (error) {
    if (error.code === 'ENOENT') return false
    throw error
  }
}

/** Repository facts that decide whether a write may run, plus a version fingerprint. */
export async function gitControl(cwd, env) {
  const repository = await gitRepository(cwd, env)
  const empty = { kind: repository.kind, root: null, scope: '', head: null, branch: null, version: '', staged: 0, dirty: false, blocked: null, branches: [] }
  if (repository.kind !== 'repository') return empty
  const status = await gitStatus(repository.root, env)
  if (status.kind !== 'repository') return empty
  const [index, refs, gitDir] = await Promise.all([
    git(repository.cwd, ['ls-files', '--stage', '-z'], { env, limit: 32 * 1024 * 1024 }),
    git(repository.cwd, ['for-each-ref', '--format=%(refname:short)%00%(objectname)%00%(worktreepath)', 'refs/heads'], { env }),
    git(repository.cwd, ['rev-parse', '--absolute-git-dir'], { env }),
  ])
  const markers = ['MERGE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD', 'rebase-merge', 'rebase-apply', 'sequencer', 'BISECT_LOG', 'index.lock']
  const present = (await Promise.all(markers.map(async (marker) => (await exists(path.resolve(gitDir.trim(), marker)) ? marker : null)))).filter(Boolean)
  const files = await Promise.all(status.entries.map(async (entry) => {
    try {
      const info = await lstat(path.resolve(repository.root, entry.path))
      return [entry.path, info.size, info.mtimeMs, info.ctimeMs, info.ino, info.mode]
    } catch (error) {
      if (['ENOENT', 'ENOTDIR'].includes(error.code)) return [entry.path, 'missing']
      throw error
    }
  }))
  const branches = refs.split('\n').filter(Boolean).map((line) => {
    const [name, , worktree] = line.split('\0')
    return { name, current: name === status.branch, occupied: Boolean(worktree) && name !== status.branch }
  })
  const blocked = status.truncated || branches.length > 512 ? 'too_many_changes'
    : present.includes('index.lock') ? 'index_locked'
      : present.length || status.entries.some((entry) => entry.conflict) ? 'operation_in_progress' : null
  const version = createHash('sha256').update(JSON.stringify({ head: status.head, branch: status.branch, index, refs, entries: status.entries, files, present })).digest('hex')
  return {
    kind: 'repository', root: repository.root, scope: repository.scope, head: status.head, branch: status.branch, version,
    staged: status.entries.filter((entry) => !entry.untracked && entry.index !== '.').length,
    dirty: status.entries.length > 0, blocked, branches: branches.slice(0, 512),
  }
}

async function scopedEntry(repository, file, env) {
  validateGitPath(file)
  // Git must never follow a parent symlink out of the workspace. Missing parents are fine (deletions).
  let parent = path.dirname(path.resolve(repository.cwd, file))
  for (;;) {
    try {
      const inside = path.relative(repository.cwd, await realpath(parent))
      if (inside === '..' || inside.startsWith(`..${path.sep}`) || path.isAbsolute(inside)) fail('invalid_path', 403)
      break
    } catch (error) {
      if (error.code !== 'ENOENT') throw error
      parent = path.dirname(parent)
    }
  }
  const status = await gitStatus(repository.cwd, env)
  const entry = status.kind === 'repository' ? status.entries.find((item) => item.path === file) : undefined
  if (!entry || entry.submodule || entry.conflict) fail('invalid_path', 400)
  try {
    const info = await lstat(path.resolve(repository.cwd, file))
    if (!info.isFile() && !info.isSymbolicLink()) fail('invalid_path', 400)
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
  }
  return entry
}

const ACTIONS = new Set(['stage', 'unstage', 'stage-all', 'unstage-all', 'commit', 'create-branch', 'switch-branch'])

/** stage / unstage one file or everything, commit the index, create or switch a branch. */
export async function gitWrite(cwd, input, { env } = {}) {
  const action = input?.action
  if (!ACTIONS.has(action) || typeof input.expected !== 'string' || !/^[a-f0-9]{64}$/.test(input.expected)) throw new GitError('invalid_input', 'Invalid Git action')
  const repository = await gitRepository(cwd, env)
  if (repository.kind !== 'repository') fail('not_repository', 404)
  // One write per repository at a time; a second one is refused, never queued on stale state.
  const key = await realpath(path.resolve(repository.cwd, (await git(repository.cwd, ['rev-parse', '--git-common-dir'], { env })).trim()))
  if (leases.has(key)) fail('busy')
  leases.add(key)
  try {
    const control = await gitControl(repository.cwd, env)
    if (control.version !== input.expected) fail('state_changed')
    if (control.blocked) fail(control.blocked)
    let args
    let message
    if (action === 'stage' || action === 'unstage') {
      if (typeof input.path !== 'string') fail('invalid_path', 400)
      const entry = await scopedEntry(repository, input.path, env)
      if (action === 'stage' && !entry.untracked && entry.worktree === '.') fail('state_changed')
      if (action === 'unstage' && (entry.untracked || entry.index === '.')) fail('state_changed')
      const paths = [input.path]
      if (action === 'unstage' && entry.originalPath) { validateGitPath(entry.originalPath); paths.push(entry.originalPath) }
      args = action === 'stage' ? ['add', '--', ...paths]
        : control.head ? ['restore', '--staged', '--', ...paths] : ['rm', '--cached', '-f', '--ignore-unmatch', '--', ...paths]
    } else if (action === 'stage-all' || action === 'unstage-all') {
      if (!control.dirty) fail('state_changed')
      // "." is the session folder, so a scoped workspace never touches the rest of the repository.
      args = action === 'stage-all' ? ['add', '--all', '--', '.']
        : control.head ? ['restore', '--staged', '--', '.'] : ['rm', '-r', '--cached', '-f', '--ignore-unmatch', '--quiet', '--', '.']
    } else if (action === 'commit') {
      if (repository.scope) fail('root_required', 400)
      if (typeof input.message !== 'string' || !input.message.trim() || input.message.includes('\0') || Buffer.byteLength(input.message) > 8192) fail('invalid_message', 400)
      if (!control.staged) fail('nothing_staged', 400)
      message = input.message
      args = ['commit', '--file=-', '--cleanup=verbatim']
    } else {
      if (!control.head) fail('no_commits', 400)
      const branch = input.branch
      if (typeof branch !== 'string' || !branch || branch.length > 256 || branch.startsWith('-') || branch.startsWith('refs/') || ['HEAD', '@'].includes(branch) || /[\0\r\n]|@\{/.test(branch)) fail('invalid_branch', 400)
      try { await git(repository.cwd, ['check-ref-format', '--branch', branch], { env }) } catch { fail('invalid_branch', 400) }
      const existing = control.branches.find((item) => item.name === branch)
      const checkout = action === 'switch-branch' || input.checkout === true
      if (action === 'create-branch' && existing) fail('branch_exists')
      if (action === 'switch-branch' && (!existing || existing.current)) fail('invalid_branch', 400)
      if (checkout && repository.scope) fail('root_required', 400)
      if (checkout && control.dirty) fail('dirty_worktree')
      if (existing?.occupied) fail('branch_in_use')
      args = action === 'switch-branch' ? ['switch', '--no-guess', '--no-overwrite-ignore', '--', branch]
        : checkout ? ['switch', '--no-guess', '--no-overwrite-ignore', '-c', branch, '--', 'HEAD'] : ['branch', '--', branch, 'HEAD']
    }
    // Last check after all asynchronous preparation, right before Git starts.
    const latest = await gitControl(repository.cwd, env)
    if (latest.version !== input.expected || latest.blocked) fail(latest.blocked ?? 'state_changed')
    await git(repository.cwd, args, { write: true, input: message, env })
    const head = (await git(repository.cwd, ['rev-parse', '--verify', '--quiet', 'HEAD'], { env }).catch(() => '')).trim() || null
    return { action, head }
  } finally {
    leases.delete(key)
  }
}

// ---- History ----------------------------------------------------------------------

async function references(cwd, env) {
  const [output, head, symbolic] = await Promise.all([
    git(cwd, ['for-each-ref', '--format=%(refname)%00%(objecttype)%00%(objectname)%00%(*objecttype)%00%(*objectname)', 'refs/heads', 'refs/remotes', 'refs/tags'], { env }),
    git(cwd, ['rev-parse', '--verify', '--quiet', 'HEAD'], { env }).then((value) => value.trim(), () => null),
    git(cwd, ['symbolic-ref', '-q', 'HEAD'], { env }).then((value) => value.trim(), () => null),
  ])
  const refs = []
  for (const line of output.split('\n').filter(Boolean)) {
    const [full, type, object, peeledType, peeled] = line.split('\0')
    const hash = type === 'commit' ? object : peeledType === 'commit' ? peeled : undefined
    if (!hash || !HASH.test(hash)) continue
    const kind = full.startsWith('refs/heads/') ? 'branch' : full.startsWith('refs/remotes/') ? 'remote' : 'tag'
    refs.push({ name: full.replace(/^refs\/(?:heads|remotes|tags)\//, ''), hash, kind })
  }
  if (refs.length > 512) throw new GitError('too_many_refs', 'Too many references to show history', 413)
  const tips = [...new Set([...refs.map((ref) => ref.hash), ...(head && HASH.test(head) ? [head] : [])])].sort()
  const snapshot = createHash('sha256').update(JSON.stringify({ refs, head, symbolic })).digest('hex')
  return { refs, tips, head, snapshot }
}

function summary(fields) {
  const [hash, parents, author, authoredAt, subject] = fields
  const parentList = (parents ?? '').split(' ').filter(Boolean)
  if (!hash || !HASH.test(hash) || !parentList.every((parent) => HASH.test(parent))) throw new GitError('invalid_commit', 'Unexpected commit format', 422)
  return { hash, parents: parentList, author, authoredAt, subject }
}

export async function gitHistory(cwd, { limit = 50, cursor, env } = {}) {
  if (!Number.isInteger(limit) || limit < 1 || limit > 100 || (cursor != null && (typeof cursor !== 'string' || cursor.length > 256))) throw new GitError('invalid_input', 'Invalid history page')
  const repository = await gitRepository(cwd, env)
  const empty = { kind: repository.kind, root: null, scope: '', head: null, snapshot: '', refs: [], commits: [], nextCursor: null }
  if (repository.kind !== 'repository') return empty
  const refs = await references(repository.cwd, env)
  let offset = 0
  if (cursor != null) {
    let parsed
    try { parsed = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')) } catch { throw new GitError('invalid_input', 'Invalid history page') }
    if (!parsed || typeof parsed.snapshot !== 'string' || !Number.isInteger(parsed.offset) || parsed.offset < 1 || parsed.offset > 10_000) throw new GitError('invalid_input', 'Invalid history page')
    if (parsed.snapshot !== refs.snapshot) throw new GitError('state_changed', 'References changed; refresh the history', 409)
    offset = parsed.offset
  }
  const result = { ...empty, root: repository.root, scope: repository.scope, head: refs.head, snapshot: refs.snapshot, refs: refs.refs }
  if (!refs.tips.length) return result
  const output = await git(repository.cwd, ['log', '--no-notes', '--no-show-signature', '--encoding=UTF-8', '--topo-order', '-z', `--format=${LOG_FORMAT}`, `--max-count=${limit + 1}`, `--skip=${offset}`, ...refs.tips, '--'], { env })
  const fields = output.split('\0')
  if (fields.at(-1) === '') fields.pop()
  if (fields.length % 5) throw new GitError('invalid_commit', 'Unexpected commit format', 422)
  const commits = []
  for (let index = 0; index < fields.length; index += 5) commits.push(summary(fields.slice(index, index + 5)))
  result.commits = commits.slice(0, limit)
  if (commits.length > limit && offset + limit <= 10_000) result.nextCursor = Buffer.from(JSON.stringify({ snapshot: refs.snapshot, offset: offset + limit })).toString('base64url')
  return result
}

async function reachableCommit(cwd, hash, env) {
  if (typeof hash !== 'string' || !HASH.test(hash)) throw new GitError('invalid_input', 'Invalid commit')
  const repository = await gitRepository(cwd, env)
  if (repository.kind !== 'repository') throw new GitError('not_repository', 'No Git repository in this workspace', 404)
  const refs = await references(repository.cwd, env)
  if (!refs.tips.length) throw new GitError('not_found', 'Commit not found', 404)
  const type = await git(repository.cwd, ['cat-file', '-t', hash], { env }).catch(() => '')
  if (type.trim() !== 'commit' || (await git(repository.cwd, ['rev-list', '--max-count=1', hash, '--not', ...refs.tips, '--'], { env })).trim()) {
    throw new GitError('not_found', 'Commit not found or unreachable', 404)
  }
  return repository
}

function comparison(hash, parents, parentIndex) {
  if (!Number.isInteger(parentIndex) || parentIndex < 0 || parentIndex >= Math.max(1, parents.length)) throw new GitError('invalid_input', 'Invalid parent')
  return parents.length ? [parents[parentIndex], hash] : [hash]
}

async function commitData(repository, hash, parentIndex, env) {
  const output = await git(repository.cwd, ['show', '-s', '--no-notes', '--no-show-signature', '--encoding=UTF-8', '-z', `--format=${LOG_FORMAT}%x00%ae%x00%cn%x00%ce%x00%cI%x00%B`, hash, '--'], { limit: 256 * 1024, env })
  const fields = output.split('\0')
  if (fields.at(-1) === '') fields.pop()
  if (fields.length !== 10) throw new GitError('invalid_commit', 'Unexpected commit format', 422)
  const commit = summary(fields.slice(0, 5))
  const revision = comparison(hash, commit.parents, parentIndex)
  const base = ['diff-tree', '--root', '-r', '--no-commit-id', ...DIFF_OPTIONS]
  const [names, stats] = await Promise.all([
    git(repository.cwd, [...base, '--name-status', '-z', ...revision, '--', '.'], { env }),
    git(repository.cwd, [...base, '--numstat', '-z', ...revision, '--', '.'], { env }),
  ])
  const counts = new Map()
  for (const record of stats.split('\0').filter(Boolean)) {
    const match = record.match(/^(\d+|-)\t(\d+|-)\t([\s\S]+)$/)
    if (match) counts.set(match[3], [match[1] === '-' ? null : Number(match[1]), match[2] === '-' ? null : Number(match[2])])
  }
  const records = names.split('\0')
  if (records.at(-1) === '') records.pop()
  if (records.length % 2) throw new GitError('invalid_commit', 'Unexpected file format', 422)
  const files = []
  for (let index = 0; index < records.length && files.length < 1000; index += 2) {
    const file = records[index + 1]
    const [additions, deletions] = counts.get(file) ?? [null, null]
    files.push({ path: file, status: records[index], additions, deletions })
  }
  return {
    ...commit, email: fields[5], committer: fields[6], committerEmail: fields[7], committedAt: fields[8], message: fields[9],
    root: repository.root, scope: repository.scope, parentIndex, files, truncated: records.length > 2000,
  }
}

export async function gitCommit(cwd, hash, { parentIndex = 0, env } = {}) {
  return commitData(await reachableCommit(cwd, hash, env), hash, parentIndex, env)
}

export async function gitCommitDiff(cwd, hash, file, { parentIndex = 0, env } = {}) {
  validateGitPath(file)
  const repository = await reachableCommit(cwd, hash, env)
  const commit = await commitData(repository, hash, parentIndex, env)
  const entry = commit.files.find((item) => item.path === file)
  if (!entry) throw new GitError('not_found', 'The file is not part of this commit', 404)
  const meta = { hash, path: file, parentIndex, parentHash: commit.parents[parentIndex] ?? null }
  if (entry.additions === null) return { ...meta, kind: 'binary' }
  try {
    const patch = await git(repository.cwd, ['diff-tree', '--root', '-r', '--no-commit-id', ...DIFF_OPTIONS, '--src-prefix=a/', '--dst-prefix=b/', '-p', ...comparison(hash, commit.parents, parentIndex), '--', file], { limit: MAX_PATCH_BYTES, env })
    if (patch.split('\n').length > MAX_PATCH_LINES) return { ...meta, kind: 'too-large' }
    return patch ? { ...meta, kind: 'text', patch } : { ...meta, kind: 'empty' }
  } catch (error) {
    if (error.status === 413) return { ...meta, kind: 'too-large' }
    throw error
  }
}
