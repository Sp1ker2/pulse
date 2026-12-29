import { describe, expect, it } from 'vitest'
import { check, nextRun } from '@sim/checker'
import { Detector, robustZ } from '@sim/detector'
import { DAY, HOUR, Metrics, MINUTE } from '@sim/metrics'
import { type Answer, type LiveEvent, PulseServer, type Saved, seed } from '@sim/server'
import { errorBudget, holtForecast, percentiles } from '@sim/stats'
import { DEMO_HOST, isPublic, validURL, type World } from '@sim/target'
import { judge, PAUSES } from '@sim/webhooks'

/** The same numbers every time. */
function dice(seed: number) {
  let a = seed
  return () => {
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}
const START = Date.parse('2026-01-01T12:00:00Z')

describe('detector, the same cases as in analytics/tests', () => {
  const REGIONS = ['fra', 'nyc', 'sgp', 'syd']
  class Rounds {
    detector = new Detector()
    now = START
    private random: () => number
    constructor(n = 1) { this.random = dice(n) }
    run(rounds: number, { ms = 100, ok = true, broken = REGIONS } = {}) {
      const events = []
      for (let i = 0; i < rounds; i++) {
        this.now += 3000
        for (const region of REGIONS) {
          const hit = broken.includes(region)
          const noise = Math.exp(0.15 * Math.sqrt(-2 * Math.log(1 - this.random())) * Math.cos(2 * Math.PI * this.random()))
          events.push(...this.detector.add({ monitorId: 1, region, at: this.now, ok: ok || !hit, ms: (hit ? ms : 100) * noise }))
        }
      }
      return events
    }
    kinds = (...args: Parameters<Rounds['run']>) => this.run(...args).map((e) => `${e.type} ${e.kind}`)
  }
  const warm = () => { const r = new Rounds(); r.run(40); return r }

  it('is silent on normal noise', () => {
    for (let n = 0; n < 10; n++) expect(new Rounds(n).kinds(2000)).toEqual([])
  })
  it('opens and clears one incident on a slowdown', () => {
    const r = warm()
    const events = r.run(5, { ms: 900 })
    expect(events.map((e) => e.type + e.kind)).toEqual(['openedlatency'])
    expect(events[0]!.at - START).toBeLessThanOrEqual(3000 * 43)
    expect(events[0]!.value).toBeGreaterThan(5 * events[0]!.baseline)
    expect(r.kinds(10)).toEqual(['cleared latency'])
  })
  it('calls an outage down, not latency', () => {
    const r = warm()
    expect(r.kinds(4, { ok: false })).toEqual(['opened down'])
    expect(r.kinds(5)).toEqual(['cleared down'])
  })
  it('does not trust a single region', () => expect(warm().kinds(20, { ok: false, broken: ['syd'] })).toEqual([]))
  it('repeats an active anomaly', () => expect(warm().kinds(25, { ok: false })).toEqual(Array(3).fill('opened down')))
  it('clears an incident restored after a restart', () => {
    const r = new Rounds()
    r.detector.restore(1, 'down', START)
    expect(r.kinds(5)).toContain('cleared down')
  })
  it('survives a flat series', () => {
    const { z, mid } = robustZ(101, Array(20).fill(100))
    expect(mid).toBe(100)
    expect(z).toBeLessThan(1)
  })
  it('counts a check once', () => {
    const d = new Detector()
    const sample = { monitorId: 1, region: 'fra', at: START, ok: false, ms: 5 }
    d.warmUp(sample)
    expect(d.add(sample)).toEqual([])
  })
})

describe('stats', () => {
  it('forecasts as the Python code', () => {
    for (const f of holtForecast(Array(30).fill(50), 5)) for (const v of Object.values(f)) expect(v).toBeCloseTo(50)
    const out = holtForecast(Array.from({ length: 60 }, (_, i) => i + (i % 2)), 10)
    expect(out.at(-1)!.value).toBeGreaterThan(out[0]!.value)
    expect(out[0]!.value).toBeGreaterThan(50)
    expect(out.at(-1)!.high - out.at(-1)!.low).toBeGreaterThan(out[0]!.high - out[0]!.low)
    expect(() => holtForecast([1, 1, 1], 5)).toThrow()
  })
  it('counts the error budget', () => expect([0, 5, 20].map((failed) => errorBudget(10_000, failed))).toEqual([100, 50, -100]))
  it('takes percentiles as if every row was repeated', () => {
    expect(percentiles([{ ms: 10, n: 1 }, { ms: 20, n: 1 }], 0.5)).toEqual([15])
    expect(percentiles([{ ms: 20, n: 3 }, { ms: 10, n: 1 }], 0, 0.5, 1)).toEqual([10, 20, 20])
    expect(percentiles([], 0.5)).toEqual([null])
  })
})

it('thins out old checks and keeps their number', () => {
  const m = new Metrics()
  const end = START + 3 * HOUR
  for (let at = START; at < end; at += 3000) m.add({ time: at, region: 'fra', ok: at % 60_000 !== 0, latencyMs: 100 })
  expect(m.size).toBeLessThan(3000) // of 3600
  const day = m.day(end)
  expect(day.reduce((sum, b) => sum + b.total, 0)).toBe(3600)
  expect(day.reduce((sum, b) => sum + b.ok, 0)).toBe(3600 - 180)
  const points = m.series(end, DAY, 10 * MINUTE)
  expect([points.reduce((sum, p) => sum + p.total, 0), points.reduce((sum, p) => sum + p.errors, 0)]).toEqual([3600, 180])
  expect(new Metrics(m.save()).day(end)).toEqual(day)
})

describe('checks', () => {
  const w: World = { now: () => START, random: dice(3) }
  const target = (over: object) => ({ id: 1, url: `http://${DEMO_HOST}/svc/checkout`, intervalS: 3, timeoutMs: 5000, expectedStatus: 200, regions: ['fra'], enabled: true, ...over })
  it('plans from the planned time without a burst', () => {
    expect(nextRun(1000, 1200, 3000)).toBe(4000)
    expect(nextRun(1000, 90_000, 3000)).toBe(93_000)
  })
  it('knows the reason of a failure', () => {
    const why = (over: object) => check(w, target(over), 'fra', START, [{ service: 'auth', mode: 'latency', from: 0, until: Infinity }]).error
    expect(why({})).toBe('')
    expect(why({ url: `http://${DEMO_HOST}/svc/auth`, timeoutMs: 300 })).toBe('timeout')
    expect(why({ url: 'https://example.com/503' })).toBe('unexpected status')
    expect(why({ url: 'http://192.168.0.1/' })).toBe('address not allowed')
    expect(why({ url: 'http://example.com/', expectedStatus: 204 })).toBe('unexpected status')
  })
  it('hides a failure that ends before the retry', () => {
    expect(check(w, target({}), 'fra', START, [{ service: 'checkout', mode: 'errors', from: 0, until: START + 200 }]).ok).toBe(true)
  })
  it('judges addresses as netguard', () => {
    for (const bad of ['ftp://a.b', 'http://u:p@a.b', 'nonsense', `http://a.b/${'x'.repeat(2050)}`]) expect(validURL(bad), bad).toBe(false)
    for (const host of ['127.0.0.1', '10.1.1.1', '172.20.0.1', '169.254.169.254', '100.64.0.1', '[::1]', '[fd00::1]', 'localhost', 'db.internal']) expect(isPublic(host), host).toBe(false)
    for (const host of ['8.8.8.8', '172.32.0.1', 'example.com', '[2606:4700::1]']) expect(isPublic(host), host).toBe(true)
  })
})

it('repeats a webhook for a day and then gives up', () => {
  const no = { status: 503, ms: 10, error: '' }
  expect(PAUSES.map((_, i) => judge(i + 1, no).wait)).toEqual(PAUSES)
  expect(judge(PAUSES.length + 1, no)).toMatchObject({ status: 'failed', error: 'status 503' })
  expect(judge(1, { ...no, status: 410 })).toMatchObject({ status: 'failed', gone: true })
  expect(judge(1, { ...no, status: 204 }).status).toBe('delivered')
})

describe('server', () => {
  const past = seed({ now: () => START, random: dice(5) }) // slow to make, so shared
  function open(saved: Saved = structuredClone(past), at = START) {
    const clock = { now: at }
    const events: LiveEvent[] = []
    let closed = 0
    const server = new PulseServer({ now: () => clock.now, random: dice(9) }, saved, (e) => events.push(e), () => closed++)
    const call = async (method: string, path: string, body?: unknown) => (await server.answer({ method, path, body })) as Answer & { body: any } // eslint-disable-line
    const run = (seconds: number) => { for (let i = 0; i < seconds * 10; i++) { clock.now += 100; server.tick() } }
    return { server, clock, events, call, run, closed: () => closed, incidents: () => events.filter((e) => e.type === 'incident').map((e) => (e.data as { status: string }).status) }
  }
  const input = (over = {}) => ({ name: 'Мій сайт', url: 'https://example.org/', method: 'GET', intervalS: 3, timeoutMs: 5000, expectedStatus: 200, regions: ['fra', 'nyc'], enabled: true, isPublic: false, ...over })

  it('starts with a day of history and a past outage', async () => {
    const { call } = open()
    const { body: list } = await call('GET', '/public/overview')
    expect(list).toHaveLength(6)
    expect(list.every((m: any) => m.state === 'up' && m.url === '' && m.latest.length === 6 && m.bars.length >= 47)).toBe(true)
    expect(list.map((m: any) => m.uptime < 100)).toEqual([false, false, false, true, false, true])
    expect((await call('GET', '/public/incidents')).body).toHaveLength(2)
    expect((await call('GET', `/public/monitors/${list[0].id}/series?range=24h`)).body.length).toBeGreaterThan(140)
  })

  it('gives new names to the demo services of an old save, but not to those renamed by hand', async () => {
    const old = structuredClone(past)
    const [first, second] = old.state.monitors
    first!.name = old.state.audit.find((e) => e.entity === 'monitor' && e.entityId === first!.id)!.details['name'] = 'Old'
    second!.name = 'Mine'
    const { body } = await open(old).call('GET', '/public/overview')
    expect(body.slice(0, 2).map((m: any) => m.name)).toEqual(['Оплата', 'Mine'])
  })

  it('finds a broken service, tells everybody and closes the incident', async () => {
    const p = open()
    p.run(5)
    const id = (await p.call('GET', '/public/overview')).body[0].id
    expect((await p.call('POST', '/public/chaos', { monitorId: id, mode: 'errors' })).status).toBe(202)
    p.run(12)
    expect(p.incidents()).toEqual(['open'])
    expect((await p.call('GET', '/public/overview')).body[0].state).toBe('down')
    p.run(45)
    expect(p.incidents()).toEqual(['open', 'resolved'])
    await p.call('POST', '/auth/demo')
    const [hook] = (await p.call('GET', '/webhooks')).body
    expect((await p.call('GET', `/webhooks/${hook.id}/deliveries`)).body.map((d: any) => `${d.type} ${d.status}`)).toEqual(['incident.resolved delivered', 'incident.open delivered'])
  })

  it('notices a slow service too', async () => {
    const p = open()
    p.run(20)
    const id = (await p.call('GET', '/public/overview')).body[2].id
    await p.call('POST', '/public/chaos', { monitorId: id, mode: 'latency' })
    p.run(70)
    expect(p.events.filter((e) => e.type === 'incident').map((e) => (e.data as any).kind)).toEqual(['latency', 'latency'])
    expect(p.incidents()).toEqual(['open', 'resolved'])
  })

  it('lets nobody in without a role', async () => {
    const p = open()
    expect((await p.call('GET', '/monitors')).status).toBe(401)
    await p.call('POST', '/auth/demo')
    const create = (email: string, role: string) => p.call('POST', '/users', { email, role, password: 'long password' })
    expect((await create('Eva@site.ru', 'editor')).status).toBe(201)
    expect((await create('eva@site.ru', 'editor')).status).toBe(409)
    expect((await p.call('POST', '/users', { email: 'b@c.de', role: 'viewer', password: 'short' })).status).toBe(422)
    expect(JSON.stringify(p.server.save(false))).not.toContain('long password')
    expect((await p.call('POST', '/auth/login', { email: 'eva@site.ru', password: 'wrong password' })).status).toBe(401)
    const eva = (await p.call('POST', '/auth/login', { email: 'eva@site.ru', password: 'long password' })).body
    expect(eva.role).toBe('editor')
    expect(eva.hash).toBeUndefined()
    expect((await p.call('GET', '/webhooks')).status).toBe(403)
    const shop = (await p.call('GET', '/monitors')).body[0]
    expect((await p.call('DELETE', `/monitors/${shop.id}`)).body.error.code).toBe('public_monitor')
    expect((await p.call('POST', '/monitors', input({ isPublic: true }))).body.isPublic).toBe(false)
    p.clock.now += 9 * HOUR
    expect((await p.call('GET', '/auth/me')).status).toBe(401)
    expect(p.closed()).toBe(0)
  })

  it('checks a monitor of the visitor and hides it from guests', async () => {
    const p = open()
    await p.call('POST', '/auth/demo')
    for (const [bad, message] of [[{ name: ' ' }, 'Назва'], [{ url: 'ftp://a.b' }, 'http'], [{ intervalS: 1 }, 'Інтервал'], [{ regions: [] }, 'регіон']] as const) {
      const answer = await p.call('POST', '/monitors', input(bad))
      expect(answer.status).toBe(422)
      expect(answer.body.error.message).toContain(message)
    }
    const { id } = (await p.call('POST', '/monitors', input({ url: 'https://example.org/503' }))).body
    expect((await p.call('GET', `/monitors/${id}/report`)).status).toBe(404)
    p.run(10)
    expect((await p.call('GET', '/monitors')).body.at(-1).state).toBe('down')
    expect((await p.call('GET', '/public/overview')).body).toHaveLength(6)
    expect((await p.call('GET', `/public/monitors/${id}/series?range=1h`)).status).toBe(404)
    const [incident] = (await p.call('GET', '/incidents?status=active&before=0')).body
    expect((await p.call('POST', `/incidents/${incident.id}/ack`)).body.status).toBe('acknowledged')
    expect((await p.call('POST', `/incidents/${incident.id}/ack`)).status).toBe(409)
    await p.call('PUT', `/monitors/${id}`, input({ enabled: false }))
    expect((await p.call('GET', `/incidents/${incident.id}/events`)).body.map((e: any) => `${e.status} ${e.actor}`)).toEqual(['open detector', 'acknowledged demo@pulse.local', 'resolved detector'])
    expect((await p.call('DELETE', `/monitors/${id}`)).status).toBe(204)
    p.run(10)
    expect((await p.call('GET', '/monitors')).body).toHaveLength(6)
    p.events.length = 0
    await p.call('POST', '/auth/logout')
    expect(p.closed()).toBe(1)
  })

  it('makes a report and a forecast', async () => {
    const p = open()
    await p.call('POST', '/auth/demo')
    const id = (await p.call('GET', '/monitors')).body[3].id
    const report = (await p.call('GET', `/monitors/${id}/report`)).body
    expect(report).toMatchObject({ incidents: 1, mttrSeconds: 600 })
    expect(report.regions).toHaveLength(6)
    expect(report.checks).toBeGreaterThan(8600)
    expect(report.p50).toBeLessThan(report.p95)
    expect(report.errorBudget).toBeLessThan(0)
    const { history, forecast } = (await p.call('GET', `/monitors/${id}/forecast`)).body
    expect(history.length).toBeGreaterThanOrEqual(59)
    expect(forecast).toHaveLength(15)
  })

  it('retries a webhook, gives up and starts again when asked', async () => {
    const p = open()
    await p.call('POST', '/auth/demo')
    const { id, secret } = (await p.call('POST', '/webhooks', { url: 'https://example.com/500' })).body
    expect(secret).toMatch(/^whsec_.{44}$/)
    expect(JSON.stringify((await p.call('GET', '/webhooks')).body)).not.toContain('whsec_')
    await p.call('POST', `/webhooks/${id}/test`)
    const last = async () => (await p.call('GET', `/webhooks/${id}/deliveries`)).body[0]
    p.run(2)
    expect(await last()).toMatchObject({ status: 'pending', attempts: 1, error: 'status 500' })
    for (const pause of PAUSES) { p.clock.now += pause; p.run(1.1) }
    await p.call('POST', '/auth/demo') // the session has ended in the meantime
    expect(await last()).toMatchObject({ status: 'failed', attempts: 8 })
    expect((await p.call('POST', `/deliveries/${(await last()).id}/retry`)).status).toBe(202)
    expect(await last()).toMatchObject({ status: 'pending', attempts: 0 })
    const gone = (await p.call('POST', '/webhooks', { url: 'https://example.com/410' })).body.id
    await p.call('POST', `/webhooks/${gone}/test`)
    p.run(2)
    expect((await p.call('GET', '/webhooks')).body.at(-1).enabled).toBe(false)
  })

  it('limits how often a service is broken', async () => {
    const p = open()
    const id = (await p.call('GET', '/public/overview')).body[0].id
    const codes = []
    for (let i = 0; i < 7; i++) codes.push((await p.call('POST', '/public/chaos', { monitorId: id, mode: 'errors' })).status)
    expect(codes).toEqual([...Array(6).fill(202), 429])
  })

  it('goes on from a save and closes what was open', async () => {
    const p = open()
    p.run(5)
    const id = (await p.call('GET', '/public/overview')).body[0].id
    await p.call('POST', '/public/chaos', { monitorId: id, mode: 'errors' })
    p.run(12)
    const later = open(structuredClone(p.server.save(true)), p.clock.now + 3 * HOUR)
    expect((await later.call('GET', '/public/overview')).body[0].state).toBe('down')
    later.run(12)
    expect(later.incidents()).toEqual(['resolved'])
    const hour = (await later.call('GET', `/public/monitors/${id}/series?range=1h`)).body
    expect(hour.length).toBeGreaterThan(55) // no hole in the chart
  })
})
