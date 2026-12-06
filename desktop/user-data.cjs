const { createReadStream, createWriteStream } = require('node:fs')
const { cp, lstat, mkdir, mkdtemp, open, readdir, readFile, rename, rm, writeFile } = require('node:fs/promises')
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

async function migrateUserData(previous, destination, { migrateServer = true } = {}) {
  await mkdir(destination, { recursive: true, mode: 0o700 })
  if (path.resolve(previous) === path.resolve(destination)) return
  for (const name of ['agent', 'server.json', 'Preferences', 'Local Storage', 'Partitions']) {
    if (!migrateServer && name === 'server.json') continue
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

/** Install the initial work skills once per profile, preserving local skills and deletions. */
async function installBundledSkills(userData) {
  const agent = path.join(userData, 'agent')
  const marker = path.join(agent, '.bundled-skills-v1')
  if (await exists(marker)) return
  const library = path.join(agent, 'work-skills')
  await mkdir(library, { recursive: true, mode: 0o700 })
  for (const name of ['find-skills', 'skill-creator', 'frontend-design']) {
    const target = path.join(library, name)
    if (await exists(target)) continue
    const document = await readFile(path.join(__dirname, 'agent', 'bundled-skills', name, 'SKILL.md'))
    const staged = await mkdtemp(path.join(library, '.bundled-'))
    try {
      await writeFile(path.join(staged, 'SKILL.md'), document, { flag: 'wx', mode: 0o600 })
      try { await rename(staged, target) } catch (error) {
        // The member can add a skill with this name while startup is in progress.
        if (!['EEXIST', 'ENOTEMPTY', 'EPERM'].includes(error.code) || !await exists(target)) throw error
      }
    } finally {
      await rm(staged, { recursive: true, force: true })
    }
  }
  await writeFile(marker, '1\n', { flag: 'wx', mode: 0o600 }).catch((error) => {
    if (error.code !== 'EEXIST') throw error
  })
}

module.exports = { installBundledSkills, migrateUserData }
