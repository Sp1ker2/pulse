/** Reports and forecasts: analytics/pulse_analytics/stats.py. */

/** A measurement and the number of checks it stands for. */
export interface Weighted { ms: number; n: number }

/** percentile_cont of PostgreSQL, as if every row was written n times. */
export function percentiles(rows: Weighted[], ...shares: number[]): (number | null)[] {
  const sorted = [...rows].sort((a, b) => a.ms - b.ms)
  const total = sorted.reduce((sum, r) => sum + r.n, 0)
  if (!total) return shares.map(() => null)
  const value = (place: number) => {
    let seen = 0
    return sorted.find((r) => (seen += r.n) > place)!.ms
  }
  return shares.map((p) => {
    const at = p * (total - 1)
    const low = value(Math.floor(at))
    return low + (value(Math.ceil(at)) - low) * (at % 1)
  })
}

/** Damped Holt's linear trend. The band comes from one-step errors and widens with the horizon. */
export function holtForecast(values: number[], steps: number, alpha = 0.3, beta = 0.05, damping = 0.9): { value: number; low: number; high: number }[] {
  if (values.length < 10) throw new Error('at least 10 points are required')
  let [level, trend, squares] = [values[0]!, 0, 0]
  for (const v of values.slice(1)) {
    const predicted = level + damping * trend
    squares += (v - predicted) ** 2
    const next = predicted + alpha * (v - predicted)
    trend = beta * (next - level) + (1 - beta) * damping * trend
    level = next
  }
  const sigma = Math.sqrt(squares / (values.length - 1))
  let value = level
  return Array.from({ length: steps }, (_, i) => {
    value += trend * damping ** (i + 1)
    const half = 1.96 * sigma * Math.sqrt(1 + i * alpha ** 2)
    return { value: Math.max(value, 0), low: Math.max(value - half, 0), high: Math.max(value + half, 0) }
  })
}

/** Share of the error budget left, in percent. Negative means overspent. */
export function errorBudget(total: number, failed: number, slo = 99.9): number {
  const allowed = (total * (100 - slo)) / 100
  return allowed ? Math.round((1 - failed / allowed) * 1000) / 10 : 100
}
