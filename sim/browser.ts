/**
 * The browser build: the same pages, but their /api is a worker and not a
 * server. Everything is replaced here, the pages know nothing about it.
 */
import { CHANNEL, type FromCore, type ToCore } from './messages'
import type { Answer } from './server'

export function start(worker: Worker) {
  const channel = new BroadcastChannel(CHANNEL)
  const say = (m: ToCore) => channel.postMessage(m)
  const waiting = new Map<string, { message: ToCore; done: (a: Answer) => void; since: number }>()
  const sockets = new Set<Socket>()
  let ready = false

  channel.onmessage = ({ data }: MessageEvent<FromCore | ToCore>) => {
    if (data.kind === 'answer') {
      waiting.get(data.id)?.done(data.answer)
      waiting.delete(data.id)
    } else if (data.kind === 'event') {
      for (const s of sockets) s.receive(data.event)
    } else if (data.kind === 'closed') {
      for (const s of [...sockets]) s.close()
    } else if (data.kind === 'ready') {
      ready = true
      if (data.fresh) for (const w of waiting.values()) say(w.message) // the old core did not hear them
      for (const s of sockets) if (data.fresh || s.readyState === 0) s.connect()
    }
  }

  setInterval(() => {
    // No answer for two seconds: the tab that ran the core sleeps. Go on here.
    if (!document.hidden && [...waiting.values()].some((w) => Date.now() - w.since > 2000)) worker.postMessage('take')
  }, 500)
  const watch = () => document.hidden || say({ kind: 'watch' })
  watch()
  setInterval(watch, 10_000)
  document.addEventListener('visibilitychange', watch)
  addEventListener('pagehide', () => worker.terminate())
  addEventListener('pageshow', (e) => e.persisted && location.reload())

  const network = window.fetch.bind(window)
  window.fetch = async (input, init) => {
    const request = new Request(input, init)
    const { pathname, search } = new URL(request.url)
    if (!pathname.startsWith('/api/')) return network(request)
    const text = await request.text()
    const id = crypto.randomUUID()
    const answer = await new Promise<Answer>((done, fail) => {
      const message: ToCore = { kind: 'call', id, call: { method: request.method, path: pathname.slice(4) + search, body: text ? JSON.parse(text) : undefined } }
      waiting.set(id, { message, done, since: Date.now() })
      request.signal.addEventListener('abort', () => (waiting.delete(id), fail(request.signal.reason)))
      say(message)
    })
    return new Response(answer.status === 204 ? null : JSON.stringify(answer.body), { status: answer.status, headers: { 'Content-Type': 'application/json' } })
  }

  /** As much of WebSocket as the site and the admin use. */
  class Socket {
    readyState = 0
    onopen?: (e: Event) => void
    onmessage?: (e: MessageEvent) => void
    onclose?: (e: CloseEvent) => void

    constructor() {
      sockets.add(this)
      if (ready) setTimeout(() => this.readyState === 0 && this.connect())
    }
    connect() {
      this.readyState = 1
      this.onopen?.(new Event('open'))
    }
    receive(event: unknown) {
      if (this.readyState === 1) this.onmessage?.(new MessageEvent('message', { data: JSON.stringify(event) }))
    }
    send() {}
    close() {
      if (!sockets.delete(this)) return
      this.readyState = 3
      setTimeout(() => this.onclose?.(new CloseEvent('close', { wasClean: false })))
    }
  }
  window.WebSocket = Socket as unknown as typeof WebSocket
  note()
}

/** A quiet line above the page, so nobody thinks that there is a server. */
function note() {
  // The styles are for the whole page: a common name would repaint something of the site itself.
  const style = document.createElement('style')
  style.textContent = `
    :root { --note: 30px; }
    .no-server { display: flex; flex-wrap: wrap; justify-content: center; align-content: center; gap: 0 16px; height: var(--note); max-width: none; margin: 0; font-size: 13px; line-height: 20px; color: var(--ink); background: var(--field); }
    .no-server a { color: inherit; text-underline-offset: 3px; }
    @media (min-width: 821px) { .no-server:has(~ app-root) { position: sticky; top: 0; z-index: 6; } }
    @media (max-width: 400px) { :root { --note: 46px; } }
    @media (max-height: 520px) { :root { --note: 24px; } }`
  document.head.append(style)
  const p = document.createElement('p')
  p.className = 'no-server'
  const link = document.createElement('a')
  Object.assign(link, { href: 'https://sp1ker2.github.io/', target: '_top', textContent: 'Усі проєкти' })
  p.append('Працює у вашому браузері, без сервера', link)
  document.body.prepend(p)
}
