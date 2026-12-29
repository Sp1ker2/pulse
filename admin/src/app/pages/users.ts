import { DatePipe } from '@angular/common';
import { Component, inject, signal } from '@angular/core';
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { Api } from '../core/api';
import { errorText, Role, ROLES, User } from '../core/models';
import { Session } from '../core/session';

@Component({
  selector: 'app-users',
  imports: [DatePipe, ReactiveFormsModule],
  template: `
    <div class="head"><h1>Користувачі</h1></div>
    @if (error()) { <p class="error" role="alert">{{ error() }}</p> }
    <div class="scroll"><table class="cards">
      <thead><tr><th>Пошта</th><th>Роль</th><th>Створено</th></tr></thead>
      <tbody>
        @for (u of users(); track u.id) {
          <tr>
            <td><strong>{{ u.email }}</strong></td>
            <td><select [attr.aria-label]="'Роль ' + u.email" [disabled]="u.id === session.user()?.id" (change)="setRole(u, $any($event.target))">
              @for (r of roles; track r[0]) { <option [value]="r[0]" [selected]="r[0] === u.role">{{ r[1] }}</option> }
            </select></td>
            <td data-label="Створено">{{ u.createdAt | date: 'd MMMM y' }}</td>
          </tr>
        }
      </tbody>
    </table></div>

    <h2>Новий користувач</h2>
    <form [formGroup]="form" (ngSubmit)="create()">
      <label>Пошта <input id="new-email" type="email" formControlName="email" autocomplete="off" /></label>
      <label>Пароль, від 10 символів <input id="new-password" type="password" formControlName="password" autocomplete="new-password" /></label>
      <label>Роль <select id="new-role" formControlName="role">@for (r of roles; track r[0]) { <option [value]="r[0]">{{ r[1] }}</option> }</select></label>
      <button class="btn main" [disabled]="form.invalid">Створити</button>
    </form>
  `,
  styles: `
    td select { width: 180px; } h2 { margin: 44px 0 16px; }
    form { display: grid; grid-template-columns: repeat(auto-fit, minmax(210px, 1fr)); gap: 14px; align-items: end; max-width: 980px; }
  `,
})
export class Users {
  private api = inject(Api);
  protected session = inject(Session);
  protected readonly roles = Object.entries(ROLES);
  protected users = signal<User[]>([]);
  protected error = signal('');
  protected form = inject(FormBuilder).nonNullable.group({
    email: ['', [Validators.required, Validators.email]],
    password: ['', [Validators.required, Validators.minLength(10)]],
    role: 'viewer' as Role,
  });
  private fail = (e: unknown) => this.error.set(errorText(e));

  constructor() { this.load(); }

  private load() {
    this.api.users().subscribe({ next: (list) => this.users.set(list), error: this.fail });
  }

  protected setRole(user: User, select: HTMLSelectElement) {
    this.error.set('');
    this.api.setRole(user.id, select.value as Role).subscribe({
      next: () => this.load(),
      error: (e) => { select.value = user.role; this.fail(e); },
    });
  }

  protected create() {
    const { email, password, role } = this.form.getRawValue();
    this.error.set('');
    this.api.createUser(email, password, role).subscribe({ next: () => { this.form.reset(); this.load(); }, error: this.fail });
  }
}
