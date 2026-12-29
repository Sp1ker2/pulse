<script setup lang="ts">
import { computed } from 'vue'
import type { Monitor } from '../lib/api'
import { dayBars } from '../lib/bars'
import { percent, time } from '../lib/format'

const props = defineProps<{ bars: Monitor['bars'] }>()
const items = computed(() =>
  dayBars(props.bars).map((b) => ({ ...b, title: `${time(b.at)}: ${b.share === null ? 'немає вимірювань' : percent(b.share)}` })),
)
</script>

<template>
  <div class="bars" role="img" aria-label="Доступність за 24 години, крок 30 хвилин">
    <i v-for="(b, n) in items" :key="b.at" :title="b.title" :style="{ '--n': n }"
      :class="{ none: b.share === null, bad: b.share !== null && b.share < 99, part: b.share !== null && b.share >= 99 && b.share < 100 }" />
  </div>
</template>

<style scoped>
.bars { display: flex; gap: 2px; height: 36px; }
i { flex: 1; border-radius: 2px; background: var(--ink); transform-origin: bottom; animation: grow .5s cubic-bezier(.3, 1.4, .5, 1) calc(var(--n) * 12ms) backwards; }
@keyframes grow { from { transform: scaleY(0); } }
i:hover { transform: scaleY(1.15); }
.none { background: var(--line); height: 6px; align-self: end; }
.part { background: linear-gradient(to top, var(--ink) 75%, var(--red) 75%); }
.bad { background: var(--red); }
</style>
