import { Component, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { Router, RouterLink, RouterLinkActive, RouterOutlet } from '@angular/router';
import { merge, switchMap } from 'rxjs';
import { Api } from './core/api';
import { Live } from './core/live';
import { ROLES } from './core/models';
import { Session } from './core/session';
import { ThemeSwitch } from './theme-switch';

@Component({
  selector: 'app-shell',
  imports: [RouterOutlet, RouterLink, RouterLinkActive, ThemeSwitch],
  template: `
    <aside [class.alarm]="active() > 0">
      <a class="logo" href="../">Pulse</a>
      <nav>
        <a routerLink="/monitors" routerLinkActive="on">Мониторы</a>
        <a routerLink="/incidents" routerLinkActive="on">Инциденты @if (active()) { <b>{{ active() }}</b> }</a>
        @if (session.isAdmin()) {
          <a routerLink="/webhooks" routerLinkActive="on">Вебхуки</a>
          <a routerLink="/users" routerLinkActive="on">Пользователи</a>
          <a routerLink="/audit" routerLinkActive="on">Журнал</a>
        }
      </nav>
      <div class="who">
        <span>{{ live.connected() ? 'Живые данные' : 'Переподключаемся…' }}</span>
        <strong>{{ session.user()?.email }}</strong>
        <span>{{ role() }}</span>
        <div class="tools"><button class="btn" (click)="logout()">Выйти</button><app-theme-switch /></div>
      </div>
    </aside>
    <main><router-outlet /></main>
  `,
  styles: `
    :host { display: grid; grid-template-columns: 250px minmax(0, 1fr); min-height: calc(100dvh - var(--note, 0px)); }
    aside { position: sticky; top: var(--note, 0px); height: calc(100dvh - var(--note, 0px)); display: flex; flex-direction: column; gap: 28px; padding: 26px 20px; background: var(--field); transition: background .5s, color .5s; }
    .alarm { background: var(--red); color: #fff; }
    .logo { font: 700 28px var(--display); text-decoration: none; padding-left: 12px; }
    nav { display: grid; gap: 4px; }
    nav a { display: flex; justify-content: space-between; align-items: center; min-height: 44px; padding: 0 12px; border-radius: 9px; text-decoration: none; font-weight: 500; }
    nav a:hover { background: light-dark(#ffffff59, #ffffff26); }
    nav .on, nav .on:hover { background: var(--ink); color: var(--on-ink); }
    nav b { min-width: 26px; padding: 1px 8px; border-radius: 13px; background: #fff; color: #c21409; text-align: center; }
    .who { margin-top: auto; display: grid; gap: 2px; padding-left: 12px; font-size: 14px; overflow-wrap: anywhere; }
    .who .tools { flex-wrap: nowrap; align-items: center; margin-top: 8px; } .who .btn { color: var(--ink); }
    main { padding: 34px clamp(16px, 3.5vw, 52px) 60px; }
    @media (max-width: 820px) {
      :host { grid-template-columns: minmax(0, 1fr); grid-template-rows: auto 1fr; }
      aside { z-index: 5; top: 0; height: auto; display: grid; grid-template-columns: 1fr auto; align-items: center; gap: 4px 12px; padding: 8px 16px; }
      .logo { padding: 0; font-size: 24px; }
      nav { grid-row: 2; grid-column: 1 / -1; display: flex; overflow-x: auto; margin-inline: -16px; padding-inline: 16px; scrollbar-width: none; }
      nav a { flex: none; gap: 8px; }
      .who { margin: 0; padding: 0; }
      .who > span, .who > strong { display: none; }
      .who .tools { margin: 0; }
    }
  `,
})
export class Shell {
  protected session = inject(Session);
  protected live = inject(Live);
  private api = inject(Api);
  private router = inject(Router);
  protected active = signal(0);
  protected role = () => { const u = this.session.user(); return u ? ROLES[u.role] : ''; };

  constructor() {
    merge(this.live.opened$, this.live.incidents$)
      .pipe(switchMap(() => this.api.incidents('active')), takeUntilDestroyed())
      .subscribe({ next: (list) => this.active.set(list.length), error: () => {} });
  }

  protected logout() {
    this.api.logout().subscribe(() => {
      this.session.user.set(null);
      void this.router.navigateByUrl('/login');
    });
  }
}
