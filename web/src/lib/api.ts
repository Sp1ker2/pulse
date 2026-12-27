export type State = 'up' | 'degraded' | 'down' | 'paused' | 'pending'
export type Range = '15m' | '1h' | '24h'

export interface Check {
  time: string
  monitorId: number
  region: string
  ok: boolean
  statusCode: number
  latencyMs: number
  error: string
}
export interface Monitor {
  id: number
  name: string
  regions: string[]
  intervalS: number
  demoService: string | null
  state: State
  uptime: number
  latest: Check[]
  bars: { at: string; total: number; ok: number }[]
}
export interface Incident {
  id: number
  monitorId: number
  monitorName: string
  kind: 'down' | 'latency'
  status: 'open' | 'acknowledged' | 'resolved'
  regions: string[]
  value: number
  baseline: number
  openedAt: string
  resolvedAt: string | null
}
export interface Point {
  at: string
  p50: number | null
  p95: number | null
  total: number
  errors: number
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`/api${path}`, { headers: { 'Content-Type': 'application/json' }, ...init })
  const body = await res.json().catch(() => null)
  if (!res.ok) throw new Error(body?.error?.message ?? 'Сервер недоступен, попробуйте ещё раз')
  return body as T
}

const post = <T>(path: string, body: unknown = {}) =>
  request<T>(path, { method: 'POST', body: JSON.stringify(body) })

export const api = {
  overview: () => request<Monitor[]>('/public/overview'),
  incidents: () => request<Incident[]>('/public/incidents'),
  series: (id: number, range: Range) => request<Point[]>(`/public/monitors/${id}/series?range=${range}`),
  chaos: (monitorId: number, mode: 'latency' | 'errors') =>
    post<{ startedAt: string; endsAt: string }>('/public/chaos', { monitorId, mode }),
  demoLogin: () => post('/auth/demo'),
}
