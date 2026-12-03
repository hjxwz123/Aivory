import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { GitBranch, Minus, Plus, X } from '@/components/icons'
import { Button } from '@/components/ui/button'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Textarea } from '@/components/ui/textarea'
import { Input } from '@/components/ui/input'
import { AgentError } from '@/lib/desktop-agent'
import { workErrorMessage } from '../work-errors'
import { GitDiffView } from './git-diff-view'
import { workspaceCall, type GitArea, type GitCommit, type GitControl, type GitEntry, type GitHistory, type GitPatch, type GitStatus, type WorkspacePanelProps } from './workspace-api'

type Section = GitArea | 'conflict'

function filesIn(entries: GitEntry[], section: Section) {
  return entries.filter((entry) => {
    if (section === 'conflict') return entry.conflict
    if (entry.conflict) return false
    if (section === 'untracked') return entry.untracked
    if (entry.untracked) return false
    return (section === 'staged' ? entry.index : entry.worktree) !== '.'
  })
}

const sections: Section[] = ['conflict', 'staged', 'unstaged', 'untracked']
type Diff = { path: string; area: GitArea } | { path: string; hash: string; parentIndex: number }
type Write = { action: 'stage' | 'unstage'; path: string } | { action: 'commit'; message: string }
  | { action: 'switch-branch' | 'create-branch'; branch: string }

