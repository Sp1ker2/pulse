/**
 * The API of the core for a page without a server: the same rules, messages
 * and codes as core/internal/httpapi, one visitor, no internet.
 */
import { Checker, type Target } from './checker'
import { type Anomaly, Detector, type Kind } from './detector'
import { type Check, type Columns, count, DAY, groups, HOUR, iso, MINUTE, REGIONS } from './metrics'
import { errorBudget, holtForecast, percentiles } from './stats'
import { DEMO_HOST, type Fault, SERVICES, validURL, type World } from './target'
import { deliver, type Delivery, type Webhook } from './webhooks'

type Role = 'viewer' | 'editor' | 'admin'
type Status = 'open' | 'acknowledged' | 'resolved'
interface User { id: number; email: string; role: Role; createdAt: string; hash: string }
interface MonitorInput { name: string; url: string; method: string; intervalS: number; timeoutMs: number; expectedStatus: number; regions: string[]; enabled: boolean; isPublic: boolean }
interface Monitor extends MonitorInput, Target { demoService: string | null; createdAt: string }
interface Incident { id: number; monitorId: number; kind: Kind; status: Status; regions: string[]; value: number; baseline: number; openedAt: string; resolvedAt: string | null; events: { at: string; status: Status; actor: string }[] }
interface Audit { id: number; at: string; actor: string; action: string; entity: string; entityId: number; details: Record<string, unknown> }

export interface State {
  lastId: number
  session: { userId: number; until: number } | null
  users: User[]
  monitors: Monitor[]
  incidents: Incident[]
  webhooks: Webhook[]
  deliveries: Delivery[]
  audit: Audit[]
  faults: Fault[]
  latest: Check[]
  tickedAt: number
}
export type Saved = { state: State; checks: Map<number, Columns> }
export interface Call { method: string; path: string; body?: unknown }
export interface Answer { status: number; body: unknown }
export type LiveEvent = { type: 'check' | 'incident'; data: unknown }

export const DEMO_EMAIL = 'demo@pulse.local'
const [MAX_MONITORS, MAX_WEBHOOKS, KEPT] = [30, 10, 500]
const FAULT_MS = 40_000
const SESSION_MS = 8 * HOUR
const RANK: Record<Role, number> = { viewer: 1, editor: 2, admin: 3 }
const RANGES: Record<string, [span: number, step: number]> = { '15m': [15 * MINUTE, 10_000], '1h': [HOUR, 30_000], '24h': [DAY, 10 * MINUTE] }

class Refusal extends Error {
  constructor(readonly status: number, readonly code: string, message: string) {
    super(message)
  }
}
const fail = (status: number, code: string, message: string): never => {
  throw new Refusal(status, code, message)
}
const invalid = (message: string) => fail(422, 'validation', message)
const missing = () => fail(404, 'not_found', 'Об’єкт не знайдено')
const conflict = () => fail(409, 'conflict', 'Об’єкт уже змінено або він існує')

