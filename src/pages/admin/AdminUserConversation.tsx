/**
 * AdminUserConversation — read-only thread view of one conversation belonging
 * to a target user, for support / abuse triage (§8.1).
 *
 * Re-uses the chat surface's <Markdown>, <ReasoningTrace>, and <CitationList>
 * primitives so the rendering matches what the user actually sees — important
 * for triage, where "this looks different here than over there" wastes time.
 *
 * Read-only: no edit / regenerate / fork actions surfaced; the admin scope is
 * intentionally limited to inspection. Style follows the rest of /admin.
 */
import { Fragment, useEffect, useMemo, useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { useTranslation } from 'react-i18next'
import { FileText, HardDrive, RefreshCw, Trash2, ExternalLink, ChevronDown } from '@/components/icons'
import { Button } from '@/components/ui/button'
import { AdminDetailHeader } from '@/components/admin/admin-detail-header'
import { AdminTable } from '@/components/admin/AdminTable'
import { adminApi, ApiError } from '@/api'
import type { ApiAdminConversationContext, ApiConversation, ApiTurnRetrieval, ApiUser, SandboxUnavailableReason } from '@/api/types'
import type { Message } from '@/types/chat'
import { Badge } from '@/components/ui/badge'
import { toast } from '@/hooks/use-toast'
import { MessageRow } from '@/components/chat/message-row'
import { SourcesPanel } from '@/components/chat/sources-panel'
import { useModels } from '@/store/models'
import { toLocalMessage } from '@/store/conversations'
import { cn } from '@/lib/utils'
import { citationMarkersInText } from '@/lib/citations'
import { PanelFallback } from '@/components/ui/panel-fallback'
import { AdminPageHeader } from '@/components/admin/admin-page-header'
import { ConversationContextPanel, TurnRetrieval } from '@/components/admin/conversation-context'

function formatStamp(unixMs: number): string {
  if (!unixMs) return ''
  try {
    return new Date(unixMs).toLocaleString()
  } catch {
    return String(unixMs)
  }
}

export default function AdminUserConversation() {
  const { t, i18n } = useTranslation('admin')
  const { id = '', cid = '' } = useParams<{ id: string; cid: string }>()
  const [conv, setConv] = useState<ApiConversation | null>(null)
  // The FULL message tree (all branches) + which leaf is shown. Branch switching
  // is local: the admin walks branches for triage without touching the user's
  // stored active leaf.
  const [tree, setTree] = useState<Message[]>([])
  const [activeLeaf, setActiveLeaf] = useState('')
  const [users, setUsers] = useState<ApiUser[]>([])
  // What answers drew on besides the messages: the conversation's project,
  // knowledge bases and files, and each answer's retrieved passages.
  const [context, setContext] = useState<ApiAdminConversationContext | null>(null)
  const [retrievals, setRetrievals] = useState<Record<string, ApiTurnRetrieval>>({})
  const [loading, setLoading] = useState(true)
  const messages = useMemo(() => buildBranchPath(tree, activeLeaf), [tree, activeLeaf])
  // MessageRow resolves the assistant's model name/icon from the shared models
  // store (the same source the chat surface uses). Hydrate it for deep-links.
  const getModelById = useModels((s) => s.getById)
  const modelsLoaded = useModels((s) => s.loaded)
  const loadModels = useModels((s) => s.load)
  useEffect(() => {
    if (!modelsLoaded) void loadModels()
  }, [modelsLoaded, loadModels])

  useEffect(() => {
    let cancelled = false
    async function load() {
      setLoading(true)
      try {
        const [c, msgs, us, ctx] = await Promise.all([
          adminApi.conversation(cid),
          // Pull the whole tree so every branch is inspectable, not just the
          // user's current active path.
          adminApi.conversationMessages(cid, 'tree'),
          adminApi.users('', 200, 0).then((r) => r.users).catch(() => [] as ApiUser[]),
          adminApi.conversationContext(cid).catch(() => null),
        ])
        if (cancelled) return
        setConv(c)
        setTree(msgs.map(toLocalMessage))
        setContext(ctx)
        setRetrievals(Object.fromEntries(msgs.flatMap((m) => (m.retrieval ? [[m.id, m.retrieval]] : []))))
        setActiveLeaf(c.active_leaf_id || '')
        setUsers(us)
      } catch (e) {
        if (!cancelled) toast.error(e instanceof ApiError ? e.message : i18n.t('admin:common.failed'))
      } finally {
        if (!cancelled) setLoading(false)
      }
    }
    void load()
    return () => {
      cancelled = true
    }
  }, [cid, i18n])

  const headerTitle = useMemo(() => conv?.title || t('users.untitledConversation'), [conv, t])
  // Resolve the conversation's model id → label for the page header (the raw
  // m_… id is useless for triage). Per-message model names come from MessageRow.
  const modelName = (mid?: string) => (mid ? getModelById(mid)?.label ?? mid : '')
  const convUser = useMemo(() => users.find((x) => x.id === (conv?.user_id || id)), [users, conv, id])
  const userLabel = convUser?.name || convUser?.email || ''
  const userMessageMarkdown = convUser?.settings?.user_message_markdown === true

  return (
    <div>
      <AdminDetailHeader
        backTo={`/admin/users/${encodeURIComponent(id)}/conversations`}
        backLabel={t('users.backToConversations')}
      />

      <AdminPageHeader
        title={headerTitle}
        showDescription
        titleAdornment={conv?.archived ? (
          <Badge size="xs" variant="neutral">{t('users.archived')}</Badge>
        ) : null}
        description={(
          <>
            {[userLabel, modelName(conv?.model_id) || conv?.provider].filter(Boolean).join(' · ') || '—'}
            {conv?.updated_at ? ` · ${formatStamp(conv.updated_at * 1000)}` : null}
          </>
        )}
      >
        <Link
          to="/admin/users"
          className="mt-3 inline-block rounded-[6px] text-[12px] text-[var(--color-fg-subtle)] interactive hover:text-[var(--color-fg)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)]"
        >
          {t('users.backToUsers')}
        </Link>
      </AdminPageHeader>

      {context ? <ConversationContextPanel context={context} /> : null}
      <SourcesPanel sheet />
      <SandboxPanel convId={cid} />

      <section className="mt-6">
        {loading ? (
          <PanelFallback />
        ) : messages.length === 0 ? (
          <div className="text-sm text-[var(--color-fg-subtle)] rounded-[12px] bg-[var(--color-surface)] px-5 py-10 text-center">
            {t('users.noMessages')}
          </div>
        ) : (
          // Same MessageRow + container the chat surface uses, in read-only mode,
          // so the admin sees exactly what the user saw (§8.1).
          <div className="flex flex-col gap-8 mx-auto w-full max-w-[var(--layout-message-max-w)]">
            {messages.map((m) => (
              <Fragment key={m.id}>
                <MessageRow
                  message={m}
                  userName={userLabel}
                  readOnly
                  userMessageMarkdown={userMessageMarkdown}
                  onBranchSwitch={(leafId) => setActiveLeaf(deepestLeaf(tree, leafId))}
                />
                {retrievals[m.id] ? (
                  <TurnRetrieval retrieval={retrievals[m.id]} cited={citationMarkersInText(m.content)} />
                ) : null}
              </Fragment>
            ))}
          </div>
        )}
      </section>
    </div>
  )
}

// buildBranchPath resolves the root→leaf path from the full message tree and
// annotates each node with its branch siblings (same parent + same role) so the
// read-only MessageRow can render the `< n/m >` picker. Pure: switching the leaf
// just recomputes the visible path — it never writes the user's stored leaf.
function buildBranchPath(all: Message[], activeLeafId: string): Message[] {
  if (all.length === 0) return []
  const byId = new Map(all.map((m) => [m.id, m]))
  const childrenOf = childrenIndex(all)

  let leaf = activeLeafId ? byId.get(activeLeafId) : undefined
  if (!leaf) {
    // No (or stale) active leaf → follow the latest child from the root down.
    const roots = childrenOf.get('') ?? []
    let cur: Message | undefined = roots[roots.length - 1]
    while (cur) {
      const kids: Message[] = childrenOf.get(cur.id) ?? []
      if (kids.length === 0) break
      cur = kids[kids.length - 1]
    }
    leaf = cur
  }
  if (!leaf) return []

  const chain: Message[] = []
  const seen = new Set<string>()
  let node: Message | undefined = leaf
  while (node && !seen.has(node.id)) {
    seen.add(node.id)
    chain.push(node)
    node = node.parentId ? byId.get(node.parentId) : undefined
  }
  chain.reverse()

  return chain.map((m) => {
    const sibs = (childrenOf.get(m.parentId ?? '') ?? []).filter((s) => s.role === m.role)
    if (sibs.length <= 1) return m
    const ids = sibs.map((s) => s.id)
    return { ...m, siblings: ids, branchCount: ids.length, branchIndex: ids.indexOf(m.id) }
  })
}

// deepestLeaf follows the latest child from `startId` down to a leaf — the leaf a
// freshly-selected branch should display.
function deepestLeaf(all: Message[], startId: string): string {
  const childrenOf = childrenIndex(all)
  let cur = startId
  for (;;) {
    const kids: Message[] = childrenOf.get(cur) ?? []
    if (kids.length === 0) return cur
    cur = kids[kids.length - 1].id
  }
}

// childrenIndex maps parentId ('' = root) → children ordered oldest-first.
function childrenIndex(all: Message[]): Map<string, Message[]> {
  const idx = new Map<string, Message[]>()
  for (const m of all) {
    const key = m.parentId ?? ''
    const arr = idx.get(key) ?? []
    arr.push(m)
    idx.set(key, arr)
  }
  for (const arr of idx.values()) arr.sort((a, b) => a.createdAt - b.createdAt)
  return idx
}

function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`
  return `${(n / 1024 / 1024).toFixed(1)} MB`
}

const PREVIEWABLE = /\.(png|jpe?g|gif|webp|svg|bmp)$/i

// SandboxPanel — admin inspector for a conversation's sandbox workspace
// (§ admin tools). Lists files, opens/previews them, and clears the session.
function SandboxPanel({ convId }: { convId: string }) {
  const { t } = useTranslation('admin')
  const [open, setOpen] = useState(false)
  const [loading, setLoading] = useState(false)
  const [loaded, setLoaded] = useState(false)
  const [session, setSession] = useState('')
  const [files, setFiles] = useState<{ path: string; size: number }[]>([])
  const [unavailable, setUnavailable] = useState(false)
  const [unavailableReason, setUnavailableReason] = useState<SandboxUnavailableReason | ''>('')
  const [clearing, setClearing] = useState(false)

  async function refresh() {
    setLoading(true)
    try {
      const res = await adminApi.sandboxFiles(convId)
      setSession(res.session)
      setFiles(res.files ?? [])
      setUnavailable(res.unavailable === true)
      setUnavailableReason(res.unavailable ? res.unavailable_reason ?? '' : '')
      setLoaded(true)
    } catch (e) {
      setFiles([])
      setUnavailable(true)
      setUnavailableReason('service_unavailable')
      toast.error(e instanceof ApiError ? e.message : t('common.failed'))
    } finally {
      setLoading(false)
    }
  }

  async function clear() {
    setClearing(true)
    try {
      await adminApi.clearSandbox(convId)
      setSession('')
      setFiles([])
      setUnavailable(false)
      setUnavailableReason('')
      toast.success(t('sandbox.cleared', { defaultValue: 'Sandbox cleared' }))
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : t('common.failed'))
    } finally {
      setClearing(false)
    }
  }

  function toggle() {
    const next = !open
    setOpen(next)
    if (next && !loaded) void refresh()
  }

  return (
    <section className="mt-6 rounded-[12px] bg-[var(--color-surface)]">
      <button
        type="button"
        onClick={toggle}
        aria-expanded={open}
        className="flex w-full items-center gap-2 px-5 py-3.5 text-left interactive focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)] rounded-[12px]"
      >
        <HardDrive size={15} aria-hidden className="text-[var(--color-fg-muted)]" />
        <span className="font-medium text-[var(--color-fg)] text-sm">
          {t('sandbox.title', { defaultValue: 'Sandbox files' })}
        </span>
        {loaded ? (
          <span className="text-[12px] text-[var(--color-fg-subtle)]">· {files.length}</span>
        ) : null}
        <ChevronDown
          size={15}
          aria-hidden
          className={cn('ml-auto text-[var(--color-fg-subtle)] transition-transform', open ? 'rotate-180' : '')}
        />
      </button>

      {open ? (
        <div className="px-5 py-4">
          <div className="flex items-center gap-2 mb-3">
            <Button variant="ghost" size="sm" leadingIcon={<RefreshCw size={13} aria-hidden />} onClick={() => void refresh()} loading={loading}>
              {t('sandbox.refresh', { defaultValue: 'Refresh' })}
            </Button>
            <Button
              variant="ghost"
              size="sm"
              leadingIcon={<Trash2 size={13} aria-hidden />}
              className="text-[var(--color-danger)] hover:bg-[var(--color-danger-soft)]"
              onClick={() => void clear()}
              loading={clearing}
              disabled={!session}
            >
              {t('sandbox.clear', { defaultValue: 'Clear sandbox' })}
            </Button>
          </div>

          {loading ? (
            <PanelFallback />
          ) : unavailable ? (
            <div className="text-sm text-[var(--color-fg-subtle)]">
              {t(`sandbox.${unavailableReason || 'unavailable'}`, { defaultValue: t('sandbox.unavailable') })}
            </div>
          ) : !session ? (
            <div className="text-sm text-[var(--color-fg-subtle)]">
              {t('sandbox.none', { defaultValue: 'No sandbox session for this conversation.' })}
            </div>
          ) : files.length === 0 ? (
            <div className="text-sm text-[var(--color-fg-subtle)]">
              {t('sandbox.empty', { defaultValue: 'Sandbox workspace is empty.' })}
            </div>
          ) : (
            <AdminTable
              embedded
              items={files}
              rowKey={(file) => file.path}
              label={t('sandbox.title')}
              columns={[
                { id: 'filename', header: t('admin:resources.details.filename'), width: 260, render: (file) => <span className="flex min-w-0 items-center gap-3">{PREVIEWABLE.test(file.path) ? <img src={adminApi.sandboxFileUrl(convId, file.path)} alt="" className="size-9 shrink-0 rounded-[6px] object-cover bg-[var(--color-bg-muted)]" /> : <span className="inline-flex size-9 shrink-0 items-center justify-center rounded-[6px] bg-[var(--color-bg-muted)] text-[var(--color-fg-muted)]"><FileText size={14} aria-hidden /></span>}<span className="truncate font-mono text-[12.5px]" title={file.path}>{file.path}</span></span> },
                { id: 'size', header: t('admin:resources.details.size'), width: 90, render: (file) => formatBytes(file.size) },
                { id: 'actions', header: t('admin:common.actions'), width: 100, align: 'right', render: (file) => <a href={adminApi.sandboxFileUrl(convId, file.path)} target="_blank" rel="noreferrer noopener" className="inline-flex min-h-9 items-center gap-1 text-[12px] text-[var(--color-accent)] hover:underline">{t('sandbox.open', { defaultValue: 'Open' })}<ExternalLink size={11} aria-hidden /></a> },
              ]}
            />
          )}
        </div>
      ) : null}
    </section>
  )
}
