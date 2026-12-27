<script setup lang="ts">
/**
 * Every flying dot is a real check of the selected monitor. Its flight time is
 * proportional to the measured latency, so a slow service visibly crawls.
 */
import { geoDistance, geoGraticule10, geoInterpolate, geoOrthographic, geoPath } from 'd3-geo'
import { onMounted, onUnmounted, ref } from 'vue'
import { feature } from 'topojson-client'
import type { GeometryCollection, Topology } from 'topojson-specification'
import world from 'world-atlas/land-110m.json'
import type { Check } from '../lib/api'
import { REGIONS, ms } from '../lib/format'
import { useLive } from '../lib/live'
import { dark } from '../lib/theme'

const props = defineProps<{ monitorId: number | null }>()
const live = useLive()
const canvas = ref<HTMLCanvasElement>()

const HOME: [number, number] = [4.9, 52.37] // Amsterdam
const land = feature(world as unknown as Topology, (world as unknown as Topology).objects.land as GeometryCollection)
const graticule = geoGraticule10()
const DAY = { ink: '#101315', onInk: '#fff', land: '#2a3137', grid: '#10131514', arc: '#7d8991', sea: ['#ffffff', '#f1f4f6', '#a9b4bc'] }
const NIGHT = { ink: '#eef2f5', onInk: '#101315', land: '#b9c4cc', grid: '#ffffff12', arc: '#7d8991', sea: ['#46525b', '#2b343a', '#0f1316'] }
const RED = '#e8251a'

interface Flight { region: string; ok: boolean; slow: boolean; start: number; time: number }
let flights: Flight[] = []
const last: Record<string, Check> = {}
let stop = () => {}

