import { AgentError, agentCall } from '@/lib/desktop-agent'
import { useWork } from '@/store/work'

export interface WorkspacePanelProps {
  sessionId: string
  revision: number
}

const reopening = new Map<string, Promise<unknown>>()

export async function workspaceCall<T>(sessionId: string, method: string, params: Record<string, unknown> = {}): Promise<T> {
  const run = () => agentCall<T>(method, { ...params, sessionId })
  try {
    return await run()
  } catch (error) {
    if (!(error instanceof AgentError) || error.code !== 'session_not_open') throw error
    let pending = reopening.get(sessionId)
    if (!pending) {
      pending = useWork.getState().openSession(sessionId).finally(() => reopening.delete(sessionId))
      reopening.set(sessionId, pending)
    }
    await pending
    return run()
  }
}

export type GitArea = 'staged' | 'unstaged' | 'untracked'

export interface GitEntry {
  path: string
  originalPath?: string
  index: string
  worktree: string
  conflict: boolean
  untracked: boolean
  submodule?: boolean
}

export type GitStatus = { kind: 'unavailable' | 'not-repository' } | {
  kind: 'repository'
  branch: string | null
  head: string | null
  upstream: string | null
  ahead: number | null
  behind: number | null
  entries: GitEntry[]
  truncated: boolean
}

export interface GitControl {
  kind: GitStatus['kind']
  branch: string | null
  head: string | null
  scope: string
  version: string
  staged: number
  dirty: boolean
  blocked: string | null
  branches: { name: string; current: boolean; occupied: boolean }[]
}

export type GitPatch =
  | { kind: 'text'; patch: string }
  | { kind: 'empty' | 'binary' | 'too-large' | 'unsupported' | 'conflict' | 'submodule' }

export interface GitCommitSummary {
  hash: string
  parents: string[]
  author: string
  authoredAt: string
  subject: string
}

export interface GitHistory {
  kind: GitStatus['kind']
  commits: GitCommitSummary[]
  refs: { name: string; hash: string; kind: 'branch' | 'remote' | 'tag' }[]
  nextCursor: string | null
}

export interface GitCommit extends GitCommitSummary {
  email: string
  message: string
  files: { path: string; status: string; additions: number | null; deletions: number | null }[]
  truncated: boolean
}

export interface FileEntry {
  name: string
  path: string
  kind: 'directory' | 'file' | 'other'
}

export interface FileList { entries: FileEntry[]; truncated: boolean }
export interface FileStatus { entries: { path: string; state: string }[]; truncated: boolean }
export type FileRead = { path: string; size: number } & (
  | { kind: 'text'; text: string; version: string }
  | { kind: 'image'; mimeType: string; data: string }
  | { kind: 'unsupported' }
  | { kind: 'too-large'; limit: number; unit: 'bytes' | 'lines' }
  /** A PDF or Office file's bytes (base64), from files.document. */
  | { kind: 'document'; data: string }
)
export interface FileSearch {
  results: { path: string; line?: number; text?: string }[]
  truncated: boolean
}

export interface TerminalView {
  id: string
  cols: number
  rows: number
  exit: { exitCode: number; signal?: number } | null
}

export interface TerminalSnapshot extends TerminalView {
  seq: number
  data: string
}
