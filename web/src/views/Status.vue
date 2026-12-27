<script setup lang="ts">
import { computed } from 'vue'
import IncidentList from '../components/IncidentList.vue'
import ServiceList from '../components/ServiceList.vue'
import { useLive } from '../lib/live'

const live = useLive()
const title = computed(() => {
  if (!live.monitors.length) return 'Проверяем сервисы…'
  const names = [...new Set(live.active.map((i) => i.monitorName))]
  if (!names.length) return 'Все сервисы работают'
  return `Есть проблемы: ${names.join(', ')}`
})
</script>

<template>
  <section class="head" :class="{ alarm: live.alarm }"><div class="wrap"><h1>{{ title }}</h1></div></section>
  <section class="band white"><div class="wrap"><h2>Доступность за сутки</h2><ServiceList class="gap" /></div></section>
  <section class="band white last"><div class="wrap"><h2>Последние инциденты</h2><IncidentList class="gap" :incidents="live.incidents" /></div></section>
</template>

<style scoped>
.head { padding-block: clamp(56px, 10vw, 130px); transition: background .6s, color .6s; }
.head.alarm { background: var(--red); color: #fff; }
.gap { margin-top: 24px; }
.last { padding-top: 0; }
</style>
