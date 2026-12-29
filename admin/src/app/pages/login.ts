import { Component, inject, signal } from '@angular/core';
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { Router } from '@angular/router';
import { finalize, Observable } from 'rxjs';
import { Api } from '../core/api';
import { errorText, User } from '../core/models';
import { Session } from '../core/session';

@Component({
  selector: 'app-login',
  imports: [ReactiveFormsModule],
  template: `
    <main>
      <a href="../">Pulse</a>
      <h1>Вхід до адмінки</h1>
      <button class="btn main" type="button" [disabled]="busy()" (click)="enter(api.demo())">Увійти без реєстрації</button>
      <p class="muted">{{ about }}</p>
      <form [formGroup]="form" (ngSubmit)="submit()">
        <label>Пошта <input id="email" type="email" formControlName="email" autocomplete="username" /></label>
        <label>Пароль <input id="password" type="password" formControlName="password" autocomplete="current-password" /></label>
        <button class="btn" [disabled]="busy() || form.invalid">Увійти з паролем</button>
      </form>
      @if (error()) { <p class="error" role="alert">{{ error() }}</p> }
    </main>
  `,
  styles: `
    :host { display: grid; place-items: center; min-height: calc(100dvh - var(--note, 0px)); padding: 16px; background: var(--field); }
    main { display: grid; gap: 16px; width: min(420px, 100%); padding: 36px; border-radius: 18px; background: var(--paper); }
    a { font: 700 24px var(--display); text-decoration: none; }
    .main { padding: 0 8px; }
    form { display: grid; gap: 14px; margin-top: 8px; padding-top: 22px; border-top: 1px solid var(--line); }
  `,
})
export class Login {
  protected readonly about = BROWSER_BUILD
    ? 'Демо-доступ адміністратора. Усе, що ви зміните, залишиться тільки в цьому браузері.'
    : 'Демо-доступ із роллю редактора: можна додавати свої монітори та вести інциденти.';
  protected api = inject(Api);
  private session = inject(Session);
  private router = inject(Router);
  protected busy = signal(false);
  protected error = signal('');
  protected form = inject(FormBuilder).nonNullable.group({
    email: ['', [Validators.required, Validators.email]],
    password: ['', Validators.required],
  });

  protected submit() {
    const { email, password } = this.form.getRawValue();
    this.enter(this.api.login(email, password));
  }

  protected enter(request: Observable<User>) {
    this.busy.set(true);
    this.error.set('');
    request.pipe(finalize(() => this.busy.set(false))).subscribe({
      next: (user) => { this.session.user.set(user); void this.router.navigateByUrl('/monitors'); },
      error: (e) => this.error.set(errorText(e)),
    });
  }
}
