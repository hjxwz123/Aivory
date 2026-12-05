// File checkpoints for work mode (after Pi's git-checkpoint example).
//
// Before each request the task folder's files are snapshotted, so the user can
// put them back as they were before any message ("rewind files"), and undo that.
//
// Snapshots live in a separate Git repository per folder under the app's data
// folder (`checkpoints/<hash>.git`), with the task folder as its work tree. The
// folder's own repository, stash, index and hooks are never touched, and folders
// that are not Git repositories work too. Git honours the folder's .gitignore,
// so ignored files (and the folder's .git) are not saved or restored; neither are
// dependency folders, files over 10 MB, or folders with too many new files.
//
// Git runs without the user's or the system's config (no hooks, filters or
// fsmonitor from there) and only plumbing commands that run no hooks.

import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { appendFile, lstat, mkdir, readdir, realpath, rm, rmdir, writeFile } from 'node:fs/promises'
import path from 'node:path'

export const CHECKPOINT_ENTRY = 'aivory.checkpoint'
export const RESTORE_ENTRY = 'aivory.restore'

const MAX_NEW_FILES = 20_000
const MAX_FILE_BYTES = 10 * 1024 * 1024
const MAX_LISTED = 500
const KEEP = 200
const KEEP_MS = 30 * 24 * 3600 * 1000
/** A folder too big to save is not tried again for a while. */
const BACKOFF_MS = 10 * 60 * 1000
const HASH = /^[a-f0-9]{40}(?:[a-f0-9]{24})?$/
const DEFAULT_EXCLUDES = [
  '.git/', 'node_modules/', '.venv/', 'venv/', '__pycache__/', '.next/', '.nuxt/', '.turbo/', '.cache/', '.parcel-cache/',
  '.svelte-kit/', '.gradle/', 'Pods/', 'DerivedData/', 'target/', '.DS_Store', 'Thumbs.db',
]

export class CheckpointError extends Error {
  constructor(code, message) {
    super(message)
    this.code = code
  }
}

const inside = (root, target) => {
  const relative = path.relative(root, target)
  return relative !== '' && relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative)
}

/** A line of a Git exclude file that matches exactly this path (relative, with / separators). */
const excludeLine = (file) => `/${file.replace(/[\\*?[\]!#\s]/g, (char) => `\\${char}`)}`

export class Checkpoints {
  constructor({ dir, env = process.env }) {
    this.dir = dir
    this.env = env
    this.locks = new Map()
    this.backoff = new Map()
  }

