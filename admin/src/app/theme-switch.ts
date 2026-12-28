import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { Theme } from './core/theme';

/** The sun folds its rays and the shadow turns it into a moon. */
@Component({
  selector: 'app-theme-switch',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `<button type="button" role="switch" aria-label="Тёмная тема" title="Тёмная тема" [attr.aria-checked]="theme.dark()" (click)="theme.toggle()">
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <mask id="moon"><rect width="24" height="24" fill="#fff" /><circle class="shadow" cx="12" cy="12" r="7" fill="#000" /></mask>
      <circle class="disc" cx="12" cy="12" r="8.5" mask="url(#moon)" />
      <path class="rays" d="M12 1.5v2.5M12 20v2.5M1.5 12H4M20 12h2.5M4.6 4.6l1.7 1.7M17.7 17.7l1.7 1.7M19.4 4.6l-1.7 1.7M6.3 17.7l-1.7 1.7" />
    </svg></button>`,
  styles: `
    button { display: grid; place-items: center; width: 44px; height: 44px; padding: 0; border: 0; border-radius: 50%; background: none; color: inherit; }
    button:hover { background: light-dark(#ffffff59, #ffffff26); }
    svg { width: 26px; height: 26px; overflow: visible; }
    .disc { fill: currentColor; transform-origin: center; transform: scale(.6); transition: transform .5s cubic-bezier(.4, 1.5, .5, 1); }
    .shadow { transform: translate(16px, -14px); transition: transform .5s cubic-bezier(.4, 0, .2, 1); }
    .rays { fill: none; stroke: currentColor; stroke-width: 2; stroke-linecap: round; transform-origin: center; transition: transform .5s, opacity .3s; }
    [aria-checked='true'] .disc { transform: none; }
    [aria-checked='true'] .shadow { transform: translate(4.5px, -3.5px); }
    [aria-checked='true'] .rays { transform: rotate(-90deg) scale(.4); opacity: 0; }
    @media (prefers-reduced-motion: reduce) { * { transition: none !important; } }`,
})
export class ThemeSwitch {
  protected theme = inject(Theme);
}