export default function GitPanel({ sessionId, revision, running, active = true }: WorkspacePanelProps & { running: boolean; active?: boolean }) {
  const { t, i18n } = useTranslation('work')
  const [mode, setMode] = useState<'changes' | 'history'>('changes')
  const [status, setStatus] = useState<GitStatus>()
  const [control, setControl] = useState<GitControl>()
  const [history, setHistory] = useState<GitHistory>()
  const [hash, setHash] = useState<string>()
  const [commit, setCommit] = useState<GitCommit>()
  const [parentIndex, setParentIndex] = useState(0)
  const [diff, setDiff] = useState<Diff>()
  const [patch, setPatch] = useState<GitPatch>()
  const [error, setError] = useState<unknown>()
  const [writeError, setWriteError] = useState<unknown>()
  const [diffError, setDiffError] = useState<unknown>()
  const [commitError, setCommitError] = useState<unknown>()
  const [busy, setBusy] = useState(false)
  const [refresh, setRefresh] = useState(0)
  const [message, setMessage] = useState('')
  const [newBranch, setNewBranch] = useState(false)
  const [branch, setBranch] = useState('')
  const diffContainer = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (active && diff) diffContainer.current?.scrollIntoView?.({ block: 'nearest' })
  }, [active, diff])

  useEffect(() => {
    if (!active) return
    let valid = true
    setError(undefined)
    if (mode === 'changes') {
      void Promise.all([
        workspaceCall<GitStatus>(sessionId, 'git.status'),
        workspaceCall<GitControl>(sessionId, 'git.control'),
      ]).then(([nextStatus, nextControl]) => {
        if (valid) { setStatus(nextStatus); setControl(nextControl) }
      }, (failure: unknown) => { if (valid) setError(failure) })
    } else {
      void workspaceCall<GitHistory>(sessionId, 'git.history').then(
        (next) => { if (valid) setHistory(next) },
        (failure: unknown) => { if (valid) setError(failure) },
      )
    }
    return () => { valid = false }
  }, [sessionId, active, mode, revision, refresh])

  useEffect(() => {
    if (!active || !hash) return
    let valid = true
    setCommitError(undefined)
    void workspaceCall<GitCommit>(sessionId, 'git.commit', { hash, parentIndex }).then(
      (next) => { if (valid) setCommit(next) },
      (failure: unknown) => { if (valid) setCommitError(failure) },
    )
    return () => { valid = false }
  }, [sessionId, active, hash, parentIndex, revision, refresh])

  useEffect(() => {
    if (!active || !diff) return
    let valid = true
    setDiffError(undefined)
    void workspaceCall<GitPatch>(sessionId, 'hash' in diff ? 'git.commitDiff' : 'git.diff', diff).then(
      (next) => { if (valid) setPatch(next) },
      (failure: unknown) => { if (valid) setDiffError(failure) },
    )
    return () => { valid = false }
  }, [sessionId, active, diff, revision, refresh])

  const blocked = running || busy || error != null || !control?.version || Boolean(control.blocked)
  const write = async (input: Write) => {
    if (!control || blocked) return
    setBusy(true)
    setWriteError(undefined)
    try {
      await workspaceCall(sessionId, 'git.write', { ...input, expected: control.version })
      if (input.action === 'commit') setMessage('')
      if (input.action === 'create-branch') { setNewBranch(false); setBranch('') }
    } catch (failure) {
      setWriteError(failure)
    } finally {
      setBusy(false)
      // Reconcile after both success and stale-state rejection.
      setRefresh((value) => value + 1)
    }
  }

  const selectMode = (next: typeof mode) => {
    setMode(next)
    setWriteError(undefined)
    setHash(undefined)
    setCommit(undefined)
    setDiff(undefined)
    setPatch(undefined)
  }
  const selectDiff = (next: Diff) => {
    setPatch(undefined)
    setDiffError(undefined)
    setDiff(next)
  }
  const selectCommit = (nextHash: string, parent = 0) => {
    setCommit(undefined)
    setCommitError(undefined)
    setDiff(undefined)
    setHash(nextHash)
    setParentIndex(parent)
  }
  const more = async () => {
    const cursor = history?.nextCursor
    if (!cursor || busy) return
    setBusy(true)
    try {
      const page = await workspaceCall<GitHistory>(sessionId, 'git.history', { cursor })
      setHistory((previous) => previous?.nextCursor === cursor
        ? { ...page, commits: [...previous.commits, ...page.commits] } : previous)
    } catch (failure) {
      setError(failure)
    } finally { setBusy(false) }
  }
  const kind = mode === 'changes' ? status?.kind : history?.kind

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-auto px-4 pb-4 pt-2 text-sm">
      <div className="flex gap-1" role="group" aria-label={t('workspace.gitView')}>
        {(['changes', 'history'] as const).map((item) => (
          <Button key={item} size="xs" variant="ghost" aria-pressed={mode === item}
            className="text-[var(--color-fg-muted)] aria-pressed:bg-[var(--color-bg-muted)] aria-pressed:text-[var(--color-fg)]" onClick={() => selectMode(item)}>
            {t(`workspace.${item}`)}
          </Button>
        ))}
      </div>
      {error != null && <p role="alert" className="text-xs text-[var(--color-danger)]">{workErrorMessage(t, error)}</p>}
      {writeError != null && <p role="alert" className="text-xs text-[var(--color-danger)]">{workErrorMessage(t, writeError)}</p>}
      {!kind && error == null && <p role="status">{t('workspace.loading')}</p>}
      {kind && kind !== 'repository' && <p>{t(`workspace.git.${kind}`)}</p>}
      {mode === 'changes' && status?.kind === 'repository' && (
        <>
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <GitBranch size={15} aria-hidden />
            <Select value={status.branch ?? ''} disabled={blocked || control?.dirty || Boolean(control?.scope)}
              onValueChange={(branch) => void write({ action: 'switch-branch', branch })}>
              <SelectTrigger aria-label={t('workspace.git.branch')} className="h-8 w-auto max-w-[60%] px-2 text-xs">
                <SelectValue placeholder={t('workspace.git.detached')}>{status.branch || t('workspace.git.detached')}</SelectValue>
              </SelectTrigger>
              <SelectContent>
                {control?.branches.map((item) => <SelectItem key={item.name} value={item.name} disabled={item.occupied}>{item.name}</SelectItem>)}
              </SelectContent>
            </Select>
            {status.upstream && <span title={status.upstream} className="text-xs tabular-nums text-[var(--color-fg-muted)]">{t('workspace.git.divergence', { ahead: status.ahead ?? 0, behind: status.behind ?? 0 })}</span>}
            <Button size="xs" variant="ghost" disabled={blocked || !control?.head} onClick={() => setNewBranch(!newBranch)}>{t('workspace.git.newBranch')}</Button>
          </div>
          {newBranch && <form className="flex gap-2" onSubmit={(event) => { event.preventDefault(); void write({ action: 'create-branch', branch: branch.trim() }) }}>
            <Input autoFocus aria-label={t('workspace.git.branchName')} placeholder={t('workspace.git.branchName')} value={branch} maxLength={256} onChange={(event) => setBranch(event.target.value)}
              wrapperClassName="h-8 flex-1" className="text-[13px]" />
            <Button size="sm" type="submit" disabled={blocked || !branch.trim()}>{t('workspace.git.createBranch')}</Button>
          </form>}
          {running && <p role="status" className="text-xs text-[var(--color-fg-muted)]">{t('errors.agent_busy')}</p>}
          {control?.blocked && <p role="status" className="text-xs text-[var(--color-fg-muted)]">{workErrorMessage(t, new AgentError(control.blocked, ''))}</p>}
          {status.truncated && <p>{t('workspace.truncated')}</p>}
          {!status.entries.length && <p className="text-xs text-[var(--color-fg-muted)]">{t('workspace.git.clean')}</p>}
          {sections.map((section) => {
            const entries = filesIn(status.entries, section)
            if (!entries.length) return null
            return (
              <section key={section}>
                <h3 className="mb-1 text-xs font-medium text-[var(--color-fg-muted)]">{t(`workspace.git.${section}`)} · {entries.length}</h3>
                <ul>{entries.map((entry) => (
                  <li className="flex items-center gap-1" key={entry.path}>
                    <button type="button" className="interactive min-w-0 flex-1 truncate rounded-[8px] px-2 py-1.5 text-left text-[13px] hover:bg-[var(--color-bg-muted)] aria-pressed:bg-[var(--color-bg-muted)]" title={entry.path}
                      aria-pressed={diff?.path === entry.path && 'area' in diff && diff.area === (section === 'conflict' ? 'unstaged' : section)}
                      onClick={() => selectDiff({ path: entry.path, area: section === 'conflict' ? 'unstaged' : section })}>
                      {entry.originalPath && `${entry.originalPath} → `}{entry.path}
                    </button>
                    {section !== 'conflict' && !entry.submodule && <Button size="xs" variant="ghost" disabled={blocked}
                      aria-label={t(section === 'staged' ? 'workspace.git.unstageFile' : 'workspace.git.stageFile', { path: entry.path })}
                      onClick={() => void write({ action: section === 'staged' ? 'unstage' : 'stage', path: entry.path })}>
                      {section === 'staged' ? <Minus size={14} /> : <Plus size={14} />}
                    </Button>}
                  </li>
                ))}</ul>
              </section>
            )
          })}
          <form className="flex flex-col items-end gap-2" onSubmit={(event) => { event.preventDefault(); void write({ action: 'commit', message }) }}>
            <Textarea value={message} onChange={(event) => setMessage(event.target.value)} maxLength={8192}
              rows={2} aria-label={t('workspace.git.message')} placeholder={t('workspace.git.message')}
              className="min-h-16 p-2 text-xs" />
            {control?.scope && <p className="self-start text-xs text-[var(--color-fg-muted)]">{t('workspace.git.root_required')}</p>}
            <Button size="sm" type="submit" disabled={blocked || !control?.staged || Boolean(control.scope) || !message.trim()}>{t('workspace.git.commit')}</Button>
          </form>
        </>
      )}
      {mode === 'history' && history?.kind === 'repository' && (
        <>
          {!history.commits.length && <p>{t('workspace.git.noHistory')}</p>}
          <ul className="max-h-60 overflow-auto">
            {history.commits.map((item) => (
              <li key={item.hash}>
                <button type="button" aria-pressed={hash === item.hash} onClick={() => { if (hash !== item.hash) selectCommit(item.hash) }}
                  className="interactive flex w-full min-w-0 flex-col rounded-[8px] px-2 py-1.5 text-left hover:bg-[var(--color-bg-muted)] aria-pressed:bg-[var(--color-bg-muted)]">
                  <span className="w-full truncate text-xs font-medium">{item.subject || item.hash.slice(0, 8)}</span>
                  <span className="w-full truncate text-xs text-[var(--color-fg-muted)]">{item.hash.slice(0, 8)} · {item.author} · {new Date(item.authoredAt).toLocaleDateString(i18n.language)}
                    {history.refs.filter((ref) => ref.hash === item.hash).map((ref) => ` · ${ref.name}`)}
                  </span>
                </button>
              </li>
            ))}
          </ul>
          {history.nextCursor && <Button size="xs" variant="ghost" disabled={busy} className="self-start" onClick={() => void more()}>{t('workspace.git.more')}</Button>}
          {hash && <section className="min-w-0 space-y-2">
            <div className="flex items-center gap-2">
              <span className="flex-1 truncate font-mono text-xs" title={hash}>{hash.slice(0, 12)}</span>
              {commit && commit.parents.length > 1 && <Select value={String(parentIndex)} onValueChange={(index) => selectCommit(hash, Number(index))}>
                <SelectTrigger aria-label={t('workspace.git.parent')} className="h-7 w-auto px-2 text-xs"><SelectValue /></SelectTrigger>
                <SelectContent>{commit.parents.map((parent, index) => <SelectItem key={parent} value={String(index)}>{parent.slice(0, 8)}</SelectItem>)}</SelectContent>
              </Select>}
              <Button size="xs" variant="ghost" aria-label={t('workspace.closePreview')} onClick={() => { setHash(undefined); setCommit(undefined); setDiff(undefined) }}><X size={13} /></Button>
            </div>
            {commitError != null && <p role="alert">{workErrorMessage(t, commitError)}</p>}
            {!commit && commitError == null && <p role="status">{t('workspace.loading')}</p>}
            {commit && <>
              <p className="text-xs text-[var(--color-fg-muted)]">{commit.author} &lt;{commit.email}&gt; · {new Date(commit.authoredAt).toLocaleString(i18n.language)}</p>
              <p className="my-2 whitespace-pre-wrap break-words text-xs">{commit.message}</p>
              {commit.files.map((file) => (
                <button type="button" key={file.path} title={file.path} onClick={() => selectDiff({ path: file.path, hash, parentIndex })}
                  className="interactive flex w-full items-center gap-2 rounded-[8px] px-2 py-1.5 text-left text-[13px] hover:bg-[var(--color-bg-muted)]">
                  <span>{file.status}</span><span className="flex-1 truncate">{file.path}</span>
                  {file.additions !== null && <span>+{file.additions} −{file.deletions}</span>}
                </button>
              ))}
              {commit.truncated && <p>{t('workspace.truncated')}</p>}
            </>}
          </section>}
        </>
      )}
      {diff && <div ref={diffContainer}>
        {diffError != null && <p role="alert">{workErrorMessage(t, diffError)}</p>}
        {patch ? <GitDiffView key={diff.path} path={diff.path} value={patch} onClose={() => setDiff(undefined)} />
          : diffError == null && <p role="status">{t('workspace.loading')}</p>}
      </div>}
    </div>
  )
}
