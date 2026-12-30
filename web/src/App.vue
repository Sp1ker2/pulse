<script setup lang="ts">
import { onUnmounted, ref, watch } from 'vue'
import { api } from './lib/api'
import { incidentText } from './lib/format'
import { useLive } from './lib/live'
import { dark, toggleTheme } from './lib/theme'

const live = useLive()
live.start()

const loginError = ref('')
async function openAdmin() {
  loginError.value = ''
  try {
    await api.demoLogin()
    location.href = `${import.meta.env.BASE_URL}admin/`
  } catch (e) {
    loginError.value = (e as Error).message
  }
}

let timer = 0
watch(() => live.toast, (t) => {
  clearTimeout(timer)
  if (t) timer = window.setTimeout(() => (live.toast = null), 7000)
})
onUnmounted(() => clearTimeout(timer))
const docs = `${import.meta.env.BASE_URL}docs/`
</script>

<template>
  <header class="top" :class="{ alarm: live.alarm }">
    <div class="wrap row">
      <RouterLink to="/" class="logo" aria-label="Pulse, на головну">
        <svg viewBox="0 0 34 20" width="38" aria-hidden="true"><path d="M1 11h7l4-9 6 16 4-7h11" /></svg>Pulse
      </RouterLink>
      <nav>
        <RouterLink to="/#services">Сервіси</RouterLink>
        <RouterLink to="/#inside">Як влаштовано</RouterLink>
        <RouterLink to="/status">Статус</RouterLink>
      </nav>
      <button class="theme" :aria-label="dark ? 'Увімкнути світлу тему' : 'Увімкнути темну тему'" @click="toggleTheme">
        <svg viewBox="0 0 24 24" width="24" aria-hidden="true">
          <g v-if="dark"><circle cx="12" cy="12" r="4.5" /><path d="M12 2v2.5M12 19.500V22M2 12h2.500M19.500 12H22M5 5l1.700 1.700M17.300 17.300 19 19M19 5l-1.700 1.700M6.700 17.300 5 19" /></g>
          <path v-else d="M20 14.500A8.500 8.500 0 0 1 9.500 4a8.500 8.500 0 1 0 10.500 10.500z" />
        </svg>
      </button>
      <button class="btn" @click="openAdmin">Відкрити адмінку</button>
    </div>
    <p v-if="loginError" class="wrap error" role="alert">{{ loginError }}</p>
    <p v-if="live.failed" class="wrap error" role="alert">Немає зв’язку із сервером. Дані оновляться, коли він відновиться.</p>
  </header>

  <main><RouterView /></main>

  <footer>
    <div class="wrap row">
      <span>Pulse. Навчальний проєкт: Go, Python, Vue, Angular. <a :href="docs">API</a></span>
      <span class="num">{{ live.connected ? 'Дані надходять у реальному часі' : 'Перепідключаємося…' }}</span>
    </div>
  </footer>

  <Transition name="toast">
    <div v-if="live.toast" class="toast" :class="{ ok: live.toast.status === 'resolved' }" role="status">
      <div>
        <strong>{{ live.toast.status === 'resolved' ? 'Інцидент закрито' : 'Новий інцидент' }}</strong>
        <span>{{ live.toast.monitorName }} {{ live.toast.status === 'resolved' ? 'знову в нормі' : incidentText(live.toast) }}</span>
      </div>
      <button aria-label="Закрити сповіщення" @click="live.toast = null">×</button>
    </div>
  </Transition>
</template>

<style scoped>
.top { position: sticky; top: 0; z-index: 10; background: var(--field); transition: background .6s, color .6s; }
.top.alarm { background: var(--red); color: #fff; }
.row { display: flex; align-items: center; gap: 28px; min-height: 72px; }
.logo { display: flex; align-items: center; gap: 10px; font: 700 24px var(--display); letter-spacing: -.02em; text-decoration: none; margin-right: auto; }
.logo path { fill: none; stroke: currentColor; stroke-width: 3; stroke-linecap: round; stroke-linejoin: round; stroke-dasharray: 60; animation: beat 5s ease-out infinite; }
@keyframes beat { 0% { stroke-dashoffset: 60 } 30%, 100% { stroke-dashoffset: 0 } }
nav { display: flex; gap: 24px; }
nav a { text-decoration: none; font-weight: 500; padding: 10px 0; }
nav a:hover { text-decoration: underline; }
.theme { display: grid; place-items: center; width: 44px; height: 44px; margin-right: -14px; border: 0; border-radius: 10px; background: none; }
.theme svg { fill: none; stroke: currentColor; stroke-width: 2; stroke-linecap: round; stroke-linejoin: round; }
.error { padding-bottom: 12px; }
footer { background: var(--night); color: #c8d0d6; border-top: 1px solid #2b3238; font-size: 15px; }
footer .row { justify-content: space-between; flex-wrap: wrap; gap: 4px 24px; padding-block: 22px; }
.toast { position: fixed; right: 20px; bottom: 20px; z-index: 20; display: flex; align-items: start; gap: 12px; width: min(400px, 100% - 40px); padding: 16px 8px 16px 20px;
  background: var(--night); color: #fff; border-radius: 14px; border: 2px solid var(--red); box-shadow: 0 18px 40px #0005; }
.toast.ok { border-color: #fff; }
.toast div { flex: 1; display: grid; }
.toast button { width: 44px; height: 44px; margin-top: -8px; border: 0; background: none; font-size: 24px; }
.toast-enter-active, .toast-leave-active { transition: transform .35s cubic-bezier(.2, 1.2, .4, 1), opacity .25s; }
.toast-enter-from, .toast-leave-to { transform: translateY(40px); opacity: 0; }
@media (max-width: 760px) {
  .top .row { flex-wrap: wrap; gap: 0 12px; padding-top: 8px; }
  nav { order: 1; flex: 1 0 100%; justify-content: space-between; gap: 12px; }
  .toast { top: 12px; bottom: auto; }
  .toast-enter-from, .toast-leave-to { transform: translateY(-40px); }
  .top .btn { padding: 0 14px; min-height: 44px; white-space: nowrap; }
}
@media (max-width: 760px), (max-height: 520px) { .top { position: static; } }
@media (max-height: 520px) { .row { min-height: 52px; } }
</style>
