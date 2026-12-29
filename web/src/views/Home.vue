<script setup lang="ts">
import { computed, onUnmounted, ref, watch } from 'vue'
import Crew from '../components/Crew.vue'
import Globe from '../components/Globe.vue'
import LatencyChart from '../components/LatencyChart.vue'
import ServiceList from '../components/ServiceList.vue'
import { api, type Point } from '../lib/api'
import { median, ms, seconds } from '../lib/format'
import { useLive } from '../lib/live'

const live = useLive()
const TEXT = BROWSER_BUILD
  ? {
      dots: 'Кожна точка — одна перевірка: що повільніша відповідь, то повільніше вона летить. Відповіді тут вигадані: ця версія нікуди не звертається.',
      history: 'Сервіси та їхні відповіді вигадані просто в браузері. Правила, за якими знаходять збої, ті самі, що й у повній версії.',
      crew: 'П’ять частин повної версії.',
    }
  : {
      dots: 'Кожна точка — справжня перевірка: що повільніша відповідь, то повільніше вона летить. Відстані до регіонів у демо імітуються.',
      history: 'Першу добу історії створено під час запуску як приклад, далі йдуть справжні вимірювання.',
      crew: 'П’ять частин системи.',
    }
const picked = ref<number | null>(null)
const monitor = computed(() => live.monitors.find((m) => m.id === picked.value) ?? null)
/** Only these may be broken: the others belong to a real neighbour system. */
const demos = computed(() => live.monitors.filter((m) => m.demoService))
watch(demos, (list) => { if (picked.value === null && list[0]) picked.value = list[0].id }, { immediate: true })

const latency = computed(() => median(monitor.value?.latest.filter((c) => c.ok).map((c) => c.latencyMs) ?? []))
const failing = computed(() => monitor.value?.latest.filter((c) => !c.ok).length ?? 0)
const readout = computed(() => {
  if (!monitor.value?.latest.length) return '…'
  return failing.value * 2 > monitor.value.latest.length || latency.value === null ? 'збій' : ms(latency.value)
})

// ---- experiment: break the service and time the reaction
interface Run { monitorId: number; mode: 'latency' | 'errors'; startedAt: number; endsAt: number }
const run = ref<Run | null>(null)
const busy = ref(false)
const error = ref('')
const now = ref(Date.now())
const offset = ref(0) // server clock minus browser clock

const incident = computed(() => {
  const r = run.value
  if (!r) return null
  const own = live.incidents.filter((i) => i.monitorId === r.monitorId && Date.parse(i.openedAt) >= r.startedAt)
  return own.find((i) => i.kind === (r.mode === 'errors' ? 'down' : 'latency')) ?? own[0] ?? null
})
const clock = computed(() => now.value + offset.value)
const steps = computed(() => {
  const r = run.value
  if (!r) return []
  const i = incident.value
  const since = (t: number) => seconds(Math.max(0, t - r.startedAt))
  const ended = clock.value >= r.endsAt
  return [
    { text: 'Сервіс зламано', value: '0 с', done: true },
    { text: i ? 'Збій знайдено, інцидент відкрито' : 'Шукаємо аномалію', value: since(i ? Date.parse(i.openedAt) : clock.value), done: !!i },
    { text: ended ? 'Поломка закінчилася' : 'Поломка закінчиться сама', value: ended ? since(r.endsAt) : `за ${Math.ceil((r.endsAt - clock.value) / 1000)} с`, done: ended },
    { text: i?.resolvedAt ? 'Інцидент закрито' : 'Чекаємо на відновлення', value: i?.resolvedAt ? since(Date.parse(i.resolvedAt)) : '', done: !!i?.resolvedAt },
  ]
})
const finished = computed(() => !!incident.value?.resolvedAt)
const running = computed(() => !!run.value && !finished.value && clock.value < run.value.endsAt + 30_000)

async function breakIt(mode: Run['mode']) {
  if (!monitor.value) return
  busy.value = true
  error.value = ''
  try {
    const r = await api.chaos(monitor.value.id, mode)
    offset.value = Date.parse(r.startedAt) - Date.now()
    now.value = Date.now()
    run.value = { monitorId: monitor.value.id, mode, startedAt: Date.parse(r.startedAt), endsAt: Date.parse(r.endsAt) }
  } catch (e) {
    error.value = (e as Error).message
  } finally {
    busy.value = false
  }
}

// ---- chart
const points = ref<Point[]>([])
async function loadSeries() {
  const id = picked.value
  if (id === null || document.hidden) return
  const next = await api.series(id, '15m').catch(() => null)
  if (next && id === picked.value) points.value = next
}
watch(picked, () => { points.value = []; void loadSeries() }, { immediate: true })
const timers = [setInterval(loadSeries, 4000), setInterval(() => (now.value = Date.now()), 100)]
onUnmounted(() => timers.forEach(clearInterval))

const chartIncidents = computed(() => live.incidents.filter((i) => i.monitorId === picked.value))
</script>