/** The first visit: six demo services and a day of history, as in core/cmd/core/seed.go. */
export function seed(w: World): Saved {
  const now = w.now()
  const state: State = { lastId: 0, session: null, users: [], monitors: [], incidents: [], webhooks: [], deliveries: [], audit: [], faults: [], latest: [], tickedAt: now }
  const id = () => ++state.lastId
  const at = iso(now - DAY)
  const note = (action: string, entity: string, entityId: number, details: Record<string, unknown>) => state.audit.push({ id: id(), at, actor: 'system', action, entity, entityId, details })
  // The visitor is alone here, so the demo account may do everything.
  const user: User = { id: id(), email: DEMO_EMAIL, role: 'admin', createdAt: at, hash: '' }
  state.users.push(user)
  note('create', 'user', user.id, { email: user.email, role: user.role })
  for (const s of SERVICES) {
    const m: Monitor = { id: id(), name: s.name, url: `http://${DEMO_HOST}/svc/${s.key}`, method: 'GET', intervalS: 3, timeoutMs: 5000, expectedStatus: 200, regions: REGIONS, enabled: true, isPublic: true, demoService: s.key, createdAt: at }
    state.monitors.push(m)
    note('create', 'monitor', m.id, { name: m.name, url: m.url })
    if (!s.flaky) continue
    const from = now - Math.floor(2 + w.random() * 20) * HOUR
    state.faults.push({ service: s.key, mode: 'errors', from, until: from + 9 * MINUTE })
  }
  state.faults.sort((a, b) => a.from - b.from)
  for (const f of state.faults) {
    const [opened, closed] = [iso(f.from + MINUTE), iso(f.until + 2 * MINUTE)]
    state.incidents.push({
      id: id(), monitorId: state.monitors.find((m) => m.demoService === f.service)!.id, kind: 'down', status: 'resolved', regions: [...REGIONS].sort(), value: 0, baseline: 0, openedAt: opened, resolvedAt: closed,
      events: [{ at: opened, status: 'open', actor: 'detector' }, { at: closed, status: 'resolved', actor: 'detector' }],
    })
  }
  state.webhooks.push({ id: id(), url: 'https://example.com/pulse', enabled: true, createdAt: at })
  note('create', 'webhook', state.lastId, {})

  const checker = new Checker(w, new Map(), [])
  for (const m of state.monitors) checker.fill(m, now - DAY, state.faults)
  state.faults = []
  return save(state, checker)
}

function save(state: State, checker: Checker, checks = true): Saved {
  state.latest = [...checker.latest.values()].flatMap((regions) => [...regions.values()])
  return { state, checks: checks ? new Map([...checker.metrics].map(([id, m]) => [id, m.save()])) : new Map() }
}

export class PulseServer {
  private state: State
  private checker: Checker
  private detector = new Detector()
  private used = new Map<string, number[]>()
  private sentAt = 0

  constructor(private w: World, saved: Saved, private publish: (e: LiveEvent) => void, private closeStreams: () => void = () => {}) {
    this.state = saved.state
    this.rename()
    this.checker = new Checker(w, saved.checks, saved.state.latest)
    this.wake(this.state.tickedAt)
  }

  /** A save made before may hold old names of the demo services. A name changed by hand stays. */
  private rename() {
    for (const s of SERVICES) {
      const m = this.state.monitors.find((one) => one.demoService === s.key)
      const made = this.state.audit.find((e) => e.actor === 'system' && e.action === 'create' && e.entity === 'monitor' && e.entityId === m?.id)
      if (m && made && made.details['name'] === m.name) made.details = { ...made.details, name: (m.name = s.name) }
    }
  }

  /** After a start or a long sleep: fills the hole and learns the baseline again. */
  private wake(from: number) {
    const now = this.w.now()
    this.detector = new Detector()
    for (const m of this.state.monitors) {
      const metrics = this.checker.of(m.id)
      if (now - from > MINUTE) this.checker.fill(m, from, this.state.faults)
      if (m.enabled) for (const r of metrics.rows(now - 15 * MINUTE)) this.detector.warmUp({ monitorId: m.id, region: r.region, at: r.time, ok: r.ok, ms: r.ms })
    }
    for (const i of this.state.incidents) if (i.status !== 'resolved') this.detector.restore(i.monitorId, i.kind, now)
  }

  /** A small state is saved often, the checks more rarely. */
  save = (checks: boolean) => save(this.state, this.checker, checks)

