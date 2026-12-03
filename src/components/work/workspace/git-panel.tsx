import { useEffect, useId, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ArrowLeft, Check, CheckCheck, ChevronDown, GitBranch, History, Loader2, Minus, Plus } from '@/components/icons'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { AgentError } from '@/lib/desktop-agent'
import { fileIconFor } from '@/lib/file-icon'
import { cn } from '@/lib/utils'
import { workErrorMessage } from '../work-errors'
import { relativeTime } from '../work-format'
import { WorkEmptyState, WorkGitLetter, WorkIconButton, WorkNotice, WorkPathLabel, WorkSectionLabel, WorkSegmented } from '../work-ui'
import { DiffStat, GitDiffView } from './git-diff-view'
import { workspaceCall, type GitArea, type GitCommit, type GitControl, type GitEntry, type GitHistory, type GitPatch, type GitStatus, type WorkspacePanelProps } from './workspace-api'

type Section = GitArea | 'conflict'
const SECTIONS: Section[] = ['conflict', 'staged', 'unstaged', 'untracked']

function filesIn(entries: GitEntry[], section: Section) {
  return entries.filter((entry) => {
    if (section === 'conflict') return entry.conflict
    if (entry.conflict) return false
    if (section === 'untracked') return entry.untracked
    if (entry.untracked) return false
    return (section === 'staged' ? entry.index : entry.worktree) !== '.'
  })
}

function letterFor(entry: GitEntry, section: Section) {
  if (section === 'conflict') return 'U'
  if (section === 'untracked') return '?'
  return section === 'staged' ? entry.index : entry.worktree
}

type Detail =
  | { kind: 'diff'; path: string; area: GitArea }
  | { kind: 'commit'; hash: string; parentIndex: number }
  | { kind: 'commitDiff'; hash: string; parentIndex: number; path: string }

type Write =
  | { action: 'stage' | 'unstage'; path: string }
  | { action: 'stage-all' | 'unstage-all' }
  | { action: 'commit'; message: string }
  | { action: 'switch-branch'; branch: string }
  | { action: 'create-branch'; branch: string; checkout: boolean }