  /** One snapshot or restore at a time per folder. */
  async #locked(key, fn) {
    const previous = this.locks.get(key) ?? Promise.resolve()
    const run = previous.catch(() => {}).then(fn)
    this.locks.set(key, run)
    try { return await run } finally { if (this.locks.get(key) === run) this.locks.delete(key) }
  }

  #git(repo, root, args, { input, timeout = 30_000, limit = 16 * 1024 * 1024, init = false } = {}) {
    const clean = Object.fromEntries(Object.entries(this.env).filter(([key]) => !key.startsWith('GIT_')))
    return new Promise((resolve, reject) => {
      const child = execFile('git', [
        '--no-pager', '--literal-pathspecs', ...(init ? [] : [`--git-dir=${repo}`, `--work-tree=${root}`]),
        '-c', 'core.fsmonitor=false', '-c', 'core.autocrlf=false', '-c', 'core.safecrlf=false', '-c', 'core.quotepath=false',
        '-c', 'core.symlinks=true', '-c', 'core.longpaths=true', '-c', 'gc.auto=0', ...args,
      ], {
        cwd: root, encoding: 'utf8', timeout, maxBuffer: limit, windowsHide: true,
        env: {
          ...clean, LC_ALL: 'C', GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0', GIT_CONFIG_NOSYSTEM: '1',
          GIT_CONFIG_GLOBAL: path.join(repo, 'empty-config'), GIT_NO_REPLACE_OBJECTS: '1',
          GIT_AUTHOR_NAME: 'Aivory', GIT_AUTHOR_EMAIL: 'checkpoints@aivory.local', GIT_COMMITTER_NAME: 'Aivory', GIT_COMMITTER_EMAIL: 'checkpoints@aivory.local',
        },
      }, (error, stdout, stderr) => {
        if (!error) return resolve(stdout)
        if (error.code === 'ENOENT') return reject(new CheckpointError('git_unavailable', 'Git is not installed'))
        if (error.killed) return reject(new CheckpointError('timeout', 'Saving the checkpoint took too long'))
        reject(new CheckpointError('git_failed', String(stderr || error.message).trim().split('\n').slice(-2).join('\n')))
      })
      child.stdin?.on('error', () => {})
      if (input !== undefined) child.stdin?.end(input)
    })
  }

  /** The folder's checkpoint repository, created on first use. */
  async #repository(cwd) {
    const root = await realpath(cwd)
    const repo = path.join(this.dir, `${createHash('sha256').update(root).digest('hex').slice(0, 24)}.git`)
    try {
      await lstat(path.join(repo, 'HEAD'))
    } catch {
      await mkdir(this.dir, { recursive: true, mode: 0o700 })
      await mkdir(repo, { recursive: true, mode: 0o700 })
      await writeFile(path.join(repo, 'empty-config'), '')
      await this.#git(repo, root, ['init', '--quiet', '--bare', repo], { init: true })
      await mkdir(path.join(repo, 'info'), { recursive: true })
      await writeFile(path.join(repo, 'info', 'exclude'), `${DEFAULT_EXCLUDES.join('\n')}\n`)
      await writeFile(path.join(repo, 'aivory-folder'), `${root}\n`)
    }
    return { repo, root }
  }

  /** Stages the folder as it is now and returns its tree, skipping very large new files. */
  async #stage(repo, root) {
    const fresh = (await this.#git(repo, root, ['ls-files', '-z', '--others', '--exclude-standard'])).split('\0').filter(Boolean)
    if (fresh.length > MAX_NEW_FILES) throw new CheckpointError('too_many_files', 'The folder has too many files for checkpoints')
    const large = []
    for (const file of fresh) {
      try {
        const info = await lstat(path.join(root, file))
        if (info.isFile() && info.size > MAX_FILE_BYTES) large.push(file)
      } catch { /* gone already */ }
    }
    if (large.length) await appendFile(path.join(repo, 'info', 'exclude'), `${large.map(excludeLine).join('\n')}\n`)
    await this.#git(repo, root, ['add', '--all', '--ignore-errors', '--', '.'], { timeout: 60_000 }).catch((error) => {
      // --ignore-errors still exits non-zero when a file could not be read; the rest is staged.
      if (error.code !== 'git_failed') throw error
    })
    return (await this.#git(repo, root, ['write-tree'])).trim()
  }

  /**
   * Saves the folder's files. Returns the checkpoint's id (a commit), reusing
   * the last one when nothing changed since.
   */
  async snapshot(cwd) {
    const { repo, root } = await this.#repository(cwd)
    const skipped = this.backoff.get(root)
    if (skipped && Date.now() < skipped.until) throw new CheckpointError(skipped.code, 'Checkpoints are paused for this folder')
    return this.#locked(repo, async () => {
      let tree
      try {
        tree = await this.#stage(repo, root)
      } catch (error) {
        if (error.code === 'too_many_files' || error.code === 'timeout') this.backoff.set(root, { code: error.code, until: Date.now() + BACKOFF_MS })
        throw error
      }
      this.backoff.delete(root)
      const last = (await this.#git(repo, root, ['rev-parse', '--verify', '--quiet', 'refs/aivory/head']).catch(() => '')).trim()
      if (last) {
        const lastTree = (await this.#git(repo, root, ['rev-parse', `${last}^{tree}`]).catch(() => '')).trim()
        if (lastTree === tree) return last
      }
      const commit = (await this.#git(repo, root, ['commit-tree', tree, '-m', 'Aivory checkpoint'])).trim()
      await this.#git(repo, root, ['update-ref', `refs/aivory/checkpoints/${Date.now()}-${commit.slice(0, 12)}`, commit])
      await this.#git(repo, root, ['update-ref', 'refs/aivory/head', commit])
      await this.#prune(repo, root).catch(() => {})
      return commit
    })
  }

  /** Drops checkpoints beyond the newest 200 or older than 30 days; Git reclaims their files later. */
  async #prune(repo, root) {
    const refs = (await this.#git(repo, root, ['for-each-ref', '--format=%(refname)', 'refs/aivory/checkpoints/'])).split('\n').filter(Boolean)
    const now = Date.now()
    const stale = refs
      .map((ref) => ({ ref, at: Number(ref.split('/').pop().split('-')[0]) || 0 }))
      .sort((a, b) => b.at - a.at)
      .filter((item, index) => index >= KEEP || now - item.at > KEEP_MS)
    if (!stale.length) return
    await this.#git(repo, root, ['update-ref', '--stdin'], { input: stale.map(({ ref }) => `delete ${ref}\n`).join('') })
    if (Math.random() < 0.1) await this.#git(repo, root, ['gc', '--auto', '--quiet'], { timeout: 120_000 })
  }

  /** What changed in the folder since `commit`, against `current` (a tree or commit). */
  async #changes(repo, root, commit, current) {
    const out = await this.#git(repo, root, ['diff', '--name-status', '-z', '--no-renames', '--no-ext-diff', '--no-textconv', commit, current])
    const parts = out.split('\0').filter(Boolean)
    const files = []
    for (let index = 0; index + 1 < parts.length; index += 2) {
      const status = parts[index][0]
      files.push({ path: parts[index + 1], status: status === 'A' ? 'added' : status === 'D' ? 'deleted' : 'modified' })
    }
    return files
  }

  async #commit(repo, root, commit) {
    if (typeof commit !== 'string' || !HASH.test(commit)) throw new CheckpointError('checkpoint_missing', 'This checkpoint is no longer available')
    const type = (await this.#git(repo, root, ['cat-file', '-t', commit]).catch(() => '')).trim()
    if (type !== 'commit') throw new CheckpointError('checkpoint_missing', 'This checkpoint is no longer available')
  }

  /** The files that would change if the folder went back to `commit`. */
  async preview(cwd, commit) {
    const { repo, root } = await this.#repository(cwd)
    return this.#locked(repo, async () => {
      await this.#commit(repo, root, commit)
      const tree = await this.#stage(repo, root)
      const files = await this.#changes(repo, root, commit, tree)
      return { files: files.slice(0, MAX_LISTED), total: files.length }
    })
  }

  /**
   * Puts the folder's files back as they were at `commit`: changed and deleted
   * files are restored, files added since are removed. The state before is
   * saved first, so the restore can be undone with the returned `undo`.
   */
  async restore(cwd, commit) {
    const { repo, root } = await this.#repository(cwd)
    return this.#locked(repo, async () => {
      await this.#commit(repo, root, commit)
      const tree = await this.#stage(repo, root)
      const undo = (await this.#git(repo, root, ['commit-tree', tree, '-m', 'Aivory checkpoint (before restore)'])).trim()
      await this.#git(repo, root, ['update-ref', `refs/aivory/checkpoints/${Date.now()}-${undo.slice(0, 12)}`, undo])
      const files = await this.#changes(repo, root, commit, undo)
      const back = files.filter((file) => file.status !== 'added').map((file) => file.path)
      if (back.length) {
        await this.#git(repo, root, ['checkout', commit, '--pathspec-from-file=-', '--pathspec-file-nul'], { input: `${back.join('\0')}\0`, timeout: 60_000 })
      }
      for (const file of files.filter((item) => item.status === 'added')) await this.#remove(root, file.path)
      await this.#git(repo, root, ['update-ref', 'refs/aivory/head', undo])
      return { files: files.slice(0, MAX_LISTED), total: files.length, undo }
    })
  }

  /** Removes a file added since the checkpoint, and folders it leaves empty. */
  async #remove(root, file) {
    const target = path.resolve(root, file)
    if (!inside(root, target)) return
    try {
      // The parent must still resolve inside the folder (no symlinked folder pointing out).
      const parent = await realpath(path.dirname(target))
      if (parent !== root && !inside(root, parent)) return
      await rm(path.join(parent, path.basename(target)), { force: true })
    } catch { return }
    for (let dir = path.dirname(target); inside(root, dir); dir = path.dirname(dir)) {
      try {
        if ((await readdir(dir)).length) break
        await rmdir(dir)
      } catch { break }
    }
  }
}

/** The checkpoint saved for a user message: the custom entry just before it. */
export function checkpointForUser(manager, userId) {
  const branch = manager.getBranch(userId)
  for (let index = branch.length - 2; index >= 0; index--) {
    const entry = branch[index]
    if (entry.type === 'custom' && entry.customType === CHECKPOINT_ENTRY) return typeof entry.data?.commit === 'string' ? entry.data.commit : null
    if (entry.type === 'compaction' || (entry.type === 'message' && ['user', 'assistant', 'toolResult'].includes(entry.message?.role))) break
  }
  return null
}
