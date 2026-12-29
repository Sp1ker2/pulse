<script setup lang="ts">
import { computed, onUnmounted, ref, watch } from 'vue'
import { useRoute } from 'vue-router'
import IncidentList from '../components/IncidentList.vue'
import LatencyChart from '../components/LatencyChart.vue'
import { api, type Point, type Range } from '../lib/api'
import { STATE, city, ms, percent } from '../lib/format'
import { useLive } from '../lib/live'

const live = useLive()
const route = useRoute()
const id = computed(() => Number(route.params.id))
const monitor = computed(() => live.monitors.find((m) => m.id === id.value))
const incidents = computed(() => live.incidents.filter((i) => i.monitorId === id.value))
const regions = computed(() => [...(monitor.value?.latest ?? [])].sort((a, b) => a.latencyMs - b.latencyMs))
const slowest = computed(() => Math.max(1, ...regions.value.map((r) => r.latencyMs)))

const RANGES: [Range, string][] = [['15m', '15 хвилин'], ['1h', 'Година'], ['24h', 'Доба']]
const range = ref<Range>('1h')
const points = ref<Point[]>([])
async function load() {
  const key = `${id.value}:${range.value}`
  const next = await api.series(id.value, range.value).catch(() => null)
  if (next && key === `${id.value}:${range.value}`) points.value = next
}
watch([id, range], () => { points.value = []; void load() }, { immediate: true })
const timer = setInterval(() => { if (!document.hidden) void load() }, 10_000)
onUnmounted(() => clearInterval(timer))
</script>

<template>
  <section v-if="monitor" class="head" :class="{ alarm: monitor.state === 'down' || monitor.state === 'degraded' }">
    <div class="wrap">
      <RouterLink to="/#services">Усі сервіси</RouterLink>
      <h1>{{ monitor.name }}</h1>
      <p>{{ STATE[monitor.state] }}. Доступність за добу {{ percent(monitor.uptime) }}</p>
    </div>
  </section>
  <section v-else class="head"><div class="wrap"><h1>{{ live.monitors.length ? 'Такого сервісу немає' : 'Завантажуємо…' }}</h1></div></section>

  <section v-if="monitor" class="band white">
    <div class="wrap">
      <div class="bar">
        <h2>Швидкість відповіді</h2>
        <div class="chips" role="group" aria-label="Період">
          <button v-for="[key, label] in RANGES" :key="key" class="chip" :aria-pressed="range === key" @click="range = key">{{ label }}</button>
        </div>
      </div>
      <LatencyChart class="gap" :points="points" :incidents="incidents" :height="380" />

      <h2 class="next">За регіонами зараз</h2>
      <ul>
        <li v-for="r in regions" :key="r.region">
          <span>{{ city(r.region) }}</span>
          <i :class="{ bad: !r.ok }" :style="{ width: `${r.ok ? (r.latencyMs / slowest) * 100 : 100}%` }" />
          <b class="num">{{ r.ok ? ms(r.latencyMs) : 'збій' }}</b>
        </li>
      </ul>
      <h2 class="next">Інциденти</h2>
      <IncidentList class="gap" :incidents="incidents" />
    </div>
  </section>
</template>

<style scoped>
.head { padding-block: 40px 56px; transition: background .6s, color .6s; }
.head.alarm { background: var(--red); color: #fff; }
h1 { margin: 18px 0 10px; }
.bar { display: flex; flex-wrap: wrap; justify-content: space-between; gap: 16px; }
.gap { margin-top: 24px; }
.next { margin-top: 64px; }
ul { list-style: none; padding: 0; margin: 24px 0 0; display: grid; gap: 12px; }
li { display: grid; grid-template-columns: 130px minmax(0, 1fr) 80px; gap: 16px; align-items: center; }
i { height: 26px; border-radius: 4px; background: var(--ink); transition: width .5s; }
.bad { background: var(--red); }
b { text-align: right; white-space: nowrap; }
</style>