  tick() {
    const { state } = this
    const now = this.w.now()
    if (now - state.tickedAt > MINUTE) this.wake(state.tickedAt)
    state.tickedAt = now
    state.faults = state.faults.filter((f) => f.until > now)
    for (const c of this.checker.tick(state.monitors, state.faults)) {
      const m = state.monitors.find((one) => one.id === c.monitorId)!
      this.say('check', { ...c, time: iso(c.time), public: m.isPublic }, m.isPublic)
      for (const a of this.detector.add({ monitorId: c.monitorId, region: c.region, at: c.time, ok: c.ok, ms: c.latencyMs })) this.hear(a)
    }
    if (now - this.sentAt < 1000) return
    this.sentAt = now
    deliver(this.w, state.webhooks, state.deliveries, (hook) => {
      hook.enabled = false
      this.audit('system', 'disable', 'webhook', hook.id, {})
    })
  }

  /** Guests see only what is public. */
  private say(type: LiveEvent['type'], data: unknown, isPublic: boolean) {
    if (isPublic || this.user()) this.publish({ type, data })
  }

  // ---- incidents

  private hear(a: Anomaly) {
    const own = this.state.incidents.find((i) => i.monitorId === a.monitorId && i.kind === a.kind && i.status !== 'resolved')
    if (a.type === 'cleared') return void (own && this.move(own, 'resolved', 'detector'))
    if (own || !this.state.monitors.some((m) => m.id === a.monitorId && m.enabled)) return
    const incident: Incident = { id: this.id(), monitorId: a.monitorId, kind: a.kind, status: 'open', regions: a.regions, value: a.value, baseline: a.baseline, openedAt: iso(a.at), resolvedAt: null, events: [] }
    this.state.incidents.push(incident)
    trim(this.state.incidents, (i) => i.status === 'resolved')
    this.tell(incident, 'detector')
  }

  private move(i: Incident, status: Status, actor: string) {
    if (i.status === 'resolved' || i.status === status) conflict()
    i.status = status
    if (status === 'resolved') i.resolvedAt = iso(this.w.now())
    if (actor !== 'detector') this.audit(actor, status, 'incident', i.id, { monitor: this.shown(i).monitorName })
    this.tell(i, actor)
  }

  private tell(i: Incident, actor: string) {
    i.events.push({ at: iso(this.w.now()), status: i.status, actor })
    for (const h of this.state.webhooks) if (h.enabled) this.enqueue(h, `incident.${i.status}`)
    const data = this.shown(i)
    this.say('incident', data, data.public)
  }

  private shown({ events: _, ...i }: Incident) {
    const m = this.state.monitors.find((one) => one.id === i.monitorId)!
    return { ...i, monitorName: m.name, public: m.isPublic }
  }

  /** Nobody will check this monitor any more, so nothing else would close them. */
  private closeIncidents(id: number) {
    for (const i of this.state.incidents) if (i.monitorId === id && i.status !== 'resolved') this.move(i, 'resolved', 'detector')
    this.detector.forget(id)
  }

  private enqueue(h: Webhook, type: string) {
    const at = iso(this.w.now())
    this.state.deliveries.push({ id: this.id(), webhookId: h.id, type, status: 'pending', attempts: 0, nextAt: at, error: '', createdAt: at })
    trim(this.state.deliveries, (d) => d.status !== 'pending')
  }

  // ---- requests

  async answer(call: Call): Promise<Answer> {
    try {
      const body = await withoutPassword(call.body)
      return this.route(call.method, call.path, body)
    } catch (e) {
      if (e instanceof Refusal) return { status: e.status, body: { error: { code: e.code, message: e.message } } }
      throw e
    }
  }

