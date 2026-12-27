<script setup lang="ts">
import { computed } from 'vue'
import type { Monitor } from '../lib/api'
import { percent, time } from '../lib/format'

const props = defineProps<{ bars: Monitor['bars'] }>()
const items = computed(() =>
  props.bars.map((b) => {
    const share = b.total ? (b.ok / b.total) * 100 : 100
    return { at: b.at, share, title: `${time(b.at)}: ${percent(share)}` }
  }),
)
</script>

<template>
  <div class="bars" role="img" aria-label="Доступность за 24 часа, шаг 30 минут">
    <i v-for="b in items" :key="b.at" :title="b.title" :class="{ bad: b.share < 99, part: b.share >= 99 && b.share < 100 }" />
  </div>
</template>

<style scoped>
.bars { display: flex; gap: 2px; height: 36px; }
i { flex: 1; border-radius: 2px; background: var(--ink); }
i:hover { transform: scaleY(1.15); }
.part { background: linear-gradient(to top, var(--ink) 75%, var(--red) 75%); }
.bad { background: var(--red); }
</style>
