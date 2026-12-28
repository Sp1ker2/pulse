import { expect, test } from 'vitest'
import { dayBars } from './bars'

test('a service added an hour ago does not fill the whole day', () => {
  const now = Date.parse('2026-01-02T10:10:00Z')
  const bars = dayBars([
    { at: '2026-01-02T09:30:00Z', total: 10, ok: 10 },
    { at: '2026-01-02T10:00:00Z', total: 4, ok: 3 },
  ], now)
  expect(bars).toHaveLength(48)
  expect(bars.slice(0, 46).every((b) => b.share === null)).toBe(true)
  expect(bars.slice(46).map((b) => b.share)).toEqual([100, 75])
})