  private route(method: string, address: string, body: Record<string, unknown>): Answer {
    const url = new URL(address, 'http://pulse')
    const query = url.searchParams
    const [root, , action] = url.pathname.slice(1).split('/')
    const what = `${method} ${url.pathname.replace(/\/\d+(?=\/|$)/, '/:id')}`
    const id = Number(/\/(\d+)(\/|$)/.exec(url.pathname)?.[1])
    const { state } = this
    const ok = (value: unknown, status = 200): Answer => ({ status, body: value })
    const before = Number(query.get('before')) || Infinity

    switch (what) {
      case 'POST /auth/login': {
        this.limit('login', 10)
        const user = state.users.find((u) => u.hash && u.hash === body['password'] && u.email === String(body['email']).trim().toLowerCase())
        return ok(this.enter(user ?? fail(401, 'bad_credentials', 'Неправильна пошта або пароль')))
      }
      case 'POST /auth/demo':
        this.limit('demo', 20)
        return ok(this.enter(state.users.find((u) => u.email === DEMO_EMAIL)!))
      case 'POST /auth/logout':
        state.session = null
        this.closeStreams()
        return ok(null, 204)
      case 'GET /auth/me':
        return ok(open(this.need('viewer')))

      case 'GET /public/overview':
        return ok(state.monitors.filter((m) => m.isPublic && m.enabled).map((m) => ({ ...this.summary(m), url: '' })))
      case 'GET /public/monitors/:id/series':
        if (!this.monitor(id).isPublic) missing()
        return ok(this.series(id, query.get('range')))
      case 'GET /public/incidents':
        return ok(state.incidents.map((i) => this.shown(i)).filter((i) => i.public).reverse().slice(0, 20))
      case 'POST /public/chaos':
        return ok(this.chaos(Number(body['monitorId']), body['mode']), 202)
    }

    const user = this.need(root === 'webhooks' || root === 'deliveries' || root === 'users' || root === 'audit' ? 'admin' : method === 'GET' ? 'viewer' : 'editor')
    switch (what) {
      case 'GET /monitors':
        return ok(state.monitors.map((m) => this.summary(m)))
      case 'POST /monitors': {
        const input = monitorInput(body)
        if (state.monitors.length >= MAX_MONITORS) fail(409, 'limit', `Максимум моніторів: ${MAX_MONITORS}`)
        const m: Monitor = { ...input, isPublic: input.isPublic && user.role === 'admin', id: this.id(), demoService: null, createdAt: iso(this.w.now()) }
        state.monitors.push(m)
        this.audit(user.email, 'create', 'monitor', m.id, { name: m.name, url: m.url })
        return ok(m, 201)
      }
      case 'PUT /monitors/:id': {
        const input = monitorInput(body)
        const m = this.monitor(id)
        if (user.role !== 'admin' && (m.isPublic || input.isPublic)) fail(403, 'public_monitor', 'Публічні монітори змінює лише адміністратор')
        Object.assign(m, input)
        this.audit(user.email, 'update', 'monitor', id, { name: m.name, enabled: m.enabled })
        if (!m.enabled) this.closeIncidents(id)
        return ok(m)
      }
      case 'DELETE /monitors/:id': {
        const m = this.monitor(id)
        if (user.role !== 'admin' && m.isPublic) fail(403, 'public_monitor', 'Публічні монітори видаляє лише адміністратор')
        this.closeIncidents(id)
        this.checker.forget(id)
        state.incidents = state.incidents.filter((i) => i.monitorId !== id)
        state.monitors = state.monitors.filter((one) => one !== m)
        this.audit(user.email, 'delete', 'monitor', id, { name: m.name })
        return ok(null, 204)
      }
      case 'GET /monitors/:id/series':
        return ok(this.series(id, query.get('range')))
      case 'GET /monitors/:id/report':
        return ok(this.report(id))
      case 'GET /monitors/:id/forecast':
        return ok(this.forecast(id))

      case 'GET /incidents': {
        const status = query.get('status') ?? ''
        if (!['', 'active', 'open', 'acknowledged', 'resolved'].includes(status)) fail(400, 'bad_status', 'Невідомий статус')
        const fits = (i: Incident) => !status || i.status === status || (status === 'active' && i.status !== 'resolved')
        const monitor = Number(query.get('monitor'))
        return ok(state.incidents.filter((i) => fits(i) && (!monitor || i.monitorId === monitor) && i.id < before).reverse().slice(0, 50).map((i) => this.shown(i)))
      }
      case 'GET /incidents/:id/events':
        return ok(state.incidents.find((i) => i.id === id)?.events ?? [])
      case 'POST /incidents/:id/ack':
      case 'POST /incidents/:id/resolve': {
        const incident = state.incidents.find((i) => i.id === id) ?? missing()
        this.move(incident, action === 'ack' ? 'acknowledged' : 'resolved', user.email)
        return ok(this.shown(incident))
      }

      case 'GET /webhooks':
        return ok(state.webhooks)
      case 'POST /webhooks': {
        const address = String(body['url'] ?? '').trim()
        if (!validURL(address)) invalid('Потрібна адреса http(s) без логіна й пароля')
        if (state.webhooks.length >= MAX_WEBHOOKS) fail(409, 'limit', `Максимум адрес: ${MAX_WEBHOOKS}`)
        const hook: Webhook = { id: this.id(), url: address, enabled: true, createdAt: iso(this.w.now()) }
        state.webhooks.push(hook)
        this.audit(user.email, 'create', 'webhook', hook.id, {})
        const key = Array.from({ length: 32 }, () => String.fromCharCode(Math.floor(this.w.random() * 256))).join('')
        return ok({ ...hook, secret: `whsec_${btoa(key)}` }, 201) // shown once and not kept: nothing is signed here
      }
      case 'PUT /webhooks/:id': {
        const hook = this.hook(id)
        hook.enabled = body['enabled'] === true
        this.audit(user.email, hook.enabled ? 'enable' : 'disable', 'webhook', id, {})
        return ok(hook)
      }
      case 'DELETE /webhooks/:id':
        state.webhooks.splice(state.webhooks.indexOf(this.hook(id)), 1)
        state.deliveries = state.deliveries.filter((d) => d.webhookId !== id)
        this.audit(user.email, 'delete', 'webhook', id, {}) // no address: it may have a password inside
        return ok(null, 204)
      case 'POST /webhooks/:id/test':
        this.limit('webhook', 10)
        if (!this.hook(id).enabled) missing()
        this.enqueue(this.hook(id), 'test')
        return ok(null, 202)
      case 'GET /webhooks/:id/deliveries':
        return ok(state.deliveries.filter((d) => d.webhookId === id).reverse().slice(0, 20))
      case 'POST /deliveries/:id/retry': {
        const d = state.deliveries.find((one) => one.id === id && one.status === 'failed') ?? conflict()
        Object.assign(d, { status: 'pending', attempts: 0, nextAt: iso(this.w.now()) })
        return ok(null, 202)
      }

      case 'GET /audit':
        return ok(state.audit.filter((e) => e.id < before).reverse().slice(0, 50))
      case 'GET /users':
        return ok(state.users.map(open))
      case 'POST /users':
        return ok(open(this.createUser(user.email, body)), 201)
      case 'PUT /users/:id/role': {
        const role = roleOf(body['role'])
        if (id === user.id) fail(409, 'own_role', 'Не можна змінювати власну роль')
        const other = state.users.find((u) => u.id === id) ?? missing()
        other.role = role
        this.audit(user.email, 'set_role', 'user', id, { role })
        return ok(null, 204)
      }
    }
    return missing()
  }

