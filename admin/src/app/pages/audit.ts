import { DatePipe } from '@angular/common';
import { Component, inject, signal } from '@angular/core';
import { Api } from '../core/api';
import { actorName, AuditEntry, errorText } from '../core/models';

const ACTIONS: Record<string, string> = {
  'create monitor': 'Створено монітор', 'update monitor': 'Змінено монітор', 'delete monitor': 'Видалено монітор',
  'create user': 'Створено користувача', 'set_role user': 'Змінено роль',
  'create webhook': 'Додано вебхук', 'delete webhook': 'Видалено вебхук', 'enable webhook': 'Увімкнено вебхук', 'disable webhook': 'Вимкнено вебхук',
  'acknowledged incident': 'Взято інцидент у роботу', 'resolved incident': 'Закрито інцидент',
};

@Component({
  selector: 'app-audit',
  imports: [DatePipe],
  template: `
    <div class="head"><h1>Журнал дій</h1></div>
    @if (error()) { <p class="error" role="alert">{{ error() }}</p> }
    <div class="scroll"><table class="cards">
      <thead><tr><th>Коли</th><th>Хто</th><th>Дія</th><th>Подробиці</th></tr></thead>
      <tbody>
        @for (e of entries(); track e.id) {
          <tr><td data-label="Коли">{{ e.at | date: 'd MMM, HH:mm:ss' }}</td><td data-label="Хто">{{ actor(e.actor) }}</td><td>{{ action(e) }}</td><td class="muted">{{ details(e) }}</td></tr>
        }
      </tbody>
    </table></div>
    @if (more()) { <button class="btn" style="margin-top: 20px" (click)="load()">Показати старіші</button> }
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
