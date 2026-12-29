/**
 * What the checks "see". Nothing here goes to the internet: the six demo
 * services answer as core/internal/demo does, and an address typed in by the
 * visitor gets a made-up answer that is always the same for this address.
 */
export interface World {
  now(): number // milliseconds
  random(): number // 0 to 1
}

export const SERVICES = [
  { key: 'checkout', name: 'Оплата', baseMs: 48, flaky: false },
  { key: 'catalog', name: 'Каталог', baseMs: 34, flaky: false },
  { key: 'auth', name: 'Авторизація', baseMs: 26, flaky: false },
  { key: 'search', name: 'Пошук', baseMs: 62, flaky: true },
  { key: 'media', name: 'Зображення', baseMs: 14, flaky: false },
  { key: 'partners', name: 'API партнерів', baseMs: 88, flaky: true },
]
export const DEMO_HOST = 'demo-target:8081'
const distance: Record<string, number> = { fra: 8, nyc: 82, sfo: 146, gru: 198, sgp: 162, syd: 248 }

export interface Fault { service: string; mode: 'latency' | 'errors'; from: number; until: number }
export interface Reply { status: number; ms: number; error: string }

/** Log-normal: real latency has a long right tail. */
function latency(w: World, base: number, region: string): number {
  const normal = Math.sqrt(-2 * Math.log(1 - w.random())) * Math.cos(2 * Math.PI * w.random())
  return Math.round(((distance[region] ?? 0) + base * Math.exp(normal * 0.22)) * 100) / 100
}

/** Early feedback on wrong input, as netguard.ValidateURL. */
export function validURL(raw: string): boolean {
  if (!URL.canParse(raw)) return false
  const url = new URL(raw)
  return raw.length <= 2048 && /^https?:$/.test(url.protocol) && !!url.hostname && !url.username && !url.password
}

/** The real core looks at the IP after DNS. Here there is no DNS, so names and literal addresses are judged. */
export function isPublic(host: string): boolean {
  if (host.startsWith('[')) return /^\[[23]/.test(host) && !host.startsWith('[2002:')
  const ip = /^(\d+)\.(\d+)\.\d+\.\d+$/.exec(host)
  if (!ip) return host.includes('.') && !/(^|\.)(localhost|local|internal)$/.test(host)
  const [a, b] = [Number(ip[1]), Number(ip[2])]
  const inside = a === 0 || a === 10 || a === 127 || a >= 224 || (a === 100 && b >= 64 && b < 128) || (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b < 32) || (a === 192 && (b === 168 || b === 0)) || (a === 198 && (b === 18 || b === 19))
  return !inside
}

const known = new Map<string, URL>()
const parse = (raw: string) => known.get(raw) ?? (known.set(raw, new URL(raw)), known.get(raw)!)

export function visit(w: World, raw: string, region: string, at: number, faults: Fault[]): Reply {
  const url = parse(raw)
  if (url.host === DEMO_HOST) {
    if (url.pathname === '/hook') return { status: 204, ms: 5, error: '' }
    const service = SERVICES.find((s) => url.pathname === `/svc/${s.key}`)
    if (!service) return { status: 404, ms: 2, error: '' }
    const fault = faults.filter((f) => f.service === service.key && at >= f.from && at < f.until).at(-1)
    const ms = latency(w, service.baseMs, region)
    if (fault?.mode === 'latency') return { status: 200, ms: ms * 4 + 600, error: '' }
    return { status: fault ? 503 : 200, ms, error: '' }
  }
  if (!isPublic(url.hostname)) return { status: 0, ms: 1, error: 'address not allowed' }
  if (url.hostname.endsWith('.invalid')) return { status: 0, ms: 12, error: 'dns error' }
  // An address like https://example.com/503 answers with this code.
  const code = Number(/\/([1-5]\d\d)\/?$/.exec(url.pathname)?.[1] ?? 200)
  const hash = [...url.hostname].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7)
  return { status: code, ms: latency(w, 30 + (hash % 90), region), error: '' }
}
