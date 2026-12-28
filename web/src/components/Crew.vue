<script setup lang="ts">
/** The services as characters. They react to the real state of the system. */
import { computed, onUnmounted, ref } from 'vue'
import { useLive } from '../lib/live'

const live = useLive()
const CREW = [
  { id: 'go', name: 'Проверяющий', tech: 'Go', job: 'Обходит сервисы из шести регионов',
    why: 'Проверки выполняет пул из 32 горутин. Если воркеры заняты, проверка пропускается: опоздавшая проверка измеряет уже не то. При остановке начатые проверки доводятся до конца и сохраняются.' },
  { id: 'nats', name: 'Почтальон', tech: 'NATS JetStream', job: 'Доставляет результаты',
    why: 'Сообщения могут прийти повторно. Поэтому у инцидентов есть частичный уникальный индекс в PostgreSQL: сколько раз ни доставь аномалию, инцидент откроется один.' },
  { id: 'python', name: 'Аналитик', tech: 'Python', job: 'Отличает сбой от шума',
    why: 'Сравнивает задержку с медианой и MAD, на которые почти не влияют одиночные выбросы. Тревогу поднимает, только если плохо минимум в половине регионов несколько проверок подряд.' },
  { id: 'angular', name: 'Дежурный', tech: 'Angular', job: 'Разбирает инциденты',
    why: 'Админка с ролями и журналом действий. Роль читается из базы при каждом запросе, поэтому отобранные права перестают действовать сразу, а не когда истечёт токен.' },
  { id: 'vue', name: 'Ведущий', tech: 'Vue', job: 'Показывает всё это вам',
    why: 'События приходят по WebSocket. Если связь оборвалась, сайт переподключается с растущей паузой и заново загружает состояние, чтобы не потерять пропущенное.' },
] as const

const picked = ref<(typeof CREW)[number]>(CREW[2])
const rate = ref<number | null>(null)
let seen = live.checksSeen
const timer = setInterval(() => {
  rate.value = (live.checksSeen - seen) / 3
  seen = live.checksSeen
}, 3000)
onUnmounted(() => clearInterval(timer))
const mood = computed(() => (live.alarm ? 'alarm' : 'calm'))
</script>

<template>
  <div class="crew" :class="mood">
    <div class="stage">
      <button v-for="(c, n) in CREW" :key="c.id" class="hero" :class="c.id" :aria-pressed="picked.id === c.id" :style="{ '--n': n }" @click="picked = c">
        <svg viewBox="0 0 160 190" aria-hidden="true">
          <ellipse class="shade" cx="80" cy="182" rx="44" ry="6" />
          <g class="body">
            <g class="legs"><path class="leg a" d="M64 146v32h-10" /><path class="leg b" d="M96 146v32h10" /></g>

            <template v-if="c.id === 'go'">
              <path class="limb" d="M36 100 16 118" /><path class="limb wave" d="M124 100l22-20" />
              <circle class="fill" cx="50" cy="42" r="13" /><circle class="fill" cx="110" cy="42" r="13" />
              <rect class="fill" x="32" y="36" width="96" height="116" rx="46" />
              <path class="mark" d="M46 118h16l7-15 11 28 8-13h26" />
            </template>
            <template v-else-if="c.id === 'nats'">
              <path class="limb" d="M28 104 8 92" /><path class="limb wave" d="M132 104l20-18" />
              <rect class="fill" x="22" y="54" width="116" height="96" rx="12" />
              <path class="flap" d="M26 60l54 40 54-40" />
              <path class="cap" d="M46 54c0-34 68-34 68 0z" /><path class="cap" d="M40 50h84v7H40z" />
            </template>
            <template v-else-if="c.id === 'python'">
              <path class="limb" d="M44 108 22 126" />
              <rect class="fill" x="40" y="20" width="80" height="132" rx="24" />
              <path class="mark" d="M59 138v-7M73 138v-20M87 138v-13M101 138v-5" />
              <g class="wave"><path class="limb" d="M118 108l16-10" /><circle class="lens" cx="142" cy="84" r="15" /><path class="limb thin" d="M136 98l-4 14" /></g>
            </template>
            <template v-else-if="c.id === 'angular'">
              <path class="limb" d="M34 106 14 124" /><path class="limb wave" d="M126 106l20-16" />
              <path class="siren" d="M62 32c0-26 36-26 36 0z" /><path class="cap" d="M54 32h52v8H54z" />
              <path class="fill" d="M80 38l50 18-8 74-42 24-42-24-8-74z" />
              <path class="mark" d="M58 122h44" />
            </template>
            <template v-else>
              <path class="limb" d="M20 102 4 118" /><path class="limb wave" d="M140 102l16-22" />
              <path class="limb thin" d="M80 48 62 22M80 48l18-26" />
              <rect class="fill" x="16" y="46" width="128" height="104" rx="18" />
              <path class="mark chart" d="M32 132l18-10 16 6 20-18 18 10 24-16" />
            </template>

            <g class="face">
              <g class="eyes"><circle cx="64" cy="82" r="11" /><circle cx="96" cy="82" r="11" /><circle class="pupil" cx="66" cy="83" r="5" /><circle class="pupil" cx="98" cy="83" r="5" /></g>
              <path class="smile" d="M71 99q9 8 18 0" /><ellipse class="gasp" cx="80" cy="102" rx="5" ry="6" />
            </g>
          </g>
        </svg>
        <strong>{{ c.name }}</strong><span class="tech">{{ c.tech }}</span><span class="job">{{ c.job }}</span>
      </button>
      <div class="belt" aria-hidden="true"><i v-for="n in 9" :key="n" :style="{ animationDelay: `${n * -0.9}s` }" /></div>
    </div>
    <div class="note">
      <h3>{{ picked.name }}: почему так сделано</h3>
      <p>{{ picked.why }}</p>
      <p class="num rate"><template v-if="rate === null">Считаем, сколько проверок идёт по конвейеру…</template><template v-else>Сейчас по конвейеру идёт {{ rate.toLocaleString('ru', { maximumFractionDigits: 1 }) }} проверок в секунду</template></p>
    </div>
  </div>
