// Guardrails for work mode: tool calls that are risky enough to ask about in
// every mode, "full access" included. Each check returns the kind of risk (shown
// on the approval card) or null.
//
// This is a safety net for mistakes, not a sandbox: a command can always be
// written in a way these patterns do not recognise. It errs towards asking.

import path from 'node:path'

/** What each risk means, in the order the approval card explains them. */
export const RISKS = ['delete', 'git', 'admin', 'remote-script', 'system', 'permissions', 'credentials', 'publish', 'database', 'secrets', 'git-internals', 'dependencies', 'outside']

const WRAPPERS = new Set(['env', 'command', 'exec', 'nohup', 'time', 'nice', 'ionice', 'timeout', 'then', 'do', 'else', '{', '!', 'xargs', 'call', 'start', '&'])
const ADMIN = new Set(['sudo', 'doas', 'su', 'pkexec', 'runas', 'gsudo'])
const SHELLS = new Set(['sh', 'bash', 'zsh', 'dash', 'ksh', 'fish', 'pwsh', 'powershell', 'iex', 'invoke-expression'])
const INTERPRETERS = new Set(['python', 'python3', 'node', 'perl', 'ruby'])
/** A pipeline stage that runs what it reads: `sh`, `sudo bash -s`, `python3 -` (not `python3 -m json.tool`). */
const runsInput = (words) => words.slice(0, 3).some((word, position) => {
  const name = program(word)
  if (SHELLS.has(name)) return true
  return INTERPRETERS.has(name) && (words[position + 1] === undefined || words[position + 1] === '-')
})
const DOWNLOADERS = new Set(['curl', 'wget', 'iwr', 'irm', 'invoke-webrequest', 'invoke-restmethod', 'fetch'])

