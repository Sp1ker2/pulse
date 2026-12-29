import { DecimalPipe } from '@angular/common';
import { Component, computed, ElementRef, inject, signal, viewChild } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { exhaustMap, merge, of, timer, catchError, finalize } from 'rxjs';
import { Api } from '../core/api';
import { Live } from '../core/live';
import { Check, checkFailure, errorText, median, Monitor, MonitorInput, MonitorState, REGIONS, STATES } from '../core/models';
import { Session } from '../core/session';

const SEVERITY: Record<MonitorState, number> = { down: 0, degraded: 1, pending: 2, up: 3, paused: 4 };

@Component({
  selector: 'app-monitors',
  imports: [DecimalPipe, ReactiveFormsModule, RouterLink],
  template: `
    <div class="head">
      <h1>Мониторы</h1>
      <div class="tools">
        <input id="search" type="search" placeholder="Название или адрес" aria-label="Поиск" [value]="query()" (input)="query.set($any($event.target).value)" />
        <select id="state" aria-label="Состояние" [value]="state()" (change)="state.set($any($event.target).value)">
          <option value="">Все состояния</option>
          @for (s of states; track s[0]) { <option [value]="s[0]">{{ s[1] }}</option> }
        </select>
        @if (session.canEdit()) { <button class="btn main" (click)="edit(null)">Добавить монитор</button> }
      </div>
    </div>
    @if (error()) { <p class="error" role="alert">{{ error() }}</p> }

    <div class="scroll">
      <table class="cards">
        <thead><tr><th>Монитор</th><th>Состояние</th><th class="r">Задержка</th><th class="r">За сутки</th><th class="r">Интервал</th><th></th></tr></thead>
        <tbody>
          @for (m of visible(); track m.id) {
            <tr>
              <td><a [routerLink]="[m.id]"><strong>{{ m.name }}</strong></a><div class="muted url">{{ m.url }}</div></td>
              <td><span class="state {{ m.state }}">{{ label(m) }}</span>@if (reason(m); as why) { <div class="muted">{{ why }}</div> }</td>
              <td class="r" data-label="Задержка">{{ latency(m) === null ? '—' : (latency(m) | number: '1.0-0') + ' мс' }}</td>
              <td class="r" data-label="За сутки">{{ m.latest.length ? (m.uptime | number: '1.0-2') + '%' : '—' }}</td>
              <td class="r" data-label="Интервал">{{ m.intervalS }} с</td>
              <td class="r">
                @if (session.isAdmin() || (session.canEdit() && !m.isPublic)) {
                  <button class="btn" (click)="edit(m)">Изменить</button>
                } @else { <span class="muted">Только чтение</span> }
              </td>
            </tr>
          } @empty {
            <tr><td colspan="6">{{ loaded() ? 'Ничего не нашлось. Измените поиск или фильтр.' : 'Загружаем…' }}</td></tr>
          }
        </tbody>
      </table>
    </div>

    <dialog #dialog aria-labelledby="dialog-title">
      <h2 id="dialog-title">{{ editing() ? 'Изменить монитор' : 'Новый монитор' }}</h2>
      <form [formGroup]="form" (ngSubmit)="save()">
        <label>Название <input id="name" formControlName="name" maxlength="80" /></label>
        <label>Адрес <input id="url" type="url" formControlName="url" placeholder="https://example.com/health" /></label>
        @if (hint) { <p class="muted">{{ hint }}</p> }
        <div class="two">
          <label>Метод <select id="method" formControlName="method"><option>GET</option><option>HEAD</option></select></label>
          <label>Ожидаемый статус <input id="expected" type="number" formControlName="expectedStatus" /></label>
          <label>Интервал, с <input id="interval" type="number" formControlName="intervalS" /></label>
          <label>Таймаут, мс <input id="timeout" type="number" formControlName="timeoutMs" /></label>
        </div>
        <div class="regions" role="group" aria-label="Регионы">
          @for (r of regions; track r[0]) {
            <label class="check"><input type="checkbox" [checked]="picked().has(r[0])" (change)="toggle(r[0])" />{{ r[1] }}</label>
          }
        </div>
        <label class="check"><input type="checkbox" formControlName="enabled" />Проверять</label>
        @if (session.isAdmin()) { <label class="check"><input type="checkbox" formControlName="isPublic" />Показывать на публичном сайте</label> }
        @if (formError()) { <p class="error" role="alert">{{ formError() }}</p> }
        <div class="end">
          @if (editing()) { <button class="btn" type="button" [disabled]="busy()" (click)="remove()">{{ confirming() ? 'Точно удалить?' : 'Удалить' }}</button> }
          <button class="btn" type="button" (click)="dialog.close()">Отмена</button>
          <button class="btn main" [disabled]="busy() || form.invalid || !picked().size">Сохранить</button>
        </div>
      </form>
    </dialog>
  `,
  styles: `
    .url { max-width: min(380px, 78vw); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .regions { display: grid; grid-template-columns: repeat(auto-fill, minmax(150px, 1fr)); }
  `,
})
export class Monitors {
  protected readonly hint = BROWSER_BUILD ? 'По этому адресу никто не пойдёт: ответы здесь придуманы. Адрес с кодом в конце, например https://example.com/503, ответит этим кодом.' : '';
  private api = inject(Api);
  private live = inject(Live);
  protected session = inject(Session);
  protected readonly states = Object.entries(STATES);
  protected readonly regions = Object.entries(REGIONS);