</template>

<style scoped>
.stage { position: relative; display: grid; grid-template-columns: repeat(5, 1fr); gap: 12px; }
.hero { position: relative; z-index: 1; display: grid; justify-items: center; align-content: start; padding: 0 4px 12px; border: 0; background: none; color: #fff; text-align: center; border-radius: 16px; }
.hero svg { width: min(100%, 190px); margin-bottom: 34px; overflow: visible; }
.hero strong { font: 600 20px var(--display); }
.hero[aria-pressed='true'] strong { text-decoration: underline; text-decoration-thickness: 3px; text-decoration-color: var(--red); text-underline-offset: 6px; }
.tech { font-weight: 600; margin-top: 4px; }
.job { color: #aeb8bf; font-size: 15px; line-height: 1.4; }
.belt { position: absolute; left: -20vw; right: -20vw; top: 0; margin-top: min(225px, 22.5%); height: 14px; background: #2b3238; overflow: hidden; }
@media (min-width: 1000px) { .belt { margin-top: 224px; } }
.belt i { position: absolute; top: 3px; left: 0; width: 26px; height: 8px; border-radius: 3px; background: #fff; animation: ride 8.1s linear infinite; }
.alarm .belt i:nth-child(3n) { background: var(--red); }
@keyframes ride { to { transform: translateX(160vw); } }

.fill { fill: #d5dbe0; }
.go .fill { fill: #fff; } .python .fill { fill: #aab5bd; } .angular .fill { fill: #fff; } .vue .fill { fill: #d5dbe0; }
.shade { fill: #000; opacity: .5; }
.limb, .leg { fill: none; stroke: #fff; stroke-width: 8; stroke-linecap: round; stroke-linejoin: round; }
.thin { stroke-width: 5; }
.mark, .flap { fill: none; stroke: #101315; stroke-width: 4; stroke-linecap: round; stroke-linejoin: round; }
.flap { stroke: #7d8991; }
.cap { fill: #7d8991; }
.lens { fill: #ffffff55; stroke: #fff; stroke-width: 6; }
.siren { fill: #7d8991; }
.eyes circle { fill: #fff; stroke: #101315; stroke-width: 3; }
.eyes .pupil { fill: #101315; stroke: none; }
.smile { fill: none; stroke: #101315; stroke-width: 4; stroke-linecap: round; }
.gasp { fill: #101315; display: none; }
.alarm .smile { display: none; } .alarm .gasp { display: inline; }
.alarm .siren { fill: var(--red); animation: flash .5s steps(2) infinite; }
.alarm .vue .chart { stroke: var(--red); }

.body { animation: bob 2.4s ease-in-out calc(var(--n) * -.45s) infinite; }
.go .body { animation-duration: 1.2s; }
.wave { transform-origin: 118px 104px; animation: wave 2.6s ease-in-out calc(var(--n) * -.7s) infinite; }
.eyes { transform-origin: 80px 82px; animation: blink 4.5s calc(var(--n) * -.9s) infinite; }
.pupil { animation: look 6s calc(var(--n) * -1.3s) infinite; }
.go .leg { animation: step .6s ease-in-out infinite alternate; }
.go .leg.b { animation-delay: -.6s; }
.alarm .body { animation-duration: .7s; } .alarm .wave { animation-duration: .5s; }
.hero:hover .body { animation-duration: .6s; }
@keyframes bob { 50% { transform: translateY(-7px); } }
@keyframes wave { 50% { transform: rotate(-22deg); } }
@keyframes blink { 0%, 94%, 100% { transform: scaleY(1); } 97% { transform: scaleY(.08); } }
@keyframes look { 0%, 40%, 100% { transform: none; } 50%, 80% { transform: translateX(-5px); } }
@keyframes step { from { transform: translateY(0); } to { transform: translateY(-9px); } }
@keyframes flash { to { fill: #fff; } }

.note { margin-top: 40px; display: grid; gap: 10px; min-height: 190px; }
.note h3 { font-size: 26px; }
.note p { font-size: 18px; color: #d5dbe0; }
.note .rate { font-size: 16px; color: #aeb8bf; }
@media (max-width: 999px) {
  .stage { display: flex; overflow-x: auto; scroll-snap-type: x mandatory; margin-inline: -20px; padding-inline: 20px; }
  .hero { flex: 0 0 176px; scroll-snap-align: center; }
  .hero svg { width: 160px; }
  .belt { display: none; }
}
</style>