const unquote = (token) => token.replace(/^(['"])(.*)\1$/s, '$2')
const program = (token) => path.basename(unquote(token).replace(/\\/g, '/')).toLowerCase().replace(/\.exe$/, '')

/** Single-dash flag groups (`-rf`, `-Recurse`) and long flags of one command. */
function flags(args) {
  const short = args.filter((arg) => /^-[^-]/.test(arg)).map((arg) => arg.slice(1))
  const long = args.filter((arg) => arg.startsWith('--')).map((arg) => arg.toLowerCase())
  return {
    // Letter groups such as `-rf`; PowerShell's word parameters (`-Force`) are not letters.
    has: (letter) => short.some((group) => group.length <= 4 && /^[a-zA-Z]+$/.test(group) && group.includes(letter)),
    long: (name) => long.some((arg) => arg === name || arg.startsWith(`${name}=`)),
    word: (name) => short.some((group) => group.toLowerCase() === name),
  }
}

/** The git subcommand after global options (`git -C dir -c k=v push`). */
function gitCommand(args) {
  for (let index = 0; index < args.length; index++) {
    const arg = args[index]
    if (arg === '-C' || arg === '-c' || arg === '--git-dir' || arg === '--work-tree') { index++; continue }
    if (arg.startsWith('-')) continue
    return { name: arg.toLowerCase(), rest: args.slice(index + 1) }
  }
  return { name: '', rest: [] }
}

function segmentRisk(words) {
  let index = 0
  let admin = false
  while (index < words.length) {
    const word = words[index]
    const name = program(word)
    // Variable assignments, wrappers (`nice -n 10`, `timeout 30`) and their options.
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(word) || WRAPPERS.has(name) || /^-/.test(word) || /^\d+(?:\.\d+)?[smhd]?$/.test(word)) { index++; continue }
    if (ADMIN.has(name)) { admin = true; index++; continue }
    break
  }
  if (index >= words.length) return admin ? 'admin' : null
  const name = program(words[index])
  const args = words.slice(index + 1).map(unquote)
  const flag = flags(args)
  const risk = (() => {
    switch (name) {
      case 'rm': case 'remove-item': case 'ri': case 'del': case 'erase': case 'rd': case 'rmdir':
        if (flag.has('r') || flag.has('R') || flag.word('recurse') || flag.long('--recursive') || flag.long('--no-preserve-root')) return 'delete'
        if (args.some((arg) => /^\/s$/i.test(arg))) return 'delete'
        return null
      case 'find':
        return args.includes('-delete') || args.some((arg, position) => /^-exec(dir)?$/.test(arg) && program(args[position + 1] ?? '') === 'rm') ? 'delete' : null
      case 'shred': case 'srm': case 'wipe':
        return 'delete'
      case 'git': {
        const { name: sub, rest } = gitCommand(args)
        const git = flags(rest)
        if (sub === 'push' && (git.has('f') || git.long('--force') || git.long('--force-with-lease') || git.long('--mirror') || git.long('--delete') || rest.some((arg) => /^\+/.test(arg)))) return 'git'
        if (sub === 'reset' && git.long('--hard')) return 'git'
        if (sub === 'clean' && (git.has('f') || git.long('--force'))) return 'git'
        if (sub === 'branch' && (rest.includes('-D') || git.long('--delete') && git.long('--force'))) return 'git'
        if (sub === 'stash' && /^(clear|drop)$/.test(rest[0] ?? '')) return 'git'
        if (sub === 'filter-branch' || sub === 'filter-repo') return 'git'
        if ((sub === 'checkout' || sub === 'restore') && (rest.includes('.') || rest.includes('--') && rest.at(-1) === '.')) return 'git'
        return null
      }
      case 'chmod': case 'chown': case 'chgrp': case 'icacls': case 'takeown':
        return flag.has('R') || flag.long('--recursive') || args.some((arg) => /^0?777$|^a\+rwx$|^o\+w$/.test(arg)) || args.some((arg) => /^\/(t|grant)$/i.test(arg)) ? 'permissions' : null
      case 'dd':
        return args.some((arg) => /^of=\/dev\//.test(arg)) ? 'system' : null
      case 'diskutil':
        return args.some((arg) => /^(erase|partition|zero|secureErase|reformat)/i.test(arg)) ? 'system' : null
      case 'format': case 'fdisk': case 'parted': case 'sfdisk': case 'wipefs': case 'diskpart':
      case 'shutdown': case 'reboot': case 'halt': case 'poweroff': case 'stop-computer': case 'restart-computer':
        return 'system'
      case 'kill':
        return args.includes('-1') ? 'system' : null
      case 'npm': case 'pnpm': case 'yarn': case 'bun':
        return args[0] === 'publish' || args[0] === 'unpublish' ? 'publish' : null
      case 'cargo':
        return args[0] === 'publish' || args[0] === 'yank' ? 'publish' : null
      case 'twine':
        return args[0] === 'upload' ? 'publish' : null
      case 'gem':
        return args[0] === 'push' || args[0] === 'yank' ? 'publish' : null
      case 'docker': case 'podman':
        return args[0] === 'push' ? 'publish' : null
      case 'gh':
        return (args[0] === 'repo' && args[1] === 'delete') || (args[0] === 'release' && /^(create|delete)$/.test(args[1] ?? '')) ? 'publish' : null
      case 'wrangler':
        return /^(deploy|publish)$/.test(args[0] ?? '') ? 'publish' : null
      case 'vercel':
        return args.includes('--prod') ? 'publish' : null
      case 'terraform': case 'tofu':
        return /^(apply|destroy)$/.test(args[0] ?? '') ? 'publish' : null
      case 'kubectl':
        return args[0] === 'delete' ? 'publish' : null
      case 'redis-cli':
        return args.some((arg) => /^flush(all|db)$/i.test(arg)) ? 'database' : null
      case 'security':
        return /^(find-(generic|internet)-password|dump-keychain|export)$/.test(args[0] ?? '') ? 'credentials' : null
      default:
        return null
    }
  })()
  return risk ?? (admin ? 'admin' : null)
}

const CREDENTIAL_PATH = /(?:~|\$HOME|\$\{HOME\}|%USERPROFILE%|\/Users\/[^/\s'"]+|\/home\/[^/\s'"]+|\/root)[/\\]\.(?:ssh|aws|gnupg|kube|docker|azure|config[/\\]gcloud)\b|\bid_(?:rsa|ed25519|ecdsa|dsa)\b|(?:^|[\s'"/\\])\.netrc\b/i
const DATABASE = /\b(?:drop\s+(?:database|table|schema)|truncate\s+table)\b/i
const RAW_DEVICE = />\s*\/dev\/(?:sd|hd|nvme|disk|mmcblk)/
const SUBSHELL_DOWNLOAD = /(?:<\(|\$\(|`)\s*(?:curl|wget)\b/i
const WINDOWS_DOWNLOAD = /\b(?:iex|invoke-expression)\b[\s\S]*\b(?:iwr|irm|invoke-webrequest|invoke-restmethod|downloadstring|webclient)\b|\b(?:iwr|irm|invoke-webrequest|invoke-restmethod|downloadstring)\b[\s\S]*\|\s*(?:iex|invoke-expression)\b/i

/**
 * The risk of a shell command (bash or PowerShell), or null. Looks at every
 * command in a pipeline or list, and at downloads piped into an interpreter.
 */
export function commandRisk(command) {
  if (typeof command !== 'string' || !command.trim()) return null
  if (RAW_DEVICE.test(command)) return 'system'
  if (WINDOWS_DOWNLOAD.test(command)) return 'remote-script'
  // A download whose output feeds a shell or interpreter: `curl … | sh`, `sh -c "$(curl …)"`.
  const pipeline = command.split(/&&|\|\||[;\n]/)
  for (const part of pipeline) {
    const stages = part.split('|').map((stage) => stage.trim().split(/\s+/).filter(Boolean))
    const downloads = stages.findIndex((words) => words.some((word) => DOWNLOADERS.has(program(word))))
    if (downloads >= 0 && stages.slice(downloads + 1).some(runsInput)) return 'remote-script'
  }
  if (SUBSHELL_DOWNLOAD.test(command) && /\b(?:ba|z|da)?sh\b|\bsource\b|\beval\b/.test(command)) return 'remote-script'
  for (const segment of command.split(/&&|\|\||[;|&\n`()]|\$\(/)) {
    const risk = segmentRisk(segment.trim().split(/\s+/).filter(Boolean))
    if (risk) return risk
  }
  if (CREDENTIAL_PATH.test(command)) return 'credentials'
  if (DATABASE.test(command)) return 'database'
  return null
}

const ENV_EXAMPLES = new Set(['.env.example', '.env.sample', '.env.template', '.env.dist', '.env.defaults', '.env.schema'])
const SECRET_FILES = new Set(['.npmrc', '.pypirc', '.netrc', '.git-credentials', '.htpasswd', 'credentials.json', 'service-account.json'])
const KEY_FILE = /^id_(?:rsa|ed25519|ecdsa|dsa)(?:\.pub)?$|\.(?:pem|key|p12|pfx|keystore|jks|ppk|asc|gpg)$/i
const CREDENTIAL_DIRS = new Set(['.ssh', '.gnupg', '.aws', '.kube', '.docker'])

/**
 * The risk of writing `requested` (relative to the task folder `cwd`), or null.
 * `canonical` is the path with symlinks resolved, when it exists.
 */
export function pathRisk(cwd, requested, canonical = null) {
  if (typeof requested !== 'string' || !requested) return null
  const target = canonical ?? path.resolve(cwd, requested)
  const relative = path.relative(cwd, target)
  const outside = relative === '' || relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)
  const parts = (outside ? target : relative).split(/[/\\]+/).filter(Boolean)
  const base = (parts.at(-1) ?? '').toLowerCase()
  if (parts.some((part) => CREDENTIAL_DIRS.has(part.toLowerCase())) || KEY_FILE.test(base)) return 'credentials'
  if ((base === '.env' || base.startsWith('.env.')) && !ENV_EXAMPLES.has(base)) return 'secrets'
  if (SECRET_FILES.has(base)) return 'secrets'
  if (parts.some((part) => part === '.git')) return 'git-internals'
  if (parts.some((part) => part === 'node_modules')) return 'dependencies'
  if (outside) return 'outside'
  return null
}
