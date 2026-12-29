import type { Incident, State } from './api'

export const REGIONS: Record<string, { city: string; at: [number, number] }> = {
  fra: { city: 'Франкфурт', at: [8.68, 50.11] },
  nyc: { city: 'Нью-Йорк', at: [-74.0, 40.71] },
  sfo: { city: 'Сан-Франциско', at: [-122.42, 37.77] },
  gru: { city: 'Сан-Паулу', at: [-46.63, -23.55] },
  sgp: { city: 'Сінгапур', at: [103.82, 1.35] },
  syd: { city: 'Сідней', at: [151.21, -33.87] },
}
export const city = (region: string) => REGIONS[region]?.city ?? region

export const STATE: Record<State, string> = {
  up: 'Працює',
  degraded: 'Сповільнений',
  down: 'Недоступний',
  paused: 'На паузі',
  pending: 'Чекає на перевірку',
}

export const ms = (v: number) => `${Math.round(v).toLocaleString('uk')} мс`
export const seconds = (v: number) => `${(v / 1000).toLocaleString('uk', { maximumFractionDigits: 1, minimumFractionDigits: 1 })} с`
// Rounds down: 99.996% must not be shown as 100%.
export const percent = (v: number) => `${(Math.floor(v * 100) / 100).toLocaleString('uk', { maximumFractionDigits: 2 })}%`
export const time = (iso: string) => new Date(iso).toLocaleTimeString('uk', { hour: '2-digit', minute: '2-digit' })
export const dateTime = (iso: string) =>
  new Date(iso).toLocaleString('uk', { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' })

export function duration(fromIso: string, toIso: string | null, now = Date.now()) {
  const s = Math.max(0, Math.round(((toIso ? Date.parse(toIso) : now) - Date.parse(fromIso)) / 1000))
  if (s < 60) return `${s} с`
  if (s < 3600) return `${Math.floor(s / 60)} хв ${s % 60} с`
  return `${Math.floor(s / 3600)} год ${Math.floor((s % 3600) / 60)} хв`
}

export const incidentText = (i: Incident) =>
  i.kind === 'down' ? 'не відповідає' : `відповідає за ${ms(i.value)} замість звичних ${ms(i.baseline)}`

export function median(values: number[]) {
  if (!values.length) return null
  const s = [...values].sort((a, b) => a - b)
  const mid = s.length >> 1
  return s.length % 2 ? s[mid]! : (s[mid - 1]! + s[mid]!) / 2
}
