import type { Monitor } from './api'

const HALF_HOUR = 30 * 60_000
export interface Bar { at: string; share: number | null }

/** Always a whole day: half-hours without measurements stay empty, not stretched. */
export function dayBars(bars: Monitor['bars'], now = Date.now()): Bar[] {
  const known = new Map(bars.map((b) => [Date.parse(b.at), b]))
  const last = Math.floor(now / HALF_HOUR) * HALF_HOUR
  return Array.from({ length: 48 }, (_, i) => {
    const at = last - (47 - i) * HALF_HOUR
    const b = known.get(at)
    return { at: new Date(at).toISOString(), share: b?.total ? (b.ok / b.total) * 100 : null }
  })
}
