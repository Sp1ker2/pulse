<script setup lang="ts">
import type { Incident } from '../lib/api'
import { city, dateTime, duration, incidentText } from '../lib/format'
defineProps<{ incidents: Incident[] }>()
</script>

<template>
  <p v-if="!incidents.length">Інцидентів поки не було. Влаштувати збій можна <RouterLink to="/">на головній</RouterLink>.</p>
  <ul v-else>
    <li v-for="i in incidents" :key="i.id">
      <span class="state" :class="i.status === 'resolved' ? 'up' : 'down'">{{ i.status === 'resolved' ? 'Закрито' : 'Триває зараз' }}</span>
      <div>
        <strong>{{ i.monitorName }} {{ incidentText(i) }}</strong>
        <p>{{ dateTime(i.openedAt) }}, тривалість {{ duration(i.openedAt, i.resolvedAt) }}. Першими помітили: {{ i.regions.map(city).join(', ') }}</p>
      </div>
    </li>
  </ul>
</template>

<style scoped>
ul { list-style: none; margin: 0; padding: 0; }
li { display: grid; grid-template-columns: 150px minmax(0, 1fr); gap: 4px 20px; padding: 16px 0; border-top: 1px solid var(--line); }
strong { font: 600 18px var(--display); }
li p { color: var(--soft); }
@media (max-width: 600px) { li { grid-template-columns: 1fr; } }
</style>
