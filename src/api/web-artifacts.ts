import { api, apiUrl } from './client'
import { publicServerUrl } from '@/lib/server-url'

/** One file of an Artifact: text (HTML, CSS, JS) or bytes. */
export interface WebArtifactFileInput {
  path: string
  data: string | Blob
}

export interface CreatedWebArtifact {
  id: string
  url: string
  title: string
  entry: string
  source: 'chat' | 'work'
  file_count: number
  size_bytes: number
  created_at: number
  paths: string[]
  /** Where the files sit in the member's file space ("Artifacts/<title> (…)"). */
  folder: string
}

/** An Artifact, or a single-HTML preview link made before Artifacts existed. */
export interface PublishedArtifact {
  id: string
  kind: 'artifact' | 'legacy'
  title: string
  entry: string
  source: 'chat' | 'work'
  file_count: number
  size_bytes: number
  created_at: number
  url: string
  user_id?: string
  user_email?: string
  user_name?: string
}

export interface PublishedArtifactsPage {
  items: PublishedArtifact[]
  limit: number
  offset: number
  has_more: boolean
}

export interface AdminPublishedArtifactsPage {
  items: PublishedArtifact[]
  total: number
  limit: number
  offset: number
}

/** The server answers with "/api/public/…"; links must name the deployment. */
export function artifactPublicUrl(url: string): string {
  return publicServerUrl(apiUrl(url.replace(/^\/api(?=\/)/, '')))
}

export const webArtifactsApi = {
  async publish(input: { title?: string; entry?: string; source: 'chat' | 'work'; files: WebArtifactFileInput[] }): Promise<CreatedWebArtifact & { absoluteUrl: string }> {
    const form = new FormData()
    form.append('manifest', JSON.stringify({ title: input.title ?? '', entry: input.entry ?? '', source: input.source, paths: input.files.map((file) => file.path) }))
    for (const file of input.files) {
      const blob = typeof file.data === 'string' ? new Blob([file.data], { type: 'text/plain;charset=utf-8' }) : file.data
      form.append('file', blob, file.path.split('/').pop() || 'file')
    }
    const created = await api<CreatedWebArtifact>('/web-artifacts', { method: 'POST', body: form })
    return { ...created, absoluteUrl: artifactPublicUrl(created.url) }
  },
  list: (limit = 20, offset = 0) => api<PublishedArtifactsPage>(`/web-artifacts?limit=${limit}&offset=${offset}`),
  /** Revokes the link; `deleteFiles` also removes its files from the file space. */
  revoke: (id: string, options: { deleteFiles?: boolean } = {}) =>
    api<{ ok: true; deleted_files?: number }>(`/web-artifacts/${encodeURIComponent(id)}${options.deleteFiles ? '?delete_files=1' : ''}`, { method: 'DELETE' }),
  adminList: (params: { q?: string; limit?: number; offset?: number }) => {
    const query = new URLSearchParams({ limit: String(params.limit ?? 50), offset: String(params.offset ?? 0) })
    if (params.q?.trim()) query.set('q', params.q.trim())
    return api<AdminPublishedArtifactsPage>(`/admin/web-artifacts?${query}`)
  },
  adminRevoke: (id: string, options: { deleteFiles?: boolean } = {}) =>
    api<{ ok: true; deleted_files?: number }>(`/admin/web-artifacts/${encodeURIComponent(id)}${options.deleteFiles ? '?delete_files=1' : ''}`, { method: 'DELETE' }),
}
