import { DecimalPipe } from '@angular/common';
import { Component, computed, inject, input } from '@angular/core';
import { rxResource } from '@angular/core/rxjs-interop';
import { RouterLink } from '@angular/router';
import { Api } from '../core/api';
import { errorText, Forecast, REGIONS } from '../core/models';

const W = 900, H = 260, L = 50, B = 26;

@Component({
  selector: 'app-monitor-report',
  imports: [DecimalPipe, RouterLink],
  template: `
    <a routerLink="/monitors">Усі монітори</a>
    <h1>{{ monitor()?.name ?? 'Звіт' }}</h1>

    @if (report.error()) { <p class="error">{{ text(report.error()) }}</p> }
    @if (report.hasValue()) {
      @let r = report.value()!;
      <div class="figures">
        <div class="main"><b>{{ r.uptime | number: '1.0-3' }}%</b><span>доступність за добу, перевірок: {{ r.checks | number }}</span></div>
        <div [class.bad]="r.errorBudget < 0">
          <b>{{ r.errorBudget < 0 ? 'Вичерпано' : (r.errorBudget | number: '1.0-0') + '%' }}</b>
          <span>бюджет помилок за цілі 99,9%</span>
        </div>
        <div><b>{{ r.incidents }}</b><span>кількість інцидентів{{ r.mttrSeconds === null ? '' : ', у середньому ' + (r.mttrSeconds | number: '1.0-0') + ' с до закриття' }}</span></div>
      </div>

      <div class="cols">
        <section>
          <h2>Затримка</h2>
          @for (p of [['Зазвичай (p50)', r.p50], ['p95', r.p95], ['p99', r.p99]]; track p[0]) {
            <div class="line"><span>{{ p[0] }}</span><i [style.width.%]="share(p[1], r.p99)"></i><b>{{ $any(p[1]) | number: '1.0-0' }} мс</b></div>
          }
        </section>
        <section>
          <h2>За регіонами, p50</h2>
          @for (g of r.regions; track g.region) {
            <div class="line"><span>{{ regions[g.region] }}</span><i [style.width.%]="share(g.p50, slowest())"></i><b>{{ g.p50 | number: '1.0-0' }} мс</b></div>
          }
        </section>
      </div>
    }

    <h2>Прогноз затримки на 15 хвилин</h2>
    @if (chart(); as c) {
      <div class="scroll">
        <svg [attr.viewBox]="'0 0 ' + w + ' ' + h" role="img" aria-label="Затримка за годину та прогноз">
          @for (g of c.grid; track g.v) {
            <line [attr.x1]="l" [attr.x2]="w" [attr.y1]="g.y" [attr.y2]="g.y" /><text x="0" [attr.y]="g.y + 4">{{ g.v }}</text>
          }
          <path class="band" [attr.d]="c.band" /><path class="hist" [attr.d]="c.history" /><path class="next" [attr.d]="c.forecast" />
          <text [attr.x]="c.split" [attr.y]="h - 4" text-anchor="middle">зараз</text>
        </svg>
      </div>
      <p class="muted">Медіана за хвилину, мс. Червоним показано прогноз за методом Холта із загасаючим трендом, тлом — інтервал 95%.</p>
    } @else { <p class="muted">{{ forecast.error() ? text(forecast.error()) : 'Рахуємо…' }}</p> }
  `,
  styles: `
    h1 { margin: 14px 0 26px; } h2 { margin: 44px 0 16px; }
    .figures { display: grid; grid-template-columns: 1.5fr 1fr 1fr; background: var(--field); border-radius: 16px; }
    .figures div { display: grid; align-content: end; gap: 4px; padding: 24px; }
    .figures b { font: 600 32px var(--display); } .figures .main b { font-size: clamp(40px, 6vw, 68px); line-height: 1; letter-spacing: -.03em; }
    .bad b { color: var(--bad); }
    .cols { display: grid; grid-template-columns: repeat(auto-fit, minmax(300px, 1fr)); gap: 0 56px; }
    .line { display: grid; grid-template-columns: 138px minmax(0, 1fr) 76px; gap: 12px; align-items: center; padding: 5px 0; }
    .line i { height: 20px; border-radius: 3px; background: var(--ink); } .line b { text-align: right; white-space: nowrap; }
    svg { display: block; width: 100%; min-width: 620px; } line { stroke: var(--line); } text { font-size: 13px; fill: var(--soft); }
    .hist, .next { fill: none; stroke: var(--ink); stroke-width: 2.5; } .next { stroke: var(--red); } .band { fill: #e0221724; }
    @media (max-width: 700px) { .figures { grid-template-columns: 1fr; } }
  `,
})
export class MonitorReport {
  private api = inject(Api);
  readonly id = input.required<string>();
  protected readonly regions = REGIONS;
  protected readonly text = errorText;
  protected readonly w = W;
  protected readonly h = H;
  protected readonly l = L;

  private monitors = rxResource({ stream: () => this.api.monitors() });
  protected monitor = computed(() => this.monitors.hasValue() ? this.monitors.value()?.find((m) => m.id === +this.id()) : undefined);
  protected report = rxResource({ params: () => +this.id(), stream: ({ params }) => this.api.report(params) });
  protected forecast = rxResource({ params: () => +this.id(), stream: ({ params }) => this.api.forecast(params) });
  protected slowest = computed(() => this.report.hasValue() ? Math.max(...this.report.value()!.regions.map((r) => r.p50 ?? 0)) : 1);
  protected chart = computed(() => (this.forecast.hasValue() ? draw(this.forecast.value()!) : null));

  protected share = (value: unknown, max: number | null) => (max ? (Number(value) / max) * 100 : 0);
}

function draw({ history, forecast }: Forecast) {
  const last = history.at(-1)!;
  const joined = [{ at: last.at, value: last.value, low: last.value, high: last.value }, ...forecast];
  const from = Date.parse(history[0].at);
  const to = Date.parse(forecast.at(-1)!.at);
  const peak = Math.max(50, ...history.map((p) => p.value), ...forecast.map((p) => p.high));
  const step = [20, 50, 100, 200, 500, 1000].find((s) => peak / s <= 5) ?? 2000;
  const top = Math.ceil(peak / step) * step;
  const x = (at: string) => L + ((Date.parse(at) - from) / (to - from)) * (W - L);
  const y = (v: number) => 10 + (1 - v / top) * (H - B - 10);
  const path = (points: { at: string; value: number }[]) => 'M' + points.map((p) => `${x(p.at).toFixed(1)},${y(p.value).toFixed(1)}`).join('L');
  const edge = [...joined.map((p) => ({ at: p.at, value: p.high })), ...[...joined].reverse().map((p) => ({ at: p.at, value: p.low }))];
  return {
    history: path(history), forecast: path(joined), band: path(edge) + 'Z', split: x(last.at),
    grid: Array.from({ length: top / step + 1 }, (_, i) => ({ v: i * step, y: y(i * step) })),
  };
}
