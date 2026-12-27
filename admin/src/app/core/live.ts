import { Injectable, signal } from '@angular/core';
import { filter, map, Observable, retry, share, Subject, timer } from 'rxjs';
import { webSocket } from 'rxjs/webSocket';
import { Check, Incident, LiveMessage } from './models';

/** One shared socket: opened by the first subscriber, closed after the last. */
@Injectable({ providedIn: 'root' })
export class Live {
  readonly connected = signal(false);
  /** Emits after each (re)connect: a page should reload what it may have missed. */
  readonly opened$ = new Subject<void>();

  private readonly messages$: Observable<LiveMessage> = webSocket<LiveMessage>({
    url: `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/api/ws`,
    openObserver: { next: () => { this.connected.set(true); this.opened$.next(); } },
    closeObserver: { next: () => this.connected.set(false) },
  }).pipe(
    retry({ delay: (_err, n) => timer(Math.min(15_000, 500 * 2 ** n) * (0.5 + Math.random())), resetOnSuccess: true }),
    share(),
  );

  readonly checks$: Observable<Check> = this.messages$.pipe(filter((m) => m.type === 'check'), map((m) => m.data));
  readonly incidents$: Observable<Incident> = this.messages$.pipe(filter((m) => m.type === 'incident'), map((m) => m.data));
}
