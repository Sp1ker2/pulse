import '@fontsource-variable/inter-tight/index.css'
import '@fontsource-variable/inter/index.css'
import './style.css'
import { createPinia } from 'pinia'
import { createApp } from 'vue'
import { createRouter, createWebHistory } from 'vue-router'
import App from './App.vue'
import Home from './views/Home.vue'

const router = createRouter({
  history: createWebHistory(import.meta.env.BASE_URL),
  scrollBehavior: (to, _from, saved) => saved ?? (to.hash ? { el: to.hash, behavior: 'smooth' } : { top: 0 }),
  routes: [
    { path: '/', component: Home, meta: { title: 'моніторинг сервісів' } },
    { path: '/status', component: () => import('./views/Status.vue'), meta: { title: 'статус сервісів' } },
    { path: '/services/:id(\\d+)', component: () => import('./views/Service.vue'), meta: { title: 'сервіс' } },
    { path: '/:rest(.*)*', component: () => import('./views/NotFound.vue'), meta: { title: 'сторінку не знайдено' } },
  ],
})
router.afterEach((to) => {
  document.title = `Pulse: ${String(to.meta.title)}`
})
createApp(App).use(createPinia()).use(router).mount('#app')
