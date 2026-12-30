import { defineConfig } from '@playwright/test'

// The browser version: node sim/build.mjs first, then npx playwright test -c browser.config.ts
const port = Number(process.env.PORT ?? 8223)
export default defineConfig({
  testDir: '.',
  testMatch: 'browser.spec.ts',
  timeout: 90_000,
  expect: { timeout: 10_000 },
  workers: 2,
  forbidOnly: !!process.env.CI,
  use: { launchOptions: { args: ['--mute-audio'] }, baseURL: `http://127.0.0.1:${port}/pulse/`, viewport: { width: 1440, height: 900 }, channel: process.env.CHANNEL, trace: 'retain-on-failure' },
  webServer: { command: 'node pages.mjs', url: `http://127.0.0.1:${port}/pulse/`, env: { PORT: `${port}` } },
})