  private id = () => ++this.state.lastId
  private monitor = (id: number): Monitor => this.state.monitors.find((m) => m.id === id) ?? missing()
  private hook = (id: number): Webhook => this.state.webhooks.find((h) => h.id === id) ?? missing()

  /** The role is read again for every request, so a change of it works at once. */
  private user(): User | undefined {
    const { session, users } = this.state
    return session && session.until > this.w.now() ? users.find((u) => u.id === session.userId) : undefined
  }

  private need(role: Role): User {
    const user = this.user() ?? fail(401, 'unauthorized', 'Потрібно увійти')
    if (RANK[user.role] < RANK[role]) fail(403, 'forbidden', 'Недостатньо прав')
    return user
  }

  private enter(user: User) {
    this.state.session = { userId: user.id, until: this.w.now() + SESSION_MS }
    return open(user)
  }

  /** At most n calls in a minute. */
  private limit(name: string, n: number) {
    const now = this.w.now()
    const recent = (this.used.get(name) ?? []).filter((at) => at > now - MINUTE)
    if (recent.length >= n) fail(429, 'rate_limited', 'Забагато запитів, спробуйте трохи пізніше')
    this.used.set(name, [...recent, now])
  }

  private audit(actor: string, action: string, entity: string, entityId: number, details: Record<string, unknown>) {
    this.state.audit.push({ id: this.id(), at: iso(this.w.now()), actor, action, entity, entityId, details })
    trim(this.state.audit, () => true)
  }

