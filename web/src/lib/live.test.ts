import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Check, Incident, Monitor } from './api'
import { duration, median, percent } from './format'
import { useLive } from './live'

const monitor = (): Monitor => ({
  id: 1, name: 'Оплата', regions: ['fra'], intervalS: 3, demoService: 'checkout', state: 'pending', uptime: 100, latest: [], bars: [],
})
const check = (over: Partial<Check> = {}): Check => ({
  time: '2026-01-01T00:00:10Z', monitorId: 1, region: 'fra', ok: true, statusCode: 200, latencyMs: 50, error: '', ...over,
})
const incident = (over: Partial<Incident> = {}): Incident => ({
  id: 7, monitorId: 1, monitorName: 'Оплата', kind: 'latency', status: 'open', regions: ['fra'], value: 900, baseline: 60,
  openedAt: '2026-01-01T00:00:00Z', resolvedAt: null, ...over,
})

describe('live store', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    useLive().monitors = [monitor()]
  })

  it('keeps the newest check per region', () => {
    const live = useLive()
    live.applyCheck(check())
    live.applyCheck(check({ time: '2026-01-01T00:00:05Z', latencyMs: 999 })) // late delivery
    expect(live.monitors[0]!.latest.map((c) => c.latencyMs)).toEqual([50])
    expect(live.monitors[0]!.state).toBe('up')
  })

  it('stays down until the last incident is resolved', () => {
    const live = useLive()
    live.applyIncident(incident())
    expect(live.monitors[0]!.state).toBe('degraded')
    live.applyIncident(incident({ id: 8, kind: 'down' }))
    expect(live.monitors[0]!.state).toBe('down')
    live.applyIncident(incident({ status: 'resolved' }))
    expect(live.monitors[0]!.state).toBe('down')
    live.applyIncident(incident({ id: 8, kind: 'down', status: 'resolved' }))
    expect(live.monitors[0]!.state).toBe('up')
    expect(live.alarm).toBe(false)
    expect(live.incidents).toHaveLength(2)
  })

  it('stops calling removed listeners', () => {
    const live = useLive()
    const fn = vi.fn()
    const off = live.onCheck(fn)
    live.applyCheck(check())
    off()
    live.applyCheck(check())
    expect(fn).toHaveBeenCalledTimes(1)
  })
})

describe('format', () => {
  it('never rounds availability up to 100%', () => expect(percent(99.996)).toBe('99,99%'))
  it('formats duration', () => expect(duration('2026-01-01T00:00:00Z', '2026-01-01T01:02:03Z')).toBe('1 год 2 хв'))
  it('finds median', () => expect([median([3, 1, 2]), median([4, 1, 2, 3]), median([])]).toEqual([2, 2.5, null]))
})
