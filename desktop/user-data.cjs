const { createReadStream, createWriteStream } = require('node:fs')
const { cp, mkdir, open, readdir, rename, rm, lstat } = require('node:fs/promises')
const { pipeline } = require('node:stream/promises')
const { randomUUID } = require('node:crypto')
const path = require('node:path')

async function exists(file) {
  try { await lstat(file); return true } catch (error) {
    if (error.code === 'ENOENT') return false
    throw error
  }
}

async function relocateSession(file, oldWorkspaceRoot, newWorkspaceRoot) {
  const buffer = Buffer.alloc(64 * 1024)
  const handle = await open(file, 'r')
  let bytesRead
  try { ({ bytesRead } = await handle.read(buffer)) } finally { await handle.close() }
  const end = buffer.subarray(0, bytesRead).indexOf(10)
  if (end < 0) return
  let header
  try { header = JSON.parse(buffer.subarray(0, end).toString()) } catch { return }
  if (header.type !== 'session' || typeof header.cwd !== 'string' || path.dirname(header.cwd) !== oldWorkspaceRoot) return
  const name = path.basename(header.cwd)
  if (!name.startsWith('task-')) return
  header.cwd = path.join(newWorkspaceRoot, name)
  const next = file + '.tmp-' + randomUUID()
  try {
    const stream = createWriteStream(next, { mode: 0o600, flags: 'wx' })
    stream.write(JSON.stringify(header) + '\n')
    await pipeline(createReadStream(file, { start: end + 1 }), stream)
    await rename(next, file)
  } finally {
    await rm(next, { force: true })
  }
}

async function migrateUserData(previous, destination) {
  await mkdir(destination, { recursive: true, mode: 0o700 })
  if (path.resolve(previous) === path.resolve(destination)) return
  for (const name of ['agent', 'server.json', 'Preferences', 'Local Storage', 'Partitions']) {
    const source = path.join(previous, name)
    const target = path.join(destination, name)
    if (!await exists(source) || await exists(target)) continue
    const stage = target + '.migrating-' + randomUUID()
    try {
      await cp(source, stage, { recursive: true, errorOnExist: true, force: false })
      if (name === 'agent') {
        const sessions = path.join(stage, 'sessions')
        if (await exists(sessions)) {
          for (const entry of await readdir(sessions, { withFileTypes: true })) {
            if (entry.isFile() && entry.name.endsWith('.jsonl')) {
              await relocateSession(path.join(sessions, entry.name), path.join(source, 'workspaces'), path.join(target, 'workspaces'))
            }
          }
        }
      }
      await rename(stage, target)
    } finally {
      await rm(stage, { recursive: true, force: true })
    }
  }
}

module.exports = { migrateUserData }
