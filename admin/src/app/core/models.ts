export type Role = 'viewer' | 'editor' | 'admin';
export type MonitorState = 'up' | 'degraded' | 'down' | 'paused' | 'pending';
export type IncidentStatus = 'open' | 'acknowledged' | 'resolved';

export interface User { id: number; email: string; role: Role; createdAt: string }

export interface MonitorInput {
  name: string; url: string; method: string; intervalS: number; timeoutMs: number;
  expectedStatus: number; regions: string[]; enabled: boolean; isPublic: boolean;
}
export interface Check { time: string; monitorId: number; region: string; ok: boolean; statusCode: number; latencyMs: number; error: string }
export interface Monitor extends MonitorInput { id: number; demoService: string | null; state: MonitorState; uptime: number; latest: Check[] }

export interface Incident {
  id: number; monitorId: number; monitorName: string; kind: 'down' | 'latency'; status: IncidentStatus; regions: string[];
  value: number; baseline: number; openedAt: string; resolvedAt: string | null;
}
export interface IncidentEvent { at: string; status: IncidentStatus; actor: string }
export interface AuditEntry { id: number; at: string; actor: string; action: string; entity: string; entityId: number; details: Record<string, unknown> }
export interface Webhook { id: number; url: string; enabled: boolean; createdAt: string }
export interface Delivery { id: number; type: string; status: 'pending' | 'delivered' | 'failed'; attempts: number; nextAt: string; error: string; createdAt: string }
export interface Report {
  checks: number; uptime: number; p50: number | null; p95: number | null; p99: number | null; errorBudget: number;
  incidents: number; mttrSeconds: number | null; regions: { region: string; p50: number | null; uptime: number }[];
}
export interface Forecast {
  history: { at: string; value: number }[];
  forecast: { at: string; value: number; low: number; high: number }[];
}
export type LiveMessage = { type: 'check'; data: Check } | { type: 'incident'; data: Incident };

export const REGIONS: Record<string, string> = {
  fra: 'Франкфурт', nyc: 'Нью-Йорк', sfo: 'Сан-Франциско', gru: 'Сан-Паулу', sgp: 'Сингапур', syd: 'Сидней',
};
export const STATES: Record<MonitorState, string> = {
  up: 'Работает', degraded: 'Замедлен', down: 'Недоступен', paused: 'На паузе', pending: 'Ждёт проверки',
};
export const STATUSES: Record<IncidentStatus, string> = { open: 'Открыт', acknowledged: 'В работе', resolved: 'Закрыт' };
export const ROLES: Record<Role, string> = { viewer: 'Наблюдатель', editor: 'Редактор', admin: 'Администратор' };

export const actorName = (actor: string) => (actor === 'detector' ? 'Детектор' : actor === 'system' ? 'Система' : actor);

export function duration(from: string, to: string | null, now = Date.now()): string {
  const s = Math.max(0, Math.round(((to ? Date.parse(to) : now) - Date.parse(from)) / 1000));
  if (s < 60) return `${s} с`;
  if (s < 3600) return `${Math.floor(s / 60)} мин ${s % 60} с`;
  return `${Math.floor(s / 3600)} ч ${Math.floor((s % 3600) / 60)} мин`;
}
export function median(values: number[]): number | null {
  if (!values.length) return null;
  const s = [...values].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}
/** Why a request of the core to somebody's address has failed. */
export function checkFailure(error: string): string {
  const reasons: Record<string, string> = {
    timeout: 'Не ответил вовремя', 'dns error': 'Домен не найден', 'connection failed': 'Нет соединения',
    'address not allowed': 'Внутренние адреса запрещены',
  };
  return reasons[error] ?? error.replace('status ', 'Код ответа ');
}
/** Text for the user from an HTTP error. */
export const errorText = (e: unknown) =>
  (e as { error?: { error?: { message?: string } } }).error?.error?.message ?? 'Сервер недоступен, попробуйте ещё раз';
