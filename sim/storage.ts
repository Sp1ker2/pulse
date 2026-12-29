/** One save in IndexedDB: a small state and the checks of a day. Without it (a private window) the data lives until the tab is closed. */
import { CHANNEL } from './messages'
import type { Saved } from './server'

let opened: Promise<IDBDatabase | null> | undefined
const database = () =>
  (opened ??= new Promise((done) => {
    try {
      const request = indexedDB.open(CHANNEL)
      request.onupgradeneeded = () => request.result.createObjectStore('pulse')
      request.onsuccess = () => done(request.result)
      request.onerror = () => done(null)
    } catch {
      done(null)
    }
  }))

async function within<T>(mode: IDBTransactionMode, work: (store: IDBObjectStore, result: (value: T) => void) => void, otherwise: T): Promise<T> {
  const db = await database()
  if (!db) return otherwise
  return new Promise((done) => {
    let value = otherwise
    try {
      const tx = db.transaction('pulse', mode)
      tx.oncomplete = () => done(value)
      tx.onabort = tx.onerror = () => done(otherwise)
      work(tx.objectStore('pulse'), (v) => (value = v))
    } catch {
      done(otherwise)
    }
  })
}

/** From now on only this owner may write. */
export const claim = (owner: string) => within<void>('readwrite', (s) => s.put(owner, 'owner'), undefined)

export const load = () =>
  within<Saved | undefined>('readonly', (s, result) => {
    const [state, checks] = [s.get('state'), s.get('checks')]
    checks.onsuccess = () => result(state.result && checks.result ? { state: state.result, checks: checks.result } : undefined)
  }, undefined)

/** False if another tab runs the core now: the save of a tab that has slept must not replace a newer one. */
export const save = (owner: string, saved: Saved) =>
  within<boolean>('readwrite', (s, result) => {
    const r = s.get('owner')
    r.onsuccess = () => {
      if (r.result !== owner) return result(false)
      s.put(saved.state, 'state')
      if (saved.checks.size) s.put(saved.checks, 'checks')
    }
  }, true)
