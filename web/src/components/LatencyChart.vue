<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue'
import type { Incident, Point } from '../lib/api'
import { ms, time } from '../lib/format'

const props = withDefaults(defineProps<{ points: Point[]; incidents?: Incident[]; height?: number }>(), { incidents: () => [], height: 320 })

const box = ref<HTMLElement>()
const width = ref(800)
const hover = ref<number | null>(null)
let observer: ResizeObserver
onMounted(() => {
  observer = new ResizeObserver(([e]) => (width.value = e!.contentRect.width))
  observer.observe(box.value!)
})
onUnmounted(() => observer.disconnect())

const pad = { left: 58, right: 12, top: 14, bottom: 30 }

const view = computed(() => {
  const pts = props.points.map((p) => ({ ...p, t: Date.parse(p.at) }))
  if (pts.length < 2) return null
  const from = pts[0]!.t
  const to = pts.at(-1)!.t
  const peak = Math.max(100, ...pts.map((p) => p.p95 ?? 0)) * 1.1
  const step = [25, 50, 100, 200, 250, 500, 1000, 2000].find((s) => peak / s <= 5) ?? 2000
  const top = Math.ceil(peak / step) * step
  const x = (t: number) => pad.left + ((t - from) / (to - from)) * (width.value - pad.left - pad.right)
  const y = (v: number) => pad.top + (1 - v / top) * (props.height - pad.top - pad.bottom)

  // Buckets without successful checks break the line instead of faking a value.
  const line = (key: 'p50' | 'p95') => {
    let d = ''
    let pen = false
    for (const p of pts) {
      const v = p[key]
      if (v === null) { pen = false; continue }
      d += `${pen ? 'L' : 'M'}${x(p.t).toFixed(1)},${y(v).toFixed(1)}`
      pen = true
    }
    return d
  }
  const labels = Math.max(2, Math.min(6, Math.floor(width.value / 130)))
  return {
    pts, x, y,
    p50: line('p50'),
    p95: line('p95'),
    grid: Array.from({ length: top / step + 1 }, (_, i) => i * step),
    ticks: Array.from({ length: labels }, (_, i) => from + ((i + 0.5) / labels) * (to - from)),
    errors: pts.filter((p) => p.errors > 0),
    spans: props.incidents
      .map((i) => ({ id: i.id, a: Math.max(Date.parse(i.openedAt), from), b: Math.min(i.resolvedAt ? Date.parse(i.resolvedAt) : to, to) }))
      .filter((s) => s.b > s.a),
  }
})
const tip = computed(() => (view.value && hover.value !== null ? view.value.pts[hover.value] : undefined))

function move(e: PointerEvent) {
  if (!view.value) return
  const px = e.clientX - box.value!.getBoundingClientRect().left
  let best = 0
  view.value.pts.forEach((p, i) => {
    if (Math.abs(view.value!.x(p.t) - px) < Math.abs(view.value!.x(view.value!.pts[best]!.t) - px)) best = i
  })
  hover.value = best
}
</script>

<template>
  <div>
  <div ref="box" class="chart" :style="{ height: `${height}px` }" @pointermove="move" @pointerleave="hover = null">
    <svg v-if="view" :width="width" :height="height" role="img" aria-label="Графік затримки">
      <rect v-for="s in view.spans" :key="s.id" class="span" :x="view.x(s.a)" :y="pad.top" :width="Math.max(2, view.x(s.b) - view.x(s.a))" :height="height - pad.top - pad.bottom" />
      <g v-for="g in view.grid" :key="g">
        <line class="grid" :x1="pad.left" :x2="width - pad.right" :y1="view.y(g)" :y2="view.y(g)" />
        <text :x="pad.left - 10" :y="view.y(g) + 4" text-anchor="end">{{ g }}</text>
      </g>
      <text v-for="t in view.ticks" :key="t" :x="view.x(t)" :y="height - 8" text-anchor="middle">{{ time(new Date(t).toISOString()) }}</text>
      <path class="p95" :d="view.p95" />
      <path class="p50" :d="view.p50" />
      <rect v-for="p in view.errors" :key="p.t" class="fail" :x="view.x(p.t) - 1.5" :y="height - pad.bottom - 14" width="3" height="14" />
      <line v-if="tip" class="cursor" :x1="view.x(tip.t)" :x2="view.x(tip.t)" :y1="pad.top" :y2="height - pad.bottom" />
    </svg>
    <p v-else class="empty">Збираємо дані…</p>
    <div v-if="tip && view" class="tip num" :style="{ left: `${Math.min(Math.max(view.x(tip.t), 90), width - 90)}px` }">
      <b>{{ time(tip.at) }}</b>
      <span>Зазвичай: {{ tip.p50 === null ? 'немає відповіді' : ms(tip.p50) }}</span>
      <span>Найгірші 5%: {{ tip.p95 === null ? 'немає відповіді' : ms(tip.p95) }}</span>
      <span v-if="tip.errors">Помилок: {{ tip.errors }} із {{ tip.total }}</span>
    </div>
  </div>
  <p class="key"><span class="k50">Медіана, мс</span><span class="k95">95-й перцентиль</span><span class="kin">Інцидент</span><span class="kf">Помилки</span></p>
  </div>
</template>

<style scoped>
.chart { position: relative; touch-action: pan-y; }
svg { display: block; position: absolute; inset: 0; }
text { font-size: 13px; fill: var(--soft); font-variant-numeric: tabular-nums; }
.grid { stroke: var(--grid); }
.p50 { fill: none; stroke: var(--ink); stroke-width: 3; stroke-linejoin: round; }
.p95 { fill: none; stroke: #8b969e; stroke-width: 1.5; }
.span { fill: #e8251a26; }
.fail { fill: var(--red); }
.cursor { stroke: var(--ink); stroke-dasharray: 3 3; }
.empty { display: grid; place-items: center; height: 100%; max-width: none; color: var(--soft); }
.tip { position: absolute; top: 0; transform: translateX(-50%); display: grid; padding: 10px 14px; border-radius: 10px; background: var(--ink); color: var(--on-ink); font-size: 14px; white-space: nowrap; pointer-events: none; }
.key { display: flex; flex-wrap: wrap; gap: 6px 22px; max-width: none; margin-top: 10px; font-size: 14px; color: var(--soft); }
.key span::before { content: ''; display: inline-block; width: 18px; height: 3px; margin-right: 8px; vertical-align: 4px; background: var(--ink); }
.key .k95::before { height: 1.5px; background: #8b969e; }
.key .kin::before { height: 12px; vertical-align: -1px; background: #e8251a40; }
.key .kf::before { width: 3px; height: 12px; vertical-align: -1px; background: var(--red); }
</style>
