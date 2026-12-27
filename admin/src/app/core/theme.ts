import { Injectable, signal } from '@angular/core';

/** Shares the choice with the public site through the same storage key. */
@Injectable({ providedIn: 'root' })
export class Theme {
  private system = matchMedia('(prefers-color-scheme: dark)');
  readonly dark = signal(this.current());

  constructor() {
    this.system.addEventListener('change', () => this.dark.set(this.current()));
  }

  toggle() {
    const next = this.dark() ? 'light' : 'dark';
    document.documentElement.dataset['theme'] = next;
    try {
      localStorage.setItem('pulse-theme', next);
    } catch {
      // Storage is blocked: the choice lasts until the page is closed.
    }
    this.dark.set(this.current());
  }

  private current(): boolean {
    const chosen = document.documentElement.dataset['theme'];
    return chosen ? chosen === 'dark' : this.system.matches;
  }
}
