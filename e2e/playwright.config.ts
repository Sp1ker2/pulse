import { defineConfig } from '@playwright/test'

export default defineConfig({
  testDir: '.',
  testMatch: ['pulse.spec.ts', 'api.spec.ts'],
  timeout: 90_000,
  workers: 1, // tests share one running system
  forbidOnly: !!process.env.CI,
  use: {
    actionTimeout: 15_000,
    launchOptions: { args: ['--mute-audio'] },
    baseURL: process.env.BASE_URL ?? 'http://localhost:8090',
    channel: process.env.CI ? undefined : 'chrome',
    viewport: { width: 1440, height: 900 },
    trace: 'retain-on-failure',
  },
})
