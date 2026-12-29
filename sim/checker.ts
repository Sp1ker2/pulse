/** Plans the checks and makes them: core/internal/checker. */
import { type Check, type Columns, DAY, Metrics, MINUTE, REGIONS } from './metrics'
import { type Fault, visit, type World } from './target'

export interface Target { id: number; url: string; intervalS: number; timeoutMs: number; expectedStatus: number; regions: string[]; enabled: boolean }

const RETRY_AFTER = 300

/** Counts from the planned time, or the delay of every tick would add up. After a long pause it starts over without a burst. */
export const nextRun = (planned: number, now: number, interval: number) => (planned + interval > now ? planned + interval : now + interval)

function attempt(w: World, m: Target, region: string, at: number, faults: Fault[]): Check {
  const r = visit(w, m.url, region, at, faults)
  const base = { time: at, monitorId: m.id, region }
  if (r.ms > m.timeoutMs) return { ...base, ok: false, statusCode: 0, latencyMs: m.timeoutMs, error: 'timeout' }
  const ok = !r.error && r.status === m.expectedStatus
  return { ...base, ok, statusCode: r.status, latencyMs: r.ms, error: r.error || (ok ? '' : 'unexpected status') }
}

/** One retry filters out a single lost packet. */
export function check(w: World, m: Target, region: string, at: number, faults: Fault[]): Check {
  const first = attempt(w, m, region, at, faults)
  return first.ok ? first : attempt(w, m, region, at + first.latencyMs + RETRY_AFTER, faults)
}

export class Checker {
  readonly metrics = new Map<number, Metrics>()
  readonly latest = new Map<number, Map<string, Check>>()
  private next = new Map<number, number>()
  private flying: Check[] = []

  constructor(private w: World, saved: Map<number, Columns>, latest: Check[]) {
    for (const [id, columns] of saved) this.metrics.set(id, new Metrics(columns))
    for (const c of latest) this.remember(c)
  }

  of(id: number): Metrics {
    if (!this.metrics.has(id)) this.metrics.set(id, new Metrics())
    return this.metrics.get(id)!
  }

  /** Starts the checks whose time has come and returns those that have ended. */
  tick(monitors: Target[], faults: Fault[]): Check[] {
    const now = this.w.now()
    for (const m of monitors) {
      const planned = this.next.get(m.id) ?? 0
      if (!m.enabled || now < planned) continue
      this.next.set(m.id, nextRun(planned, now, m.intervalS * 1000))
      for (const region of m.regions) this.flying.push(check(this.w, m, region, now, faults))
    }
    const ended = this.flying.filter((c) => c.time + c.latencyMs <= now).sort((a, b) => a.time - b.time)
    this.flying = this.flying.filter((c) => c.time + c.latencyMs > now)
    for (const c of ended) this.save(c)
    return ended
  }

  /** Checks at most once a minute for the time when the page was closed, so that charts have no hole. */
  fill(m: Target, from: number, faults: Fault[]) {
    const now = this.w.now()
    if (!m.enabled) return
    const step = Math.max(MINUTE, m.intervalS * 1000)
    for (let at = Math.max(from, now - DAY) + step; at < now; at += step) for (const region of m.regions) this.save(check(this.w, m, region, at, faults))
  }

  private save(c: Check) {
    this.of(c.monitorId).add(c)
    this.remember(c)
  }

  private remember(c: Check) {
    if (!this.latest.has(c.monitorId)) this.latest.set(c.monitorId, new Map())
    this.latest.get(c.monitorId)!.set(c.region, c)
  }

  forget(id: number) {
    for (const map of [this.metrics, this.latest, this.next]) map.delete(id)
    this.flying = this.flying.filter((c) => c.monitorId !== id)
  }

  newest(id: number, regions = REGIONS): Check[] {
    return [...(this.latest.get(id)?.values() ?? [])].filter((c) => regions.includes(c.region) && c.time > this.w.now() - 2 * 60 * MINUTE)
  }
}
