import { api } from './client'

/** The wire format a work-mode model speaks; the desktop agent sends requests in it unchanged. */
export type WorkModelAPI = 'openai-completions' | 'openai-responses' | 'anthropic-messages' | 'google-generative-ai' | 'deepseek'
export const WORK_MODEL_APIS: readonly WorkModelAPI[] = ['openai-responses', 'openai-completions', 'anthropic-messages', 'google-generative-ai', 'deepseek']
export const WORK_THINKING_LEVELS = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'] as const
export type WorkModelThinkingLevel = typeof WORK_THINKING_LEVELS[number]

/** Price per million tokens: USD for administrators, credits in the member catalog. */
export interface WorkPrice {
  input: number
  output: number
  cache_read: number
  cache_write: number
}

/** A daily time window ("HH:MM", end exclusive, may wrap past midnight) with its own price. */
export interface WorkPricePeriod extends WorkPrice {
  label?: string
  start: string
  end: string
}

export interface ApiWorkChannel {
  id: string
  name: string
  base_url: string
  has_key: boolean
  key_preview: string
  headers: Record<string, string>
  enabled: boolean
  auto_disable_errors: number
  auto_disable_minutes: number
  timeout_sec: number
  sort_order: number
  /** How many models route through this channel. */
  models: number
  created_at: number
  updated_at: number
}

export interface ApiWorkChannelInput {
  name: string
  base_url: string
  /** Empty keeps the stored key. */
  api_key?: string
  headers: Record<string, string>
  enabled: boolean
  auto_disable_errors: number
  auto_disable_minutes: number
  timeout_sec: number
  sort_order: number
}

export interface ApiWorkModelBinding {
  channel_id: string
  /** The model id sent upstream; empty uses the model id. */
  upstream_model: string
  priority: number
  weight: number
  consecutive_errors?: number
  disabled_until?: number
}

export interface ApiWorkModel {
  id: string
  model: string
  label: string
  description: string
  icon: string
  api: WorkModelAPI
  reasoning: boolean
  thinking_levels: WorkModelThinkingLevel[]
  vision: boolean
  context_window: number
  max_output_tokens: number
  price: WorkPrice
  price_periods: WorkPricePeriod[]
  /**
   * Keep a conversation on the channel that last answered it (its prompt cache
   * is warm there) until it has been idle for `channel_affinity_minutes`.
   */
  channel_affinity: boolean
  channel_affinity_minutes: number
  enabled: boolean
  sort_order: number
  channels: ApiWorkModelBinding[]
  created_at: number
  updated_at: number
}

export type ApiWorkModelInput = Omit<ApiWorkModel, 'id' | 'created_at' | 'updated_at'>

export interface ApiAdminWorkModels {
  models: ApiWorkModel[]
  credits_per_usd: number
  time_zone: string
}

/** A model in the member catalog, priced in credits per million tokens. */
export interface ApiWorkCatalogModel {
  id: string
  label: string
  description: string
  icon: string
  api: WorkModelAPI
  /** Native model name for SDK capabilities when the public ID is an alias. */
  gemini_model?: string
  reasoning: boolean
  thinking_levels: WorkModelThinkingLevel[]
  vision: boolean
  context_window: number
  max_output_tokens: number
  /** What applies right now. */
  price: WorkPrice
  /** Outside every period. */
  base_price: WorkPrice
  periods: { label?: string; start: string; end: string; price: WorkPrice }[]
  current_period?: string
  /** Unix seconds when the price next changes. */
  next_change_at?: number
  /** Not charged (administrators, or a zero price). */
  free: boolean
}

export interface ApiWorkCatalog {
  models: ApiWorkCatalogModel[]
  time_zone: string
  credits_enabled: boolean
}

export interface ApiWorkUsage {
  work_session_id?: string
  work_session_title?: string
  id: string
  user_id: string
  user_email?: string
  user_name?: string
  model_id: string
  model: string
  model_label: string
  channel_id?: string
  channel_name?: string
  api: string
  input_tokens: number
  output_tokens: number
  cache_read_tokens: number
  cache_write_tokens: number
  cost: number
  credits: number
  status: 'ok' | 'error' | 'aborted'
  error?: string
  http_status: number
  first_byte_ms: number
  duration_ms: number
  period: string
  stream: boolean
  estimated: boolean
  created_at: number
}

export interface ApiWorkUsageTotals {
  requests: number
  errors: number
  input_tokens: number
  output_tokens: number
  cache_read_tokens: number
  cache_write_tokens: number
  credits: number
  cost: number
}

export interface ApiWorkUsagePage {
  records: ApiWorkUsage[]
  totals: ApiWorkUsageTotals
  total: number
}

export interface WorkUsageQuery {
  page?: number
  page_size?: number
  model_id?: string
  /** The model id clients send. */
  model?: string
  status?: string
  q?: string
  user_id?: string
  from?: number
  to?: number
}

function query(params: WorkUsageQuery): string {
  const search = new URLSearchParams()
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== '' && value !== null) search.set(key, String(value))
  }
  const text = search.toString()
  return text ? `?${text}` : ''
}

const path = (base: string, id: string) => `${base}/${encodeURIComponent(id)}`

export const listAdminWorkChannels = () => api<ApiWorkChannel[]>('/admin/work/channels')
export const createAdminWorkChannel = (body: ApiWorkChannelInput) => api<ApiWorkChannel>('/admin/work/channels', { method: 'POST', body })
export const updateAdminWorkChannel = (id: string, body: ApiWorkChannelInput) => api<ApiWorkChannel>(path('/admin/work/channels', id), { method: 'PATCH', body })
export const deleteAdminWorkChannel = (id: string) => api<{ ok: true }>(path('/admin/work/channels', id), { method: 'DELETE' })

export const listAdminWorkModels = () => api<ApiAdminWorkModels>('/admin/work/models')
export const createAdminWorkModel = (body: ApiWorkModelInput) => api<ApiWorkModel>('/admin/work/models', { method: 'POST', body })
export const updateAdminWorkModel = (id: string, body: ApiWorkModelInput) => api<ApiWorkModel>(path('/admin/work/models', id), { method: 'PATCH', body })
export const deleteAdminWorkModel = (id: string) => api<{ ok: true }>(path('/admin/work/models', id), { method: 'DELETE' })

export const listAdminWorkUsage = (params: WorkUsageQuery) => api<ApiWorkUsagePage>(`/admin/work/usage${query(params)}`)
export const deleteAdminWorkUsage = (id: string) => api<{ ok: true }>(path('/admin/work/usage', id), { method: 'DELETE' })
/** Deletes every row the same filter lists; paging is ignored. */
export const deleteAdminWorkUsageFiltered = (params: Omit<WorkUsageQuery, 'page' | 'page_size'>) =>
  api<{ deleted: number }>(`/admin/work/usage${query(params)}`, { method: 'DELETE' })
export const listMyWorkUsage = (params: WorkUsageQuery) => api<ApiWorkUsagePage>(`/me/work-usage${query(params)}`)

export const listWorkCatalog = () => api<ApiWorkCatalog>('/work/models')

export const reorderAdminWorkModels = (ids: string[]) => api<{ ok: true }>('/admin/work/models/reorder', { method: 'PATCH', body: { ids } })