export default function GitPanel({ sessionId, revision, running, active = true }: WorkspacePanelProps & { running: boolean; active?: boolean }) {
  const { t, i18n } = useTranslation('work')
  const [mode, setMode] = useState<'changes' | 'history'>('changes')
  const [status, setStatus] = useState<GitStatus>()
  const [control, setControl] = useState<GitControl>()
  const [history, setHistory] = useState<GitHistory>()
  const [detail, setDetail] = useState<Detail>()
  const [commit, setCommit] = useState<GitCommit>()
  const [patch, setPatch] = useState<GitPatch>()
  const [error, setError] = useState<unknown>()
  const [writeError, setWriteError] = useState<unknown>()
  const [detailError, setDetailError] = useState<unknown>()
  const [busy, setBusy] = useState(false)
  const [refresh, setRefresh] = useState(0)
  const [message, setMessage] = useState('')
  const [creating, setCreating] = useState(false)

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

  const commitHash = detail && detail.kind !== 'diff' ? detail.hash : undefined
  const commitParent = detail && detail.kind !== 'diff' ? detail.parentIndex : 0
  useEffect(() => {
    if (!active || !commitHash) return
    let valid = true
    setDetailError(undefined)
    void workspaceCall<GitCommit>(sessionId, 'git.commit', { hash: commitHash, parentIndex: commitParent }).then(
      (next) => { if (valid) setCommit(next) },
      (failure: unknown) => { if (valid) setDetailError(failure) },
    )
    return () => { valid = false }
  }, [sessionId, active, commitHash, commitParent, revision, refresh])

  const diffKey = detail?.kind === 'diff' ? `${detail.area}:${detail.path}` : detail?.kind === 'commitDiff' ? `${detail.hash}:${detail.parentIndex}:${detail.path}` : ''
  useEffect(() => {
    if (!active || !detail || detail.kind === 'commit') return
    let valid = true
    setDetailError(undefined)
    const request = detail.kind === 'diff'
      ? workspaceCall<GitPatch>(sessionId, 'git.diff', { path: detail.path, area: detail.area })
      : workspaceCall<GitPatch>(sessionId, 'git.commitDiff', { hash: detail.hash, path: detail.path, parentIndex: detail.parentIndex })
    void request.then(
      (next) => { if (valid) setPatch(next) },
      (failure: unknown) => { if (valid) setDetailError(failure) },
    )
    return () => { valid = false }
    // diffKey captures the parts of `detail` that matter.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionId, active, diffKey, revision, refresh])

  const blocked = running || busy || error != null || !control?.version || Boolean(control.blocked)
  const write = async (input: Write) => {
    if (!control || blocked) return
    setBusy(true)
    setWriteError(undefined)
    try {
      await workspaceCall(sessionId, 'git.write', { ...input, expected: control.version })
      if (input.action === 'commit') setMessage('')
      if (input.action === 'create-branch') setCreating(false)
    } catch (failure) {
      setWriteError(failure)
    } finally {
      setBusy(false)
      // Reconcile after both success and stale-state rejection.
      setRefresh((value) => value + 1)
    }
  }

  const open = (next: Detail | undefined) => {
    setPatch(undefined)
    setDetailError(undefined)
    if (!next || next.kind === 'commit') setCommit((current) => next && current?.hash === next.hash ? current : undefined)
    setDetail(next)
  }
  const selectMode = (next: typeof mode) => {
    setMode(next)
    setWriteError(undefined)
    open(undefined)
  }
  const more = async () => {
    const cursor = history?.nextCursor
    if (!cursor || busy) return
    setBusy(true)
    try {
      const page = await workspaceCall<GitHistory>(sessionId, 'git.history', { cursor })
      setHistory((previous) => previous?.nextCursor === cursor ? { ...page, commits: [...previous.commits, ...page.commits] } : previous)
    } catch (failure) {
      setError(failure)
    } finally { setBusy(false) }
  }

  // ---- Drill-in views -------------------------------------------------------------

  if (detail?.kind === 'diff' || detail?.kind === 'commitDiff') {
    const entry = detail.kind === 'diff' ? status?.kind === 'repository' ? status.entries.find((item) => item.path === detail.path) : undefined : undefined
    const back = () => open(detail.kind === 'commitDiff' ? { kind: 'commit', hash: detail.hash, parentIndex: detail.parentIndex } : undefined)
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        {detailError != null && <WorkNotice tone="danger" className="mx-3 mb-2">{workErrorMessage(t, detailError)}</WorkNotice>}
        {writeError != null && <WorkNotice tone="danger" className="mx-3 mb-2">{workErrorMessage(t, writeError)}</WorkNotice>}
        {patch ? (
          <GitDiffView key={diffKey} path={detail.path} value={patch}
            leading={<WorkIconButton size="sm" label={t('workspace.back')} onClick={back}><ArrowLeft size={15} aria-hidden /></WorkIconButton>}
            actions={detail.kind === 'diff' && entry && !entry.conflict && !entry.submodule ? (
              <Button size="xs" variant="secondary" disabled={blocked} className="ml-1"
                onClick={() => void write({ action: detail.area === 'staged' ? 'unstage' : 'stage', path: detail.path })}>
                {t(detail.area === 'staged' ? 'workspace.git.unstage' : 'workspace.git.stage')}
              </Button>
            ) : null} />
        ) : detailError == null ? <Loading /> : (
          <div className="px-3"><Button size="xs" variant="ghost" leadingIcon={<ArrowLeft size={13} aria-hidden />} onClick={back}>{t('workspace.back')}</Button></div>
        )}
      </div>
    )
  }

  if (detail?.kind === 'commit') {
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        <div className="flex min-h-10 shrink-0 items-center gap-1.5 px-3 pb-1">
          <WorkIconButton size="sm" label={t('workspace.back')} onClick={() => open(undefined)}><ArrowLeft size={15} aria-hidden /></WorkIconButton>
          <code className="rounded-[6px] bg-[var(--color-bg-muted)] px-1.5 py-0.5 font-mono text-[11.5px] text-[var(--color-fg-muted)]" title={detail.hash}>{detail.hash.slice(0, 10)}</code>
          <span className="flex-1" />
          {commit && commit.parents.length > 1 && (
            <Select value={String(detail.parentIndex)} onValueChange={(index) => open({ kind: 'commit', hash: detail.hash, parentIndex: Number(index) })}>
              <SelectTrigger aria-label={t('workspace.git.parent')} className="h-7 w-auto gap-1 px-2 text-[12px]"><SelectValue /></SelectTrigger>
              <SelectContent>{commit.parents.map((parent, index) => <SelectItem key={parent} value={String(index)}>{t('workspace.git.parentOption', { hash: parent.slice(0, 8) })}</SelectItem>)}</SelectContent>
            </Select>
          )}
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-3 pb-3">
          {detailError != null && <WorkNotice tone="danger">{workErrorMessage(t, detailError)}</WorkNotice>}
          {!commit && detailError == null && <Loading />}
          {commit && <>
            <div className="rounded-[14px] bg-[var(--color-surface)] px-3.5 py-3 shadow-[var(--shadow-xs)]">
              <p className="break-words text-[14px] font-medium leading-snug text-[var(--color-fg)]">{commit.subject || commit.hash.slice(0, 8)}</p>
              {commit.message.trim().includes('\n') && (
                <p className="mt-2 whitespace-pre-wrap break-words text-[12.5px] leading-relaxed text-[var(--color-fg-muted)]">
                  {commit.message.trim().split('\n').slice(1).join('\n').trim()}
                </p>
              )}
              <p className="mt-2.5 flex flex-wrap items-center gap-x-1.5 text-[12px] text-[var(--color-fg-subtle)]">
                <span className="inline-flex size-5 items-center justify-center rounded-full bg-[var(--color-accent-soft)] text-[10.5px] font-semibold uppercase text-[var(--color-accent)]">{commit.author.slice(0, 1)}</span>
                <span className="text-[var(--color-fg-muted)]">{commit.author}</span>
                <span aria-hidden>·</span>
                <time dateTime={commit.authoredAt} title={new Date(commit.authoredAt).toLocaleString(i18n.language)}>{relativeTime(commit.authoredAt, i18n.language)}</time>
              </p>
            </div>
            <WorkSectionLabel>{t('workspace.git.filesChanged', { count: commit.files.length })}</WorkSectionLabel>
            <ul className="flex flex-col gap-px">
              {commit.files.map((file) => {
                const Icon = fileIconFor(file.path.split('/').pop() ?? file.path)
                return (
                  <li key={file.path}>
                    <button type="button" onClick={() => open({ kind: 'commitDiff', hash: detail.hash, parentIndex: detail.parentIndex, path: file.path })}
                      className="interactive flex w-full min-w-0 items-center gap-2 rounded-[9px] px-2 py-1.5 text-left hover:bg-[var(--color-bg-muted)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)]">
                      <Icon size={14} aria-hidden className="shrink-0 text-[var(--color-fg-subtle)]" />
                      <WorkPathLabel path={file.path} />
                      {file.additions !== null && <DiffStat added={file.additions} removed={file.deletions ?? 0} />}
                      <WorkGitLetter letter={file.status.slice(0, 1)} />
                    </button>
                  </li>
                )
              })}
            </ul>
            {commit.truncated && <p className="px-2 pt-2 text-[12px] text-[var(--color-fg-subtle)]">{t('workspace.truncated')}</p>}
          </>}
        </div>
      </div>
    )
  }

  // ---- Lists ----------------------------------------------------------------------

  const kind = mode === 'changes' ? status?.kind : history?.kind
  const repo = mode === 'changes' && status?.kind === 'repository' ? status : undefined
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex min-h-10 shrink-0 items-center gap-1 px-3 pb-1.5">
        {repo ? (
          <BranchMenu status={repo} control={control} disabled={blocked}
            onSwitch={(branch) => void write({ action: 'switch-branch', branch })} onCreate={() => setCreating(true)} />
        ) : <span className="flex-1" />}
        {repo?.upstream && (
          <span title={repo.upstream} className="shrink-0 rounded-[7px] bg-[var(--color-bg-muted)] px-1.5 py-0.5 font-mono text-[11px] tabular-nums text-[var(--color-fg-muted)]">
            ↑{repo.ahead ?? 0} ↓{repo.behind ?? 0}
          </span>
        )}
        <span className="flex-1" />
        <WorkSegmented label={t('workspace.gitView')} value={mode} onChange={selectMode}
          options={[{ value: 'changes', label: t('workspace.changes') }, { value: 'history', label: t('workspace.history') }]} />
      </div>

      {creating && repo && control && (
        <CreateBranch disabled={blocked} canCheckout={!control.dirty && !control.scope}
          onCancel={() => setCreating(false)} onCreate={(branch, checkout) => void write({ action: 'create-branch', branch, checkout })} />
      )}

      <div className="flex flex-col gap-2 px-3 empty:hidden">
        {error != null && <WorkNotice tone="danger">{workErrorMessage(t, error)}</WorkNotice>}
        {writeError != null && <WorkNotice tone="danger">{workErrorMessage(t, writeError)}</WorkNotice>}
        {repo && running && <WorkNotice>{t('errors.agent_busy')}</WorkNotice>}
        {repo && control?.blocked && <WorkNotice tone="warning">{workErrorMessage(t, new AgentError(control.blocked, ''))}</WorkNotice>}
      </div>

      {!kind && error == null && <Loading />}
      {kind === 'not-repository' && <WorkEmptyState icon={GitBranch} title={t('workspace.git.not-repository')} description={t('workspace.git.notRepositoryHint')} />}
      {kind === 'unavailable' && <WorkEmptyState icon={GitBranch} title={t('workspace.git.unavailable')} description={t('workspace.git.unavailableHint')} />}

      {repo && (
        <>
          <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-1.5 pb-2 pt-1">
            {repo.entries.length === 0 ? (
              <WorkEmptyState icon={CheckCheck} title={t('workspace.git.clean')} description={t('workspace.git.cleanHint')} />
            ) : SECTIONS.map((section) => {
              const entries = filesIn(repo.entries, section)
              if (!entries.length) return null
              const hasUnstaged = filesIn(repo.entries, 'unstaged').length > 0
              const bulk = section === 'staged' ? 'unstage-all' : section === 'unstaged' || (section === 'untracked' && !hasUnstaged) ? 'stage-all' : null
              return (
                <section key={section} className="mb-1.5" aria-label={t(`workspace.git.${section}`)}>
                  <WorkSectionLabel actions={bulk ? (
                    <button type="button" disabled={blocked} onClick={() => void write({ action: bulk })}
                      className="interactive rounded-[6px] px-1.5 py-0.5 text-[11.5px] font-medium text-[var(--color-fg-muted)] hover:bg-[var(--color-bg-muted)] hover:text-[var(--color-fg)] disabled:pointer-events-none disabled:opacity-40">
                      {t(bulk === 'stage-all' ? 'workspace.git.stageAll' : 'workspace.git.unstageAll')}
                    </button>
                  ) : null}>
                    {t(`workspace.git.${section}`)} <span className="tabular-nums text-[var(--color-fg-faint)]">{entries.length}</span>
                  </WorkSectionLabel>
                  <ul className="flex flex-col gap-px">
                    {entries.map((entry) => {
                      const area: GitArea = section === 'conflict' ? 'unstaged' : section
                      const Icon = fileIconFor(entry.path.split('/').pop() ?? entry.path)
                      return (
                        <li key={entry.path} className="group/row flex min-w-0 items-center rounded-[9px] pr-1 hover:bg-[var(--color-bg-muted)]">
                          <button type="button" onClick={() => open({ kind: 'diff', path: entry.path, area })}
                            className="flex min-w-0 flex-1 items-center gap-2 rounded-[9px] py-1.5 pl-2 pr-1 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)]">
                            <Icon size={14} aria-hidden className="shrink-0 text-[var(--color-fg-subtle)]" />
                            <WorkPathLabel path={entry.path} />
                          </button>
                          {section !== 'conflict' && !entry.submodule && (
                            <WorkIconButton size="sm" tooltip={false} disabled={blocked}
                              className="size-6 opacity-0 focus-visible:opacity-100 group-hover/row:opacity-100 max-lg:opacity-100"
                              label={t(section === 'staged' ? 'workspace.git.unstageFile' : 'workspace.git.stageFile', { path: entry.path })}
                              onClick={() => void write({ action: section === 'staged' ? 'unstage' : 'stage', path: entry.path })}>
                              {section === 'staged' ? <Minus size={13} aria-hidden /> : <Plus size={13} aria-hidden />}
                            </WorkIconButton>
                          )}
                          <WorkGitLetter letter={letterFor(entry, section)} title={entry.originalPath ? `${entry.originalPath} → ${entry.path}` : undefined} />
                        </li>
                      )
                    })}
                  </ul>
                </section>
              )
            })}
            {repo.truncated && <p className="px-2 py-1 text-[12px] text-[var(--color-fg-subtle)]">{t('workspace.truncated')}</p>}
          </div>
          <CommitBox message={message} onMessage={setMessage} staged={control?.staged ?? 0}
            scopeLocked={Boolean(control?.scope)} disabled={blocked} busy={busy}
            onCommit={() => void write({ action: 'commit', message })} />
        </>
      )}

      {mode === 'history' && history?.kind === 'repository' && (
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-1.5 pb-3 pt-1">
          {!history.commits.length ? <WorkEmptyState icon={History} title={t('workspace.git.noHistory')} /> : (
            <ul className="flex flex-col gap-px">
              {history.commits.map((item) => {
                const refs = history.refs.filter((ref) => ref.hash === item.hash)
                return (
                  <li key={item.hash}>
                    <button type="button" onClick={() => open({ kind: 'commit', hash: item.hash, parentIndex: 0 })}
                      className="interactive flex w-full min-w-0 flex-col gap-1 rounded-[10px] px-2.5 py-2 text-left hover:bg-[var(--color-bg-muted)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)]">
                      <span className="w-full truncate text-[13px] text-[var(--color-fg)]">{item.subject || item.hash.slice(0, 8)}</span>
                      <span className="flex w-full min-w-0 items-center gap-1.5 text-[11.5px] text-[var(--color-fg-subtle)]">
                        <code className="shrink-0 rounded-[5px] bg-[var(--color-bg-muted)] px-1 font-mono text-[11px]">{item.hash.slice(0, 7)}</code>
                        <span className="min-w-0 truncate">{item.author}</span>
                        <span aria-hidden>·</span>
                        <time className="shrink-0" dateTime={item.authoredAt}>{relativeTime(item.authoredAt, i18n.language)}</time>
                        {refs.slice(0, 3).map((ref) => (
                          <span key={`${ref.kind}:${ref.name}`} className={cn('max-w-[8rem] shrink-0 truncate rounded-full px-1.5 text-[10.5px] font-medium',
                            ref.kind === 'branch' ? 'bg-[var(--color-accent-soft)] text-[var(--color-accent)]' : 'bg-[var(--color-bg-muted)] text-[var(--color-fg-muted)]')}>
                            {ref.name}
                          </span>
                        ))}
                      </span>
                    </button>
                  </li>
                )
              })}
            </ul>
          )}
          {history.nextCursor && (
            <div className="flex justify-center pt-2">
              <Button size="xs" variant="ghost" loading={busy} onClick={() => void more()}>{t('workspace.git.more')}</Button>
            </div>
          )}
        </div>
      )}
    </div>
  )
}

