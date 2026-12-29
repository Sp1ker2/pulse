/** The queue of messages for other systems: core/internal/webhook. Nothing is really sent. */
import { iso } from './metrics'
import { visit, type World } from './target'

export interface Webhook { id: number; url: string; enabled: boolean; createdAt: string }
export interface Delivery { id: number; webhookId: number; type: string; status: 'pending' | 'delivered' | 'failed'; attempts: number; nextAt: string; error: string; createdAt: string }

const TIMEOUT = 10_000
/** Before the next attempts: about a day in all, then the message fails. */
export const PAUSES = [5, 30, 300, 1800, 7200, 21_600, 50_400].map((s) => s * 1000)

export function judge(attempt: number, reply: { status: number; ms: number; error: string }) {
  if (!reply.error && reply.ms <= TIMEOUT && reply.status >= 200 && reply.status < 300) return { status: 'delivered' as const, wait: 0, error: '', gone: false }
  const gone = reply.status === 410 // the receiver asks to send nothing more
  const error = reply.error || (reply.ms > TIMEOUT ? 'timeout' : `status ${reply.status}`)
  if (!gone && attempt <= PAUSES.length) return { status: 'pending' as const, wait: PAUSES[attempt - 1]!, error, gone }
  return { status: 'failed' as const, wait: 0, error, gone }
}

/** One round of the sender. Calls gone for a webhook that must be switched off. */
export function deliver(w: World, hooks: Webhook[], deliveries: Delivery[], gone: (h: Webhook) => void) {
  const now = w.now()
  for (const d of deliveries) {
    const hook = hooks.find((h) => h.id === d.webhookId)
    if (d.status !== 'pending' || !hook?.enabled || Date.parse(d.nextAt) > now) continue
    d.attempts++
    const out = judge(d.attempts, visit(w, hook.url, 'fra', now, []))
    Object.assign(d, { status: out.status, nextAt: iso(now + out.wait), error: out.error })
    if (out.gone) gone(hook)
  }
}
