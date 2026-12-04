import { api } from './client'
import type { ApiShareInfo } from './types'

export interface WorkShareSnapshot {
  title: string
  messages: { role: 'user' | 'assistant'; text: string; created_at: number }[]
}

const sharePath = (id: string) => `/work/sessions/${encodeURIComponent(id)}/share`

export const workSharesApi = {
  getShare: (id: string) => api<{ share: ApiShareInfo | null }>(sharePath(id)),
  createShare: (id: string, snapshot: WorkShareSnapshot) =>
    api<ApiShareInfo>(sharePath(id), { method: 'POST', body: snapshot }),
  deleteShare: (id: string) => api<{ ok: true }>(sharePath(id), { method: 'DELETE' }),
}
