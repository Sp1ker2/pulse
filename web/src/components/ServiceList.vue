<script setup lang="ts">
import { STATE, median, ms, percent } from '../lib/format'
import { useLive } from '../lib/live'
import type { Monitor } from '../lib/api'
import UptimeBars from './UptimeBars.vue'

const live = useLive()
const latency = (m: Monitor) => {
  const v = median(m.latest.filter((c) => c.ok).map((c) => c.latencyMs))
  return v === null ? '—' : ms(v)
}
</script>

<template>
  <ul>
    <li v-for="m in live.monitors" :key="m.id">
      <RouterLink :to="`/services/${m.id}`">
        <span class="name">{{ m.name }}</span>
        <span class="state" :class="m.state">{{ STATE[m.state] }}</span>
        <UptimeBars class="bars" :bars="m.bars" />
        <span class="num up">{{ percent(m.uptime) }}</span>
        <span class="num lat">{{ latency(m) }}</span>
      </RouterLink>
    </li>
  </ul>
</template>

<style scoped>
ul { list-style: none; margin: 0; padding: 0; border-bottom: 2px solid var(--ink); }
a { display: grid; grid-template-columns: 170px 150px minmax(0, 1fr) 84px 84px; gap: 20px; align-items: center; padding: 18px 0; border-top: 2px solid var(--ink); text-decoration: none; }
a:hover .name { text-decoration: underline; }
.name { font: 600 21px var(--display); }
.up, .lat { text-align: right; font-weight: 600; white-space: nowrap; }
@media (max-width: 860px) {
  a { grid-template-columns: 1fr auto; gap: 10px 16px; }
  .bars { grid-column: 1 / -1; }
  .up { text-align: left; }
}
</style>