onMounted(() => {
  const el = canvas.value!
  const ctx = el.getContext('2d')!
  const still = matchMedia('(prefers-reduced-motion: reduce)').matches
  let lon = 40
  let lat = -22
  let size = 0
  let frame = 0
  let visible = true
  let previous = 0
  let drag: { x: number; y: number } | null = null

  const projection = geoOrthographic().clipAngle(90)
  const path = geoPath(projection, ctx)

  /** A point of an arc raised above the surface, or null behind the globe. */
  function lifted(point: [number, number], height: number): [number, number] | null {
    const [l, p] = projection.rotate()
    const flat = projection(point)
    if (!flat || geoDistance(point, [-l, -p]) > Math.PI / 2) return null
    const c = size / 2
    return [c + (flat[0] - c) * (1 + height), c + (flat[1] - c) * (1 + height)]
  }

  function draw(now: number) {
    const dt = Math.min(now - previous, 50)
    previous = now
    if (!still && !drag) lon += dt * 0.004
    const look = dark.value ? NIGHT : DAY
    const r = size * 0.42
    const c = size / 2
    projection.scale(r).translate([c, c]).rotate([lon, lat])
    ctx.clearRect(0, 0, size, size)

    ctx.fillStyle = '#0002'
    ctx.beginPath()
    ctx.ellipse(c, c + r * 1.06, r * 0.7, r * 0.055, 0, 0, 7)
    ctx.fill()
    const sea = ctx.createLinearGradient(c - r, c - r, c + r, c + r)
    sea.addColorStop(0, look.sea[0]!)
    sea.addColorStop(0.55, look.sea[1]!)
    sea.addColorStop(1, look.sea[2]!)
    ctx.fillStyle = sea
    ctx.beginPath()
    ctx.arc(c, c, r, 0, 7)
    ctx.fill()
    ctx.strokeStyle = look.grid
    ctx.lineWidth = 1
    ctx.beginPath()
    path(graticule)
    ctx.stroke()
    ctx.fillStyle = look.land
    ctx.beginPath()
    path(land)
    ctx.fill()

    for (const [region, { at }] of Object.entries(REGIONS)) {
      const bad = last[region] && !last[region].ok
      const line = geoInterpolate(HOME, at)
      const height = Math.min(0.32, geoDistance(HOME, at) * 0.16)
      ctx.strokeStyle = bad ? RED : look.arc
      ctx.lineWidth = bad ? 2.5 : 1.5
      ctx.beginPath()
      let pen = false
      for (let i = 0; i <= 48; i++) {
        const p = lifted(line(i / 48), Math.sin((i / 48) * Math.PI) * height)
        if (!p) pen = false
        else if (pen) ctx.lineTo(...p)
        else { ctx.moveTo(...p); pen = true }
      }
      ctx.stroke()
    }

    flights = flights.filter((f) => now - f.start < f.time * 2 + 500)
    for (const f of flights) {
      const at = REGIONS[f.region]?.at
      if (!at) continue
      // There and back: region → service → region.
      const t = still ? 0.5 : (now - f.start) / f.time
      const k = t <= 1 ? 1 - t : t - 1
      const line = geoInterpolate(HOME, at)
      const height = Math.min(0.32, geoDistance(HOME, at) * 0.16)
      if (t >= 1 && (!f.ok || t >= 2)) {
        const spot = lifted(f.ok ? at : HOME, 0)
        const age = f.ok ? (now - f.start - f.time * 2) / 500 : (now - f.start - f.time) / 500
        if (spot && age < 1) {
          ctx.globalAlpha = 1 - age
          ctx.strokeStyle = f.ok ? look.ink : RED
          ctx.lineWidth = 3
          ctx.beginPath()
          ctx.arc(spot[0], spot[1], 5 + age * 22, 0, 7)
          ctx.stroke()
          ctx.globalAlpha = 1
        }
        continue
      }
      for (let tail = 5; tail >= 0; tail--) {
        const tk = Math.min(1, Math.max(0, k + (t <= 1 ? tail : -tail) * 0.018))
        const p = lifted(line(tk), Math.sin(tk * Math.PI) * height)
        if (!p) continue
        ctx.globalAlpha = 1 - tail / 6
        ctx.fillStyle = f.ok && !f.slow ? look.ink : RED
        ctx.beginPath()
        ctx.arc(p[0], p[1], 5.5 - tail * 0.7, 0, 7)
        ctx.fill()
      }
      ctx.globalAlpha = 1
    }

    const font = Math.max(13, size * 0.022)
    ctx.font = `600 ${font}px "Inter Tight Variable", Arial, sans-serif`
    ctx.textBaseline = 'middle'
    const placed: [number, number, number][] = []
    for (const [region, { city, at }] of Object.entries(REGIONS)) {
      const p = lifted(at, 0)
      if (!p) continue
      const check = last[region]
      const bad = check && !check.ok
      ctx.fillStyle = '#fff'
      ctx.strokeStyle = bad ? RED : look.ink
      ctx.lineWidth = 3
      ctx.beginPath()
      ctx.arc(p[0], p[1], 5, 0, 7)
      ctx.fill()
      ctx.stroke()
      const text = check ? `${city}  ${bad ? 'сбой' : ms(check.latencyMs)}` : city
      const w = ctx.measureText(text).width + 18
      const h = font * 1.9
      const x = Math.min(Math.max(p[0] - w / 2, 2), size - w - 2)
      const free = (top: number) => placed.every(([px, py, pw]) => x + w < px || px + pw < x || Math.abs(top - py) > h)
      const y = [p[1] + 12, p[1] - 12 - h].find(free)
      if (y === undefined) continue // no room: the point itself is still drawn
      placed.push([x, y, w])
      ctx.fillStyle = bad ? RED : look.ink
      ctx.beginPath()
      ctx.roundRect(x, y, w, h, 7)
      ctx.fill()
      ctx.fillStyle = bad ? '#fff' : look.onInk
      ctx.fillText(text, x + 9, y + h / 2 + 1)
    }
    frame = visible ? requestAnimationFrame(draw) : 0
  }

  const resize = new ResizeObserver(() => {
    size = el.clientWidth
    const dpr = Math.min(devicePixelRatio, 2)
    el.width = el.height = Math.round(size * dpr)
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
  })
  resize.observe(el)
  // No work while the globe is scrolled out of view.
  const seen = new IntersectionObserver(([e]) => {
    visible = e!.isIntersecting
    if (visible && !frame) { flights = []; frame = requestAnimationFrame(draw) }
  })
  seen.observe(el)
  frame = requestAnimationFrame(draw)

  el.onpointerdown = (e) => { drag = { x: e.clientX, y: e.clientY }; el.setPointerCapture(e.pointerId) }
  el.onpointermove = (e) => {
    if (!drag) return
    lon += (e.clientX - drag.x) * 0.3
    lat = Math.max(-60, Math.min(60, lat - (e.clientY - drag.y) * 0.3))
    drag = { x: e.clientX, y: e.clientY }
  }
  el.onpointerup = el.onpointercancel = () => { drag = null }

  let shown: number | null = null
  const off = live.onCheck((check) => {
    if (check.monitorId !== props.monitorId) return
    if (shown !== check.monitorId) {
      shown = check.monitorId
      flights = []
      for (const k in last) delete last[k]
    }
    last[check.region] = check
    flights.push({ region: check.region, ok: check.ok, slow: check.latencyMs > 600, start: performance.now(), time: 500 + Math.min(check.latencyMs, 2500) * 1.6 })
  })

  stop = () => { cancelAnimationFrame(frame); visible = false; resize.disconnect(); seen.disconnect(); off() }
})
onUnmounted(() => stop())
</script>

<template>
  <canvas ref="canvas" role="img" aria-label="Глобус с проверками сервиса из шести регионов в реальном времени" />
</template>

<style scoped>
canvas { display: block; width: 100%; aspect-ratio: 1; cursor: grab; touch-action: pan-y; }
canvas:active { cursor: grabbing; }
</style>
