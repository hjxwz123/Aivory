import { api } from './client'

/** One value a member supplies to connect (a token, a key or a personal link). */
export interface ApiConnectorField {
  key: string
  label: string
  target: 'url' | 'header' | 'query'
  /** Header or query parameter name; administrators only. */
  name?: string
  /** Prepended to header values, such as "Bearer "; administrators only. */
  prefix?: string
  placeholder?: string
  help?: string
  default?: string
  secret: boolean
  optional?: boolean
}

export interface ApiConnectorConnection {
  server_id: string
  enabled: boolean
  tool_count: number
  last_error?: string
  last_synced_at: number
}

/** A connector as members see it: what to paste and whether it is connected. */
export interface ApiConnector {
  id: string
  name: string
  icon: string
  color: string
  description: string
  category: string
  fields: ApiConnectorField[]
  setup_url: string
  docs_url: string
  builtin: boolean
  connection: ApiConnectorConnection | null
}

/** The full template, for the admin console. */
export interface ApiAdminConnector extends Omit<ApiConnector, 'connection'> {
  url: string
  url_prefix: string
  enabled: boolean
  sort_order: number
  created_at: number
  updated_at: number
}

export type ApiConnectorInput = Partial<Omit<ApiAdminConnector, 'id' | 'builtin' | 'created_at' | 'updated_at'>>

export const listConnectors = () => api<ApiConnector[]>('/me/connectors')
export const connectConnector = (id: string, values: Record<string, string>) =>
  api<ApiConnector>(`/me/connectors/${encodeURIComponent(id)}/connect`, { method: 'POST', body: { values } })
export const disconnectConnector = (id: string) => api<{ ok: true }>(`/me/connectors/${encodeURIComponent(id)}`, { method: 'DELETE' })

export const listAdminConnectors = () => api<ApiAdminConnector[]>('/admin/connectors')
export const createAdminConnector = (body: ApiConnectorInput) => api<ApiAdminConnector>('/admin/connectors', { method: 'POST', body })
export const updateAdminConnector = (id: string, body: ApiConnectorInput) =>
  api<ApiAdminConnector>(`/admin/connectors/${encodeURIComponent(id)}`, { method: 'PATCH', body })
export const deleteAdminConnector = (id: string) => api<{ ok: true }>(`/admin/connectors/${encodeURIComponent(id)}`, { method: 'DELETE' })