<template>
  <section class="hero" :class="{ alarm: live.alarm }">
    <div class="wrap grid">
      <div class="left">
        <h1>Зламайте сервіс, а Pulse це помітить</h1>
        <p class="lede">Шість демо-сервісів перевіряються кожні 3 секунди із шести регіонів. Виберіть один і влаштуйте йому збій.</p>

        <div class="chips" role="group" aria-label="Сервіс">
          <button v-for="m in demos" :key="m.id" class="chip" :aria-pressed="m.id === picked" @click="picked = m.id">{{ m.name }}</button>
        </div>

        <div class="readout num" data-testid="readout">{{ readout }}</div>

        <div class="actions">
          <button class="btn" :disabled="busy || running || !monitor" @click="breakIt('errors')">Покласти</button>
          <button class="btn light" :disabled="busy || running || !monitor" @click="breakIt('latency')">Сповільнити</button>
        </div>
        <p v-if="error" class="error" role="alert">{{ error }}</p>

        <ol v-if="run" class="steps" data-testid="steps">
          <li v-for="s in steps" :key="s.text" :class="{ done: s.done }"><span>{{ s.text }}</span><b class="num">{{ s.value }}</b></li>
        </ol>
      </div>
      <div class="right">
        <Globe :monitor-id="picked" />
        <p>{{ TEXT.dots }}</p>
      </div>
    </div>
  </section>

  <section class="band white">
    <div class="wrap">
      <h2>{{ monitor?.name ?? 'Сервіс' }}: останні 15 хвилин</h2>
      <LatencyChart class="gap" :points="points" :incidents="chartIncidents" />
    </div>
  </section>

  <section id="services" class="band">
    <div class="wrap">
      <h2>Усі сервіси за добу</h2>
      <ServiceList class="gap" />
      <p class="small">{{ TEXT.history }}</p>
    </div>
  </section>

  <section id="inside" class="band black">
    <div class="wrap">
      <h2>Хто тут працює</h2>
      <p class="sub">{{ TEXT.crew }} Натисніть на будь-яку, щоб дізнатися, яке рішення за нею стоїть. Під час збою вони хвилюються по-справжньому.</p>
      <Crew />
    </div>
  </section>
</template>

<style scoped>
.hero { background: var(--field); transition: background .6s, color .6s; overflow: clip; }
.hero.alarm { background: var(--red); color: #fff; }
.grid { display: grid; grid-template-columns: minmax(0, 5fr) minmax(0, 7fr); gap: 24px; align-items: center; padding-block: 16px 56px; min-height: min(820px, 100vh - 72px - var(--note, 0px)); }
.left { display: grid; gap: 20px; }
.lede { font-size: 18px; max-width: 46ch; }
.readout { font: 700 clamp(72px, 9.5vw, 132px)/.95 var(--display); letter-spacing: -.05em; white-space: nowrap; }
.actions { display: flex; gap: 12px; }
.actions .btn { min-width: 140px; min-height: 54px; font-size: 18px; }
.right { margin-right: -5vw; }
.right p { font-size: 14px; max-width: 58ch; margin: 0 auto; padding-right: 5vw; }
.steps { list-style: none; margin: 0; padding: 0; max-width: 460px; }
.steps li { display: flex; justify-content: space-between; gap: 16px; padding: 9px 0; border-top: 1.5px solid currentColor; }
.steps .done { font-weight: 600; }
.steps .done span::before { content: '✓ '; }
.gap { margin-top: 28px; }
.small { margin-top: 20px; font-size: 14px; color: var(--soft); }
.black { background: var(--night); color: #fff; overflow: clip; }
.sub { margin: 14px 0 44px; font-size: 18px; color: #c8d0d6; }
@media (max-width: 860px) {
  .grid { grid-template-columns: minmax(0, 1fr); }
  .right { margin: 0; }
  .right p { padding: 0; }
}
@media (max-height: 520px) and (min-width: 640px) {
  .grid { grid-template-columns: minmax(0, 3fr) minmax(0, 2fr); padding-block: 4px 20px; min-height: 0; }
  .left { gap: 10px; }
  .left h1 { font-size: 28px; }
  .lede { font-size: 15px; }
  .readout { font-size: 56px; }
  .right p { display: none; }
  .actions .btn { min-height: 44px; }
}
@media (max-width: 860px) and (max-height: 700px) {
  .lede { font-size: 16px; }
  .left { gap: 12px; }
  .left h1 { font-size: 30px; }
  .readout { font-size: 60px; }
  .chips { flex-wrap: nowrap; overflow-x: auto; margin-inline: -20px; padding: 3px 20px; scrollbar-width: none; }
  .chip { flex: none; }
}
@media (min-width: 861px) and (min-height: 521px) and (max-height: 820px) {
  .grid { padding-block: 0 32px; align-items: start; }
  .left { gap: 14px; padding-top: 32px; }
  .readout { font-size: 96px; }
}
@media (max-width: 380px) { .actions .btn { min-width: 0; flex: 1; padding: 0 12px; } }
</style>
