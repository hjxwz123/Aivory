import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { ConversationContextPanel, TurnRetrieval } from '@/components/admin/conversation-context'
import type { ApiAdminConversationContext, ApiTurnRetrieval } from '@/api/types'

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string, options?: { count?: number }) => (options?.count === undefined ? key : `${key}:${options.count}`) }),
}))

const context: ApiAdminConversationContext = {
  rag_mode: 'inject',
  project: { id: 'p1', name: 'Paper', has_instructions: true, documents: [{ id: 'd1', filename: 'summary.csv', status: 'ready', created_at: 1 }], document_count: 1 },
  knowledge_bases: [{ id: 'kb1', name: 'Evaluation data', document_count: 4 }, { id: 'kb-gone', name: '', document_count: 0, missing: true }],
  documents: [{ id: 'd2', filename: 'manual_pairwise_judgments.jsonl', status: 'processing', created_at: 2 }],
  document_count: 3,
  files: [{ id: 'f1', filename: 'data/raw.csv', mime_type: 'text/csv', size_bytes: 10, draft: true, created_at: 3 }],
  file_count: 1,
}

describe('ConversationContextPanel', () => {
  it('opens on what answers can draw on: project library, knowledge bases, documents, files, retrieval mode', () => {
    const html = renderToStaticMarkup(createElement(ConversationContextPanel, { context }))
    expect(html).toContain('aria-expanded="true"')
    for (const text of ['Paper', 'users.context.projectInstructions', 'summary.csv', 'Evaluation data', 'users.context.docCount:4', 'kb-gone', 'users.context.kbMissing',
      'manual_pairwise_judgments.jsonl', 'processing', 'users.context.more:2', 'data/raw.csv', 'users.context.draft', 'users.context.ragModes.inject']) {
      expect(html).toContain(text)
    }
  })

  it('stays closed and says so when there is nothing besides the messages', () => {
    const html = renderToStaticMarkup(createElement(ConversationContextPanel, {
      context: { rag_mode: 'auto', project: null, knowledge_bases: [], documents: [], document_count: 0, files: [], file_count: 0 },
    }))
    expect(html).toContain('aria-expanded="false"')
    expect(html).not.toContain('users.context.none')
  })
})

describe('TurnRetrieval', () => {
  const retrieval: ApiTurnRetrieval = {
    status: 'found', scope: 'knowledge_base', mode: 'auto', queries: ['human evaluation'],
    sources: [{ index: 1, title: 'summary.csv', snippet: 'model,score' }, { index: 2, title: 'judgments.jsonl' }],
  }

  it('lists every passage the model was given and which ones the answer cited', () => {
    const html = renderToStaticMarkup(createElement(TurnRetrieval, { retrieval, cited: new Set([2]) }))
    expect(html).toContain('users.retrieval.found:2 · users.retrieval.cited:1')
    expect(html).toContain('human evaluation')
    expect(html).toContain('model,score')
    const badges = [...html.matchAll(/users\.retrieval\.(citedBadge|notCited)/g)].map((match) => match[1])
    expect(badges).toEqual(['notCited', 'citedBadge'])
  })

  it('says why an answer had no material', () => {
    for (const status of ['no_hit', 'skipped', 'error', 'timed_out'] as const) {
      const html = renderToStaticMarkup(createElement(TurnRetrieval, { retrieval: { ...retrieval, status, sources: [] }, cited: new Set<number>() }))
      expect(html).toContain(`data-admin-turn-retrieval="${status}"`)
      expect(html).toContain(`users.retrieval.${status}`)
    }
  })
})
