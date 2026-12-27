import { defineStore } from 'pinia'
import { computed, ref } from 'vue'
import { api, type Check, type Incident, type Monitor } from './api'

export const useLive = defineStore('live', () => {
  const monitors = ref<Monitor[]>([])
  const incidents = ref<Incident[]>([])
  const connected = ref(false)
  const failed = ref(false)
  const toast = ref<Incident | null>(null)
  const checksSeen = ref(0)
  const listeners = new Set<(c: Check) => void>()

  const active = computed(() => incidents.value.filter((i) => i.status !== 'resolved'))
  const alarm = computed(() => active.value.length > 0)

  function applyCheck(check: Check) {
    checksSeen.value++
    const monitor = monitors.value.find((m) => m.id === check.monitorId)
    if (monitor) {
      const at = monitor.latest.findIndex((c) => c.region === check.region)
      if (at < 0) monitor.latest.push(check)
      else if (check.time >= monitor.latest[at]!.time) monitor.latest[at] = check
      if (monitor.state === 'pending') monitor.state = 'up'
    }
    listeners.forEach((fn) => fn(check))
  }

  function applyIncident(incident: Incident) {
    const at = incidents.value.findIndex((i) => i.id === incident.id)
    if (at < 0) incidents.value.unshift(incident)
    else incidents.value[at] = incident
    const monitor = monitors.value.find((m) => m.id === incident.monitorId)
    if (monitor) {
      const own = active.value.filter((i) => i.monitorId === monitor.id)
      monitor.state = own.some((i) => i.kind === 'down') ? 'down' : own.length ? 'degraded' : 'up'
    }
    if (incident.status !== 'acknowledged') toast.value = incident
  }

  async function refresh() {
    try {
      const [m, i] = await Promise.all([api.overview(), api.incidents()])
      monitors.value = m
      incidents.value = i
      failed.value = false
    } catch {
      failed.value = true
    }
  }

  let started = false
  function start() {
    if (started) return
    started = true
    let attempt = 0
    const connect = () => {
      const ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/api/ws`)
      ws.onopen = () => {
        attempt = 0
        connected.value = true
        void refresh() // events were missed while offline
      }
      ws.onmessage = (e) => {
        const { type, data } = JSON.parse(e.data)
        if (type === 'check') applyCheck(data)
        else if (type === 'incident') applyIncident(data)
      }
      ws.onclose = () => {
        connected.value = false
        // Jitter keeps clients from reconnecting all at once after a deploy.
        setTimeout(connect, Math.min(15_000, 500 * 2 ** attempt++) * (0.5 + Math.random()))
      }
    }
    void refresh()
    connect()
    setInterval(refresh, 30_000)
  }

  function onCheck(fn: (c: Check) => void) {
    listeners.add(fn)
    return () => listeners.delete(fn)
  }

  return { monitors, incidents, connected, failed, toast, checksSeen, active, alarm, applyCheck, applyIncident, start, onCheck }
})
