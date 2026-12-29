import { DatePipe } from '@angular/common';
import { Component, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { catchError, exhaustMap, forkJoin, map, Observable, of, Subject, merge, switchMap, timer } from 'rxjs';
import { Api } from '../core/api';
import { checkFailure, Delivery, errorText, Webhook } from '../core/models';

const TYPES: Record<string, string> = {
  test: 'Проверка', 'incident.open': 'Инцидент открыт', 'incident.acknowledged': 'Инцидент взят в работу', 'incident.resolved': 'Инцидент закрыт',
};
const TEXT = BROWSER_BUILD
  ? {
      about: 'Это показ без отправки: запросы не уходят, а ответы адресов придуманы. Чтобы увидеть повторы, добавьте https://example.com/503. Адрес https://example.com/410 попросит больше не писать.',
      delivered: 'Доставлено (показ)',
    }
  : {
      about: 'Когда инцидент открывается или закрывается, Pulse отправляет POST-запрос на ваш адрес. Если адрес не отвечает, запрос повторяется в течение суток.',
      delivered: 'Доставлено',
    };
type Row = Webhook & { deliveries: Delivery[] };

@Component({
  selector: 'app-webhooks',
  imports: [DatePipe, ReactiveFormsModule],
  template: `
    <div class="head"><h1>Вебхуки</h1></div>
    <p class="about">{{ about }}</p>
    <form [formGroup]="form" (ngSubmit)="create()">
      <label>Адрес <input id="hook-url" type="url" formControlName="url" placeholder="https://example.com/hook" autocomplete="off" /></label>
      <button class="btn main" [disabled]="form.invalid">Добавить</button>
    </form>
    @if (secret(); as s) {
      <div class="secret" role="status">
        <p><strong>Ключ подписи.</strong> Скопируйте его сейчас: больше он не появится. По нему ваш сервер проверит, что запрос прислал Pulse.</p>
        <div><code>{{ s }}</code><button class="btn" (click)="copy(s)">{{ copied() ? 'Скопировано' : 'Копировать' }}</button></div>
      </div>
    }
    @if (error()) { <p class="error" role="alert">{{ error() }}</p> }

    @for (h of hooks(); track h.id) {
      <section [attr.aria-label]="h.url">
        <div class="top">
          <h2>{{ h.url }}</h2>
          <div class="tools">
            <label class="check"><input type="checkbox" [checked]="h.enabled" (change)="run(api.enableWebhook(h.id, !h.enabled))" />Включён</label>
            <button class="btn" [disabled]="!h.enabled" (click)="run(api.testWebhook(h.id))">Проверить</button>
            <button class="btn" (click)="remove(h)">{{ confirming() === h.id ? 'Точно удалить?' : 'Удалить' }}</button>
          </div>
        </div>
        @if (h.deliveries.length) {
          <div class="scroll"><table class="cards">
            <thead><tr><th>Когда</th><th>Событие</th><th>Доставка</th><th></th></tr></thead>
            <tbody>
              @for (d of h.deliveries; track d.id) {
                <tr>
                  <td data-label="Когда">{{ d.createdAt | date: 'd MMM, HH:mm:ss' }}</td>
                  <td>{{ types[d.type] ?? d.type }}</td>
                  <td><span class="state" [class.down]="d.status === 'failed'" [class.pending]="d.status === 'pending'">{{ status(d, h.enabled) }}</span>
                    @if (d.error) { <div class="muted">{{ failure(d.error) }}@if (d.status === 'pending' && h.enabled) {, повторим в {{ d.nextAt | date: 'HH:mm:ss' }}}</div> }</td>
                  <td class="r">@if (d.status === 'failed') { <button class="btn" (click)="run(api.retryDelivery(d.id))">Отправить снова</button> }</td>
                </tr>
              }
            </tbody>
          </table></div>
        } @else { <p class="muted">Пока ничего не отправляли. Нажмите «Проверить».</p> }
      </section>
    } @empty { <p>{{ loaded() ? 'Адресов пока нет.' : 'Загружаем…' }}</p> }
  `,
  styles: `
    .about { max-width: 65ch; margin: -10px 0 22px; color: var(--soft); }
    form { display: flex; flex-wrap: wrap; gap: 12px; align-items: end; max-width: 720px; margin-bottom: 24px; }
    form label { flex: 1 1 260px; }
    .secret { max-width: 720px; margin-bottom: 24px; padding: 18px; border-radius: 12px; background: var(--field); animation: appear .4s both; }
    .secret div { display: flex; flex-wrap: wrap; align-items: center; gap: 12px; margin-top: 12px; }
    code { overflow-wrap: anywhere; font-size: 15px; }
    section { margin-top: 38px; animation: appear .4s both; }
    .top { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 12px 24px; margin-bottom: 12px; }
    h2 { font-size: 19px; overflow-wrap: anywhere; flex: 1 1 260px; }
    .top .tools { width: auto; }
  `,
})
export class Webhooks {
  protected readonly about = TEXT.about;
  protected api = inject(Api);
  protected readonly types = TYPES;
  protected readonly failure = checkFailure;
  protected hooks = signal<Row[]>([]);
  protected loaded = signal(false);
  protected error = signal('');
  protected secret = signal('');
  protected copied = signal(false);
  protected confirming = signal(0);
  protected form = inject(FormBuilder).nonNullable.group({ url: ['', [Validators.required, Validators.pattern(/^https?:\/\/.+/i)]] });
  private refresh = new Subject<void>();

  constructor() {
    merge(timer(0, 3000).pipe(exhaustMap(() => this.load())), this.refresh.pipe(switchMap(() => this.load())))
      .pipe(takeUntilDestroyed())
      .subscribe((list) => { if (list) { this.hooks.set(list); this.loaded.set(true); } });
  }

  private load(): Observable<Row[] | null> {
    return this.api.webhooks().pipe(
      switchMap((list) => list.length ? forkJoin(list.map((h) => this.api.deliveries(h.id).pipe(map((deliveries) => ({ ...h, deliveries }))))) : of([])),
      catchError((e) => { this.error.set(errorText(e)); return of(null); }),
    );
  }

  protected run(action: Observable<unknown>) {
    this.error.set('');
    this.confirming.set(0);
    action.subscribe({ next: () => this.refresh.next(), error: (e) => { this.error.set(errorText(e)); this.refresh.next(); } });
  }

  protected create() {
    this.error.set('');
    this.api.createWebhook(this.form.getRawValue().url).subscribe({
      next: ({ secret }) => { this.secret.set(secret); this.copied.set(false); this.form.reset(); this.refresh.next(); },
      error: (e) => this.error.set(errorText(e)),
    });
  }

  protected remove(h: Webhook) {
    if (this.confirming() === h.id) this.run(this.api.deleteWebhook(h.id));
    else this.confirming.set(h.id);
  }

  protected copy(text: string) {
    navigator.clipboard?.writeText(text).then(() => this.copied.set(true), () => {});
  }

  protected status(d: Delivery, enabled: boolean): string {
    if (d.status === 'delivered') return TEXT.delivered;
    if (d.status === 'failed') return 'Не доставлено';
    if (!enabled) return 'Ждёт включения';
    return d.error ? 'Ждёт повтора' : 'Отправляем';
  }
}