  private createUser(actor: string, body: Record<string, unknown>): User {
    const email = String(body['email'] ?? '').trim().toLowerCase()
    if (!/^[^@]+@.+$/.test(email) || email.length > 254) invalid('Некоректна пошта')
    if (!body['password']) invalid('Пароль: від 10 до 72 символів')
    const role = roleOf(body['role'])
    if (this.state.users.some((u) => u.email === email)) conflict()
    const user: User = { id: this.id(), email, role, createdAt: iso(this.w.now()), hash: String(body['password']) }
    this.state.users.push(user)
    this.audit(actor, 'create', 'user', user.id, { email, role })
    return user
  }

  /** Breaks one of the demo services for a short time. */
  private chaos(id: number, mode: unknown) {
    this.limit('chaos', 6)
    if (mode !== 'latency' && mode !== 'errors') return fail(400, 'bad_mode', 'mode: latency або errors')
    const service = this.monitor(id).demoService ?? fail(403, 'not_demo', 'Ламати можна лише демо-сервіси')
    const now = this.w.now()
    this.state.faults.push({ service, mode, from: now, until: now + FAULT_MS })
    return { startedAt: iso(now), endsAt: iso(now + FAULT_MS) }
  }

  private summary(m: Monitor) {
    const latest = this.checker.newest(m.id, m.regions).map((c) => ({ ...c, time: iso(c.time) }))
    const bars = this.checker.of(m.id).day(this.w.now())
    const total = bars.reduce((sum, b) => sum + b.total, 0)
    const active = this.state.incidents.filter((i) => i.monitorId === m.id && i.status !== 'resolved')
    const state = !m.enabled ? 'paused' : active.some((i) => i.kind === 'down') ? 'down' : active.length ? 'degraded' : latest.length ? 'up' : 'pending'
    return { ...m, state, uptime: total ? (bars.reduce((sum, b) => sum + b.ok, 0) / total) * 100 : 0, latest, bars }
  }

  private series(id: number, range: string | null) {
    const [span, step] = RANGES[range ?? ''] ?? fail(400, 'bad_range', 'range: 15m, 1h або 24h')
    return this.checker.of(this.monitor(id).id).series(this.w.now(), span, step)
  }

  /** The last 24 hours: availability, percentiles, error budget and mean time to recovery. */
  private report(id: number) {
    const now = this.w.now()
    const rows = this.checker.of(this.monitor(id).id).rows(now - DAY)
    if (!rows.length) fail(404, 'no_data', 'Поки замало даних')
    const good = rows.filter((r) => r.ok)
    const [total, passed] = [count(rows), count(good)]
    const [p50, p95, p99] = percentiles(good, 0.5, 0.95, 0.99)
    const own = this.state.incidents.filter((i) => i.monitorId === id && Date.parse(i.openedAt) > now - DAY)
    const repaired = own.filter((i) => i.resolvedAt).map((i) => (Date.parse(i.resolvedAt!) - Date.parse(i.openedAt)) / 1000)
    return {
      checks: total, uptime: (100 * passed) / total, p50, p95, p99, errorBudget: errorBudget(total, total - passed),
      incidents: own.length, mttrSeconds: repaired.length ? repaired.reduce((a, b) => a + b) / repaired.length : null,
      regions: [...groups(rows, (r) => r.region)].sort(([a], [b]) => (a < b ? -1 : 1)).map(([region, list]) => {
        const passes = list.filter((r) => r.ok)
        return { region, p50: percentiles(passes, 0.5)[0], uptime: (100 * count(passes)) / count(list) }
      }),
    }
  }

