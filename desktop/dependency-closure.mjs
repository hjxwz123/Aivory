import { cp, readFile, stat } from 'node:fs/promises'
import path from 'node:path'

// Copies a package and everything it needs at runtime into the packaged app,
// resolving each dependency the way Node does: the nearest node_modules,
// walking up from the package that requires it. Optional and peer
// dependencies are copied when installed and skipped otherwise.

async function exists(file) {
  try { await stat(file); return true } catch { return false }
}

async function resolvePackageDir(name, fromDir, rootDir) {
  let dir = fromDir
  for (;;) {
    const candidate = path.join(dir, 'node_modules', name)
    if (await exists(path.join(candidate, 'package.json'))) return candidate
    if (dir === rootDir) return null
    const parent = path.dirname(dir)
    if (parent === dir) return null
    dir = parent
  }
}

/** Map of absolute package directory → parsed package.json for `names` and their runtime dependencies. */
export async function dependencyClosure(names, rootDir) {
  const closure = new Map()
  const queue = names.map((name) => ({ name, from: rootDir, optional: false }))
  while (queue.length) {
    const { name, from, optional } = queue.shift()
    const dir = await resolvePackageDir(name, from, rootDir)
    if (!dir) {
      if (optional) continue
      throw new Error(`Missing dependency ${name} (needed by ${path.relative(rootDir, from) || 'the app'})`)
    }
    if (closure.has(dir)) continue
    const pkg = JSON.parse(await readFile(path.join(dir, 'package.json'), 'utf8'))
    closure.set(dir, pkg)
    for (const dep of Object.keys(pkg.dependencies ?? {})) queue.push({ name: dep, from: dir, optional: false })
    for (const dep of Object.keys(pkg.optionalDependencies ?? {})) queue.push({ name: dep, from: dir, optional: true })
    for (const dep of Object.keys(pkg.peerDependencies ?? {})) queue.push({ name: dep, from: dir, optional: true })
  }
  return closure
}

/** Copy the closure into `outputDir`, preserving the node_modules layout. Returns the copied package directories. */
export async function copyDependencyClosure(names, rootDir, outputDir) {
  const closure = await dependencyClosure(names, rootDir)
  for (const dir of closure.keys()) {
    const target = path.join(outputDir, path.relative(rootDir, dir))
    // Nested node_modules are copied as their own closure entries, so only
    // packages that are actually needed end up in the app.
    await cp(dir, target, {
      recursive: true,
      filter: (source) => !path.relative(dir, source).split(path.sep).includes('node_modules'),
    })
  }
  return [...closure.keys()]
}