function Loading() {
  const { t } = useTranslation('work')
  return (
    <div role="status" className="flex flex-1 items-center justify-center gap-2 py-10 text-[12.5px] text-[var(--color-fg-muted)]">
      <Loader2 size={14} aria-hidden className="animate-spin" />{t('workspace.loading')}
    </div>
  )
}

function BranchMenu({ status, control, disabled, onSwitch, onCreate }: {
  status: Extract<GitStatus, { kind: 'repository' }>
  control?: GitControl
  disabled: boolean
  onSwitch: (branch: string) => void
  onCreate: () => void
}) {
  const { t } = useTranslation('work')
  const switchLocked = disabled || Boolean(control?.dirty) || Boolean(control?.scope)
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button type="button" aria-label={t('workspace.git.branch')}
          className="interactive inline-flex h-8 min-w-0 max-w-[55%] items-center gap-1.5 rounded-[9px] px-2 text-[13px] font-medium text-[var(--color-fg)] hover:bg-[var(--color-bg-muted)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)] data-[state=open]:bg-[var(--color-bg-muted)]">
          <GitBranch size={14} aria-hidden className="shrink-0 text-[var(--color-fg-muted)]" />
          <span className="min-w-0 truncate">{status.branch || t('workspace.git.detached')}</span>
          <ChevronDown size={12} aria-hidden className="shrink-0 text-[var(--color-fg-subtle)]" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="min-w-[15rem] max-w-[20rem]">
        <DropdownMenuLabel>{t('workspace.git.switchBranch')}</DropdownMenuLabel>
        {control?.dirty && <p className="px-2.5 pb-1.5 text-[12px] leading-snug text-[var(--color-fg-subtle)]">{t('errors.dirty_worktree')}</p>}
        <div className="max-h-60 overflow-y-auto">
          {(control?.branches ?? []).map((branch) => (
            <DropdownMenuItem key={branch.name} disabled={branch.current || branch.occupied || switchLocked} onSelect={() => onSwitch(branch.name)}>
              <span className="inline-flex size-4 shrink-0 items-center justify-center">{branch.current ? <Check size={14} aria-hidden /> : null}</span>
              <span className="min-w-0 truncate">{branch.name}</span>
            </DropdownMenuItem>
          ))}
        </div>
        <DropdownMenuSeparator />
        <DropdownMenuItem disabled={disabled || !control?.head} onSelect={onCreate}>
          <Plus size={14} aria-hidden />{t('workspace.git.newBranch')}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

function CreateBranch({ disabled, canCheckout, onCancel, onCreate }: {
  disabled: boolean
  canCheckout: boolean
  onCancel: () => void
  onCreate: (branch: string, checkout: boolean) => void
}) {
  const { t } = useTranslation('work')
  const [name, setName] = useState('')
  const [checkout, setCheckout] = useState(canCheckout)
  const input = useRef<HTMLInputElement>(null)
  useEffect(() => { input.current?.focus() }, [])
  return (
    <form className="mx-3 mb-2 rounded-[14px] bg-[var(--color-surface)] p-2 shadow-[var(--shadow-xs)]"
      onSubmit={(event) => { event.preventDefault(); if (name.trim()) onCreate(name.trim(), checkout && canCheckout) }}
      onKeyDown={(event) => { if (event.key === 'Escape') { event.stopPropagation(); onCancel() } }}>
      <div className="flex items-center gap-2 px-1">
        <GitBranch size={14} aria-hidden className="shrink-0 text-[var(--color-fg-subtle)]" />
        <input ref={input} value={name} maxLength={256} onChange={(event) => setName(event.target.value)}
          aria-label={t('workspace.git.branchName')} placeholder={t('workspace.git.branchName')}
          className="h-7 min-w-0 flex-1 bg-transparent text-[13px] text-[var(--color-fg)] outline-none placeholder:text-[var(--color-fg-faint)]" />
      </div>
      <div className="mt-1.5 flex items-center gap-2 pl-1">
        <label className={cn('inline-flex min-w-0 flex-1 items-center gap-1.5 text-[12px] text-[var(--color-fg-muted)]', !canCheckout && 'opacity-50')}>
          <Checkbox checked={checkout && canCheckout} disabled={!canCheckout} onChange={(event) => setCheckout(event.target.checked)} />
          <span className="truncate">{t('workspace.git.checkoutNew')}</span>
        </label>
        <Button type="button" size="xs" variant="ghost" onClick={onCancel}>{t('settings.cancel')}</Button>
        <Button type="submit" size="xs" disabled={disabled || !name.trim()}>{t('workspace.git.createBranch')}</Button>
      </div>
    </form>
  )
}

function CommitBox({ message, onMessage, staged, scopeLocked, disabled, busy, onCommit }: {
  message: string
  onMessage: (value: string) => void
  staged: number
  scopeLocked: boolean
  disabled: boolean
  busy: boolean
  onCommit: () => void
}) {
  const { t } = useTranslation('work')
  const ready = !disabled && staged > 0 && !scopeLocked && Boolean(message.trim())
  const hint = scopeLocked ? t('workspace.git.root_required') : staged ? t('workspace.git.stagedCount', { count: staged }) : t('workspace.git.nothingStaged')
  const area = useId()
  return (
    <form className="mx-2 mb-2 shrink-0 rounded-[14px] bg-[var(--color-surface)] p-2 shadow-[var(--shadow-xs)] transition-shadow focus-within:shadow-[var(--shadow-sm)]"
      onSubmit={(event) => { event.preventDefault(); if (ready) onCommit() }}>
      <label htmlFor={area} className="sr-only">{t('workspace.git.message')}</label>
      <textarea id={area} value={message} rows={2} maxLength={8192} placeholder={t('workspace.git.messagePlaceholder')}
        onChange={(event) => onMessage(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
            event.preventDefault()
            if (ready) onCommit()
          }
        }}
        className="block max-h-40 min-h-[2.75rem] w-full resize-none bg-transparent px-1.5 py-1 text-[13px] leading-relaxed text-[var(--color-fg)] outline-none placeholder:text-[var(--color-fg-faint)] [field-sizing:content]" />
      <div className="mt-1 flex items-center gap-2 pl-1.5">
        <span className="min-w-0 flex-1 truncate text-[11.5px] text-[var(--color-fg-subtle)]" title={hint}>{hint}</span>
        <Button type="submit" size="xs" disabled={!ready} loading={busy} leadingIcon={<Check size={13} aria-hidden />}>{t('workspace.git.commit')}</Button>
      </div>
    </form>
  )
}