  /** Median latency per minute for the last hour and the next 15 minutes. */
  private forecast(id: number) {
    const rows = this.checker.of(this.monitor(id).id).rows(this.w.now() - HOUR).filter((r) => r.ok)
    const history = [...groups(rows, (r) => Math.floor(r.time / MINUTE) * MINUTE)].sort(([a], [b]) => a - b).map(([at, list]) => ({ at, value: percentiles(list, 0.5)[0]! }))
    if (history.length < 10) fail(404, 'no_data', 'Поки замало даних')
    const last = history.at(-1)!.at
    return {
      history: history.map((h) => ({ at: iso(h.at), value: h.value })),
      forecast: holtForecast(history.map((h) => h.value), 15).map((f, i) => ({ at: iso(last + (i + 1) * MINUTE), ...f })),
    }
  }
}

const open = ({ hash: _, ...user }: User) => user
const roleOf = (role: unknown): Role => (typeof role === 'string' && Object.hasOwn(RANK, role) ? (role as Role) : invalid('Невідома роль'))

/** Old entries go away one by one, but not those that are still needed. */
function trim<T>(list: T[], done: (one: T) => boolean) {
  if (list.length <= KEPT) return
  const at = list.findIndex(done)
  if (at >= 0) list.splice(at, 1)
}

function monitorInput(body: Record<string, unknown>): MonitorInput {
  const text = (key: string) => String(body[key] ?? '').trim()
  const whole = (key: string, min: number, max: number) => Number.isInteger(body[key]) && (body[key] as number) >= min && (body[key] as number) <= max
  const [name, url] = [text('name'), text('url')]
  if (!name || [...name].length > 80) invalid('Назва: від 1 до 80 символів')
  if (!validURL(url)) invalid('Потрібна адреса http(s) без логіна й пароля')
  if (body['method'] !== 'GET' && body['method'] !== 'HEAD') invalid('Метод: GET або HEAD')
  if (!whole('intervalS', 3, 3600)) invalid('Інтервал: від 3 до 3600 секунд')
  if (!whole('timeoutMs', 100, 30_000)) invalid('Таймаут: від 100 до 30000 мс')
  if (!whole('expectedStatus', 100, 599)) invalid('Очікуваний статус: від 100 до 599')
  const regions = [...new Set(body['regions'] as string[])].sort()
  if (!regions.length || regions.some((r) => !REGIONS.includes(r))) invalid('Виберіть хоча б один регіон')
  return { name, url, method: body['method'] as string, intervalS: body['intervalS'] as number, timeoutMs: body['timeoutMs'] as number, expectedStatus: body['expectedStatus'] as number, regions, enabled: body['enabled'] === true, isPublic: body['isPublic'] === true }
}

/** Replaces a typed password with its hash at once: people often use the same one everywhere. Empty if it is too short or too long. */
async function withoutPassword(body: unknown): Promise<Record<string, unknown>> {
  const fields = { ...(body as Record<string, unknown> | undefined) }
  if (!('password' in fields)) return fields
  const typed = new TextEncoder().encode(String(fields['password']))
  if (typed.length < 10 || typed.length > 72) return { ...fields, password: '' }
  const salt = new TextEncoder().encode(`pulse ${String(fields['email']).trim().toLowerCase()}`)
  const key = await crypto.subtle.importKey('raw', typed, 'PBKDF2', false, ['deriveBits'])
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: 100_000 }, key, 256)
  return { ...fields, password: btoa(String.fromCharCode(...new Uint8Array(bits))) }
}
