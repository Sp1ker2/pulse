import { DatePipe, DecimalPipe } from '@angular/common';
import { Component, computed, inject, signal } from '@angular/core';
import { takeUntilDestroyed, toObservable, toSignal } from '@angular/core/rxjs-interop';
import { catchError, combineLatest, map, of, startWith, switchMap, timer } from 'rxjs';
import { Api } from '../core/api';
import { Live } from '../core/live';
import { actorName, duration, errorText, Incident, IncidentEvent, REGIONS, STATUSES } from '../core/models';
import { Session } from '../core/session';

/** Puts a live update into the list, keeping it consistent with the filter. */
export function merged(list: Incident[], incoming: Incident, filter: string): Incident[] {
  const fits = !filter || incoming.status === filter || (filter === 'active' && incoming.status !== 'resolved');
  const known = list.some((i) => i.id === incoming.id);
  if (!fits) return list.filter((i) => i.id !== incoming.id);
  if (known) return list.map((i) => (i.id === incoming.id ? incoming : i));
  return [incoming, ...list].sort((a, b) => b.id - a.id);
}

@Component({
  selector: 'app-incidents',
  imports: [DatePipe, DecimalPipe],
  template: `
    <div class="head">
      <h1>Инциденты</h1>
      <div class="tools">
        <select id="status" aria-label="Статус" [value]="filter()" (change)="filter.set($any($event.target).value)">
          <option value="">Все</option><option value="active">Активные</option><option value="resolved">Закрытые</option>
        </select>
      </div>
    </div>
    @if (error()) { <p class="error" role="alert">{{ error() }}</p> }

    <div class="scroll">
      <table class="cards">
        <thead><tr><th>Статус</th><th>Что случилось</th><th>Начало</th><th>Длительность</th><th></th></tr></thead>
        <tbody>
          @for (i of incidents(); track i.id) {
            <tr>
              <td><span class="state {{ i.status }}">{{ statuses[i.status] }}</span></td>
              <td>
                <strong>{{ i.monitorName }}</strong>
                @if (i.kind === 'down') { не отвечает } @else { отвечает за {{ i.value | number: '1.0-0' }} мс вместо {{ i.baseline | number: '1.0-0' }} }
                <div class="muted">{{ cities(i) }}</div>
              </td>
              <td data-label="Начало">{{ i.openedAt | date: 'd MMM, HH:mm:ss' }}</td>
              <td data-label="Длительность">{{ length(i) }}</td>
              <td class="r actions">
                @if (session.canEdit() && i.status === 'open') { <button class="btn main" (click)="act(i, 'ack')">Взять в работу</button> }
                @if (session.canEdit() && i.status !== 'resolved') { <button class="btn" (click)="act(i, 'resolve')">Закрыть</button> }
                <button class="btn" [attr.aria-expanded]="openId() === i.id" (click)="toggle(i.id)">История</button>
              </td>
            </tr>
            @if (openId() === i.id) {
              <tr><td colspan="5"><ol>
                @for (e of events(); track $index) { <li><b>{{ statuses[e.status] }}</b> {{ e.at | date: 'HH:mm:ss' }}, {{ actor(e.actor) }}</li> }
              </ol></td></tr>
            }
          } @empty { <tr><td colspan="5">{{ loaded() ? 'Инцидентов нет.' : 'Загружаем…' }}</td></tr> }
        </tbody>
      </table>
    </div>
    @if (more()) { <button class="btn older" (click)="older()">Показать более старые</button> }
  `,
  styles: `
    .actions { white-space: nowrap; } .actions .btn + .btn { margin-left: 8px; }
    ol { display: flex; flex-wrap: wrap; gap: 8px 40px; margin: 0; padding: 4px 0 4px 18px; }
    .older { margin-top: 20px; }
  `,
})
export class Incidents {
  private api = inject(Api);
  private live = inject(Live);
  protected session = inject(Session);
  protected readonly statuses = STATUSES;
  protected readonly actor = actorName;
  protected filter = signal('');
  protected incidents = signal<Incident[]>([]);
  protected loaded = signal(false);
  protected more = signal(false);
  protected error = signal('');
  protected openId = signal<number | null>(null);
  protected events = signal<IncidentEvent[]>([]);
  private now = toSignal(timer(0, 1000).pipe(map(() => Date.now())), { initialValue: Date.now() });
  private anyActive = computed(() => this.incidents().some((i) => i.status !== 'resolved'));

  constructor() {
    combineLatest([toObservable(this.filter), this.live.opened$.pipe(startWith(undefined))])
      .pipe(
        switchMap(([status]) => this.api.incidents(status).pipe(catchError((e) => { this.error.set(errorText(e)); return of(null); }))),
        takeUntilDestroyed(),
      )
      .subscribe((list) => {
        if (!list) return;
        this.incidents.set(list);
        this.more.set(list.length === 50);
        this.loaded.set(true);
        this.error.set('');
      });
    this.live.incidents$.pipe(takeUntilDestroyed()).subscribe((i) => this.apply(i));
  }

  private apply(i: Incident) {
    this.incidents.update((list) => merged(list, i, this.filter()));
    if (this.openId() === i.id) this.loadEvents(i.id);
  }

  protected cities = (i: Incident) => i.regions.map((r) => REGIONS[r] ?? r).join(', ');
  protected length = (i: Incident) => duration(i.openedAt, i.resolvedAt, this.anyActive() ? this.now() : 0);

  protected act(i: Incident, action: 'ack' | 'resolve') {
    this.api.setIncident(i.id, action).subscribe({
      next: (updated) => { this.error.set(''); this.apply(updated); },
      error: (e) => this.error.set(errorText(e)),
    });
  }

  protected toggle(id: number) {
    this.events.set([]);
    this.openId.update((open) => (open === id ? null : id));
    if (this.openId()) this.loadEvents(id);
  }

  private loadEvents(id: number) {
    this.api.incidentEvents(id).subscribe({
      next: (list) => { if (this.openId() === id) this.events.set(list); },
      error: (e) => this.error.set(errorText(e)),
    });
  }

  protected older() {
    this.api.incidents(this.filter(), this.incidents().at(-1)?.id).subscribe({
      next: (list) => { this.incidents.update((old) => [...old, ...list]); this.more.set(list.length === 50); },
      error: (e) => this.error.set(errorText(e)),
    });
  }
}
