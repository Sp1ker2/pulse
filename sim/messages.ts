import type { Answer, Call, LiveEvent } from './server'

/** Pages and the core talk through this channel; the lock and the save have the same name. */
export const CHANNEL = 'pulse-1' // change it when the messages or the save change

export type ToCore = { kind: 'call'; id: string; call: Call } | { kind: 'watch' }
/** Ready: fresh means that this core has just started, so questions to the old one are lost. */
export type FromCore = { kind: 'ready'; fresh: boolean } | { kind: 'answer'; id: string; answer: Answer } | { kind: 'event'; event: LiveEvent } | { kind: 'closed' }
