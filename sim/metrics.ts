/**
 * A day of checks of one monitor, in columns. The last hour is kept as it is.
 * Older checks are thinned out: one row per minute, region and outcome that
 * remembers how many checks it stands for. So counts stay exact and a day of
 * all monitors takes about a megabyte.
 */
import { percentiles, type Weighted } from './stats'

export const REGIONS = ['fra', 'nyc', 'sfo', 'gru', 'sgp', 'syd']
export const MINUTE = 60_000
export const HOUR = 60 * MINUTE
export const DAY = 24 * HOUR

export interface Check { time: number; monitorId: number; region: string; ok: boolean; statusCode: number; latencyMs: number; error: string }
export interface Row extends Weighted { time: number; region: string; ok: boolean }
export interface Columns { size: number; time: Float64Array; ms: Float32Array; region: Uint8Array; ok: Uint8Array; n: Uint8Array }

const empty = (room: number): Columns => ({ size: 0, time: new Float64Array(room), ms: new Float32Array(room), region: new Uint8Array(room), ok: new Uint8Array(room), n: new Uint8Array(room) })

function push(c: Columns, time: number, ms: number, region: number, ok: number, n: number) {
  const i = c.size++
  c.time[i] = time
  c.ms[i] = ms
  c.region[i] = region
  c.ok[i] = ok
  c.n[i] = n
}

export class Metrics {
  private bars = new Map<number, { total: number; ok: number }>()

  constructor(private c: Columns = empty(1024)) {
    for (let i = 0; i < c.size; i++) this.count(c.time[i]!, c.ok[i]!, c.n[i]!)
  }

  save(): Columns {
    const { size, time, ms, region, ok, n } = this.c
    return { size, time: time.slice(0, size), ms: ms.slice(0, size), region: region.slice(0, size), ok: ok.slice(0, size), n: n.slice(0, size) }
  }

  get size() {
    return this.c.size
  }

  add(c: Pick<Check, 'time' | 'latencyMs' | 'region' | 'ok'>) {
    if (this.c.size === this.c.time.length) this.thin(c.time)
    push(this.c, c.time, c.latencyMs, REGIONS.indexOf(c.region), c.ok ? 1 : 0, 1)
    this.count(c.time, c.ok ? 1 : 0, 1)
  }

  private count(time: number, ok: number, n: number) {
    const at = Math.floor(time / (30 * MINUTE)) * 30 * MINUTE
    const bar = this.bars.get(at) ?? { total: 0, ok: 0 }
    bar.total += n
    bar.ok += ok * n
    this.bars.set(at, bar)
  }

  /** Called when there is no room left. */
  private thin(now: number) {
    const old = this.c
    const edge = Math.floor((now - HOUR) / MINUTE) * MINUTE
    const kept = new Map<number, number>()
    const next = empty(old.size)
    for (let i = 0; i < old.size; i++) {
      const time = old.time[i]!
      if (time <= now - DAY) continue
      if (time < edge) {
        const key = (Math.floor(time / MINUTE) * 8 + old.region[i]!) * 2 + old.ok[i]!
        const at = kept.get(key)
        if (at !== undefined && next.n[at]! + old.n[i]! < 256) {
          next.n[at]! += old.n[i]!
          continue
        }
        kept.set(key, next.size)
      }
      push(next, time, old.ms[i]!, old.region[i]!, old.ok[i]!, old.n[i]!)
    }
    this.c = empty(next.size + Math.max(1024, next.size >> 1))
    for (const k of ['time', 'ms', 'region', 'ok', 'n'] as const) this.c[k].set(next[k].subarray(0, next.size))
    this.c.size = next.size
    for (const at of this.bars.keys()) if (at < now - DAY - 30 * MINUTE) this.bars.delete(at)
  }

  rows(from: number): Row[] {
    const { c } = this
    const out: Row[] = []
    for (let i = 0; i < c.size; i++) if (c.time[i]! > from) out.push({ time: c.time[i]!, ms: c.ms[i]!, region: REGIONS[c.region[i]!]!, ok: !!c.ok[i], n: c.n[i]! })
    return out
  }

  /** The last 24 hours in bars of 30 minutes. */
  day(now: number) {
    return [...this.bars].filter(([at]) => at > now - DAY).sort(([a], [b]) => a - b).map(([at, b]) => ({ at: iso(at), ...b }))
  }

  /** Latency of successful checks and the number of failures in every step. */
  series(now: number, span: number, step: number) {
    return [...groups(this.rows(now - span), (r) => Math.floor(r.time / step) * step)].sort(([a], [b]) => a - b).map(([at, rows]) => {
      const [p50, p95] = percentiles(rows.filter((r) => r.ok), 0.5, 0.95)
      const total = count(rows)
      return { at: iso(at), p50, p95, total, errors: total - count(rows.filter((r) => r.ok)) }
    })
  }
}

export const iso = (at: number) => new Date(at).toISOString()
export const count = (rows: Row[]) => rows.reduce((sum, r) => sum + r.n, 0)
export function groups<K>(rows: Row[], key: (r: Row) => K): Map<K, Row[]> {
  const out = new Map<K, Row[]>()
  for (const r of rows) {
    const k = key(r)
    const list = out.get(k)
    if (list) list.push(r)
    else out.set(k, [r])
  }
  return out
}
