import { fileURLToPath } from 'node:url'
import vue from '@vitejs/plugin-vue'
import type { Plugin } from 'vite'
import { defineConfig } from 'vitest/config'

const at = (path: string) => fileURLToPath(new URL(path, import.meta.url))

// The browser build starts from another file and has no server, see ../sim.
const isBrowser = !!process.env.BROWSER_BUILD
const browser: Plugin = { name: 'browser', transformIndexHtml: { order: 'pre', handler: (html) => html.replace('/src/main.ts', '/src/browser.ts') } }

export default defineConfig({
  plugins: [vue(), isBrowser ? browser : null],
  define: { BROWSER_BUILD: isBrowser },
  resolve: { alias: { '@sim': at('../sim') } },
  server: { proxy: { '/api': { target: 'http://localhost:8090', ws: true } } },
  test: { environment: 'happy-dom' },
})
