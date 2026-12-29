/**
 * Every open page starts this worker, but only one of them runs the core: the
 * one that holds the lock. So the site and the admin in two tabs show the same
 * incidents. When that tab is closed, the next one goes on from the save.
 */
import { CHANNEL, type FromCore, type ToCore } from './messages'
import { type Answer, type Call, PulseServer, seed } from './server'
import { claim, load, save } from './storage'
import type { World } from './target'

const real: World = { now: Date.now, random: Math.random }
const SLEEP_AFTER = 5 * 60_000 // nobody looks: do not heat the laptop

const channel = new BroadcastChannel(CHANNEL)
const say = (m: FromCore) => channel.postMessage(m)
let running = false

async function run(signal: Promise<unknown>) {
  running = true
  const me = crypto.randomUUID()
  let stopped = false
  const stop = () => (stopped = true)
  signal.then(stop, stop)
  await claim(me)
  const saved = await load()
  if (stopped) return void (running = false)
  const core = new PulseServer(real, saved ?? seed(real), (event) => say({ kind: 'event', event }), () => say({ kind: 'closed' }))
  const keep = async (checks = false) => void ((await save(me, core.save(checks))) || stop())
  await keep(true)

  let watchedAt = Date.now()
  const asleep = () => Date.now() - watchedAt > SLEEP_AFTER
  const answers = new Map<string, Promise<Answer>>() // a page may repeat a question
  const reply = async (call: Call): Promise<Answer> => {
    const answer = await core.answer(call)
    if (call.method !== 'GET') await keep() // saved first, answered after
    return answer
  }
  const hear = async ({ data }: MessageEvent<ToCore>) => {
    if (stopped || (data.kind !== 'watch' && data.kind !== 'call')) return
    watchedAt = Date.now()
    if (data.kind === 'watch') return say({ kind: 'ready', fresh: false })
    if (!answers.has(data.id)) answers.set(data.id, reply(data.call))
    if (answers.size > 200) answers.delete(answers.keys().next().value!)
    say({ kind: 'answer', id: data.id, answer: await answers.get(data.id)! })
  }
  channel.addEventListener('message', hear)
  const work = setInterval(() => asleep() || core.tick(), 100)
  const saving = [setInterval(() => asleep() || keep(), 2000), setInterval(() => asleep() || keep(true), 20_000)]
  say({ kind: 'ready', fresh: true })
  await new Promise<void>((done) => {
    const check = setInterval(() => stopped && (clearInterval(check), done()), 200)
  })
  for (const timer of [work, ...saving]) clearInterval(timer)
  channel.removeEventListener('message', hear)
  running = false
}

/** Waits for the lock. With steal it is taken from a tab that the phone has put to sleep. */
function lead(steal: boolean) {
  let release = () => {}
  const lost = new Promise<void>((done) => (release = done))
  const over = () => {
    release() // somebody has taken it away
    lead(false)
  }
  navigator.locks.request(CHANNEL, { steal }, () => run(lost)).then(over, over)
}

lead(false)
addEventListener('message', () => running || lead(true))
