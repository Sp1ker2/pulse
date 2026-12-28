import { DatePipe } from '@angular/common';
import { Component, inject, signal } from '@angular/core';
import { Api } from '../core/api';
import { actorName, AuditEntry, errorText } from '../core/models';

const ACTIONS: Record<string, string> = {
  'create monitor': 'Создал монитор', 'update monitor': 'Изменил монитор', 'delete monitor': 'Удалил монитор',
  'create user': 'Создал пользователя', 'set_role user': 'Сменил роль',
  'create webhook': 'Добавил вебхук', 'delete webhook': 'Удалил вебхук', 'enable webhook': 'Включил вебхук', 'disable webhook': 'Выключил вебхук',
  'acknowledged incident': 'Взял инцидент в работу', 'resolved incident': 'Закрыл инцидент',
};

@Component({
  selector: 'app-audit',
  imports: [DatePipe],
  template: `
    <div class="head"><h1>Журнал действий</h1></div>
    @if (error()) { <p class="error" role="alert">{{ error() }}</p> }
    <div class="scroll"><table class="cards">
      <thead><tr><th>Когда</th><th>Кто</th><th>Действие</th><th>Подробности</th></tr></thead>
      <tbody>
        @for (e of entries(); track e.id) {
          <tr><td data-label="Когда">{{ e.at | date: 'd MMM, HH:mm:ss' }}</td><td data-label="Кто">{{ actor(e.actor) }}</td><td>{{ action(e) }}</td><td class="muted">{{ details(e) }}</td></tr>
        }
      </tbody>
    </table></div>
    @if (more()) { <button class="btn" style="margin-top: 20px" (click)="load()">Показать более старые</button> }
  `,
})
export class Audit {
  private api = inject(Api);
  protected entries = signal<AuditEntry[]>([]);
  protected more = signal(false);
  protected error = signal('');
  protected readonly actor = actorName;

  constructor() { this.load(); }

  protected load() {
    this.api.audit(this.entries().at(-1)?.id).subscribe({
      next: (list) => { this.entries.update((old) => [...old, ...list]); this.more.set(list.length === 50); },
      error: (e) => this.error.set(errorText(e)),
    });
  }
  protected action = (e: AuditEntry) => ACTIONS[`${e.action} ${e.entity}`] ?? `${e.action} ${e.entity}`;
  protected details = (e: AuditEntry) => `№${e.entityId} ` + Object.values(e.details).filter((v) => typeof v === 'string').join(', ');
}