  protected monitors = signal<Monitor[]>([]);
  protected loaded = signal(false);
  protected error = signal('');
  protected query = signal('');
  protected state = signal('');
  protected visible = computed(() => {
    const q = this.query().trim().toLowerCase();
    return this.monitors()
      .filter((m) => (!this.state() || m.state === this.state()) && (!q || `${m.name} ${m.url}`.toLowerCase().includes(q)))
      .sort((a, b) => SEVERITY[a.state] - SEVERITY[b.state] || a.id - b.id);
  });

  private dialog = viewChild.required<ElementRef<HTMLDialogElement>>('dialog');
  protected editing = signal<Monitor | null>(null);
  protected picked = signal(new Set<string>());
  protected busy = signal(false);
  protected confirming = signal(false);
  protected formError = signal('');
  protected form = inject(FormBuilder).nonNullable.group({
    name: ['', Validators.required],
    url: ['', [Validators.required, Validators.pattern(/^https?:\/\/.+/i)]],
    method: 'GET',
    expectedStatus: [200, [Validators.min(100), Validators.max(599)]],
    intervalS: [30, [Validators.min(3), Validators.max(3600)]],
    timeoutMs: [5000, [Validators.min(100), Validators.max(30000)]],
    enabled: true,
    isPublic: false,
  });

  constructor() {
    merge(timer(0, 15_000), this.live.opened$, this.live.incidents$)
      .pipe(
        exhaustMap(() => this.api.monitors().pipe(catchError((e) => { this.error.set(errorText(e)); return of(null); }))),
        takeUntilDestroyed(),
      )
      .subscribe((list) => { if (list) this.show(list); });
    this.live.checks$.pipe(takeUntilDestroyed()).subscribe((c) => this.apply(c));
  }

  private show(list: Monitor[]) {
    this.monitors.set(list);
    this.loaded.set(true);
    this.error.set('');
  }

  private apply(check: Check) {
    this.monitors.update((list) => list.map((m) => m.id !== check.monitorId ? m : {
      ...m,
      state: m.state === 'pending' ? 'up' : m.state,
      latest: [...m.latest.filter((c) => c.region !== check.region), check],
    }));
  }

  protected label = (m: Monitor) => STATES[m.state];
  protected latency = (m: Monitor) => median(m.latest.filter((c) => c.ok).map((c) => c.latencyMs));
  protected reason(m: Monitor): string {
    const bad = m.state === 'paused' ? undefined : m.latest.find((c) => !c.ok);
    return bad ? checkFailure(bad.statusCode ? `status ${bad.statusCode}` : bad.error) : '';
  }

  protected edit(m: Monitor | null) {
    this.editing.set(m);
    this.formError.set('');
    this.confirming.set(false);
    this.form.reset(m ?? undefined);
    this.picked.set(new Set(m?.regions ?? Object.keys(REGIONS)));
    this.dialog().nativeElement.showModal();
  }

  protected toggle(region: string) {
    this.picked.update((old) => { const next = new Set(old); if (!next.delete(region)) next.add(region); return next; });
  }

  protected save() {
    const input: MonitorInput = { ...this.form.getRawValue(), regions: [...this.picked()] };
    this.submit(this.api.saveMonitor(this.editing()?.id ?? null, input));
  }

  protected remove() {
    if (!this.confirming()) { this.confirming.set(true); return; }
    this.submit(this.api.deleteMonitor(this.editing()!.id));
  }

  private submit(request: ReturnType<Api['saveMonitor']> | ReturnType<Api['deleteMonitor']>) {
    this.busy.set(true);
    this.formError.set('');
    (request as ReturnType<Api['deleteMonitor']>).pipe(finalize(() => this.busy.set(false))).subscribe({
      next: () => {
        this.dialog().nativeElement.close();
        this.api.monitors().subscribe({ next: (list) => this.show(list), error: (e) => this.error.set(errorText(e)) });
      },
      error: (e) => this.formError.set(errorText(e)),
    });
  }
}
