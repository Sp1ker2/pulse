/**
 * Anomaly detection: analytics/pulse_analytics/detector.py, rule by rule.
 * No clock of its own. An incident needs several bad checks in a row in at
 * least half of the regions, so one slow answer does not wake anybody up.
 */
export type Kind = 'down' | 'latency'
export interface Sample { monitorId: number; region: string; at: number; ok: boolean; ms: number }
export interface Anomaly { type: 'opened' | 'cleared'; monitorId: number; kind: Kind; at: number; regions: string[]; value: number; baseline: number }

const WINDOW = 60 // normal checks that form the baseline
const MIN_SAMPLES = 15
const Z_THRESHOLD = 6
const MIN_RATIO = 1.8
const MIN_DELTA_MS = 80
const SLOW_STREAK = 3
const FAIL_STREAK = 2
const RECOVERY_STREAK = 3
const ADOPT_AFTER = 200 // this many slow checks in a row are the new normal
const REANNOUNCE = 30_000
const REGION_TTL = 2 * 3_600_000

export function median(values: number[]): number {
  const s = [...values].sort((a, b) => a - b)
  const mid = s.length >> 1
  return s.length % 2 ? s[mid]! : (s[mid - 1]! + s[mid]!) / 2
}

/** 1.4826 scales MAD to a standard deviation; a flat series must not give infinity. */
export function robustZ(value: number, samples: number[]): { z: number; mid: number } {
  const mid = median(samples)
  const mad = median(samples.map((s) => Math.abs(s - mid)))
  return { z: (value - mid) / Math.max(1.4826 * mad, 0.02 * mid, 1), mid }
}

class Region {
  private normal: number[] = []
  private fails = 0
  private passes = 0
  private slow = 0
  private fast = 0
  isDown = false
  isSlow = false
  value = 0
  baseline = 0
  seenAt = 0

  /** False for a check that is not newer than the last one: it was counted already. */
  add(c: Sample): boolean {
    if (c.at <= this.seenAt) return false
    this.seenAt = c.at
    if (!c.ok) {
      this.passes = 0
      if (++this.fails >= FAIL_STREAK) this.isDown = true
      return true // latency of a failed request says nothing about speed
    }
    this.fails = 0
    if (++this.passes >= RECOVERY_STREAK) this.isDown = false
    this.addLatency(c.ms)
    return true
  }

  private addLatency(ms: number) {
    this.value = ms
    if (this.normal.length < MIN_SAMPLES) return void this.normal.push(ms)
    const { z, mid } = robustZ(ms, this.normal)
    this.baseline = mid
    if (z > Z_THRESHOLD && ms > mid * MIN_RATIO && ms > mid + MIN_DELTA_MS) {
      // Slow checks stay out of the baseline, or the incident would close itself.
      this.fast = 0
      if (++this.slow >= SLOW_STREAK) this.isSlow = true
      if (this.slow >= ADOPT_AFTER) {
        this.normal = [ms]
        this.slow = 0
        this.isSlow = false
      }
      return
    }
    this.normal.push(ms)
    if (this.normal.length > WINDOW) this.normal.shift()
    this.slow = 0
    if (++this.fast >= RECOVERY_STREAK) this.isSlow = false
  }
}

export class Detector {
  private monitors = new Map<number, Map<string, Region>>()
  private active = new Map<string, number>()

  /** Remembers an incident opened before a restart, so it can be cleared. */
  restore(monitorId: number, kind: Kind, at: number) {
    this.active.set(`${monitorId} ${kind}`, at)
  }

  /** Feeds history without producing events. */
  warmUp = (c: Sample) => this.region(c).add(c)

  forget(monitorId: number) {
    this.monitors.delete(monitorId)
    for (const kind of ['down', 'latency']) this.active.delete(`${monitorId} ${kind}`)
  }

  private region(c: Sample): Region {
    if (!this.monitors.has(c.monitorId)) this.monitors.set(c.monitorId, new Map())
    const regions = this.monitors.get(c.monitorId)!
    if (!regions.has(c.region)) regions.set(c.region, new Region())
    return regions.get(c.region)!
  }

  add(c: Sample): Anomaly[] {
    if (!this.region(c).add(c)) return []
    const regions = this.monitors.get(c.monitorId)!
    for (const [name, r] of regions) if (c.at - r.seenAt > REGION_TTL) regions.delete(name)
    const names = [...regions.keys()].sort()
    const down = names.filter((n) => regions.get(n)!.isDown)
    const slow = names.filter((n) => regions.get(n)!.isSlow && !regions.get(n)!.isDown)
    return [...this.evaluate(c, 'down', down, regions), ...this.evaluate(c, 'latency', slow, regions)]
  }

  private evaluate(c: Sample, kind: Kind, bad: string[], regions: Map<string, Region>): Anomaly[] {
    const key = `${c.monitorId} ${kind}`
    const announced = this.active.get(key)
    if (bad.length * 2 >= regions.size) {
      // Repeating is harmless, and it reopens an incident that was closed too early.
      if (announced !== undefined && c.at - announced < REANNOUNCE) return []
      this.active.set(key, c.at)
      const own = bad.map((n) => regions.get(n)!)
      const value = kind === 'latency' ? median(own.map((r) => r.value)) : 0
      return [{ type: 'opened', monitorId: c.monitorId, kind, at: c.at, regions: bad, value: round(value), baseline: round(median(own.map((r) => r.baseline))) }]
    }
    if (announced === undefined || bad.length) return [] // waits until every region recovers
    this.active.delete(key)
    return [{ type: 'cleared', monitorId: c.monitorId, kind, at: c.at, regions: [], value: 0, baseline: 0 }]
  }
}

const round = (v: number) => Math.round(v * 10) / 10
