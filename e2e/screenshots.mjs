// Regenerates docs/img from the running system: node screenshots.mjs <dir for GIF frames>
import { chromium } from '@playwright/test'
import { mkdirSync } from 'node:fs'

const base = process.env.BASE_URL ?? 'http://localhost:8090'
const frames = process.argv[2]
const out = new URL('../docs/img/', import.meta.url).pathname
mkdirSync(frames, { recursive: true })
mkdirSync(out, { recursive: true })

const browser = await chromium.launch({ channel: 'chrome', args: ['--mute-audio'] })
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
page.on('console', (m) => m.type() === 'error' && console.log('console error:', m.text()))
page.on('pageerror', (e) => console.log('page error:', e.message))
const shot = (name) => page.screenshot({ path: `${out}${name}.png` })

await page.goto(base)
await page.waitForTimeout(4500)
let n = 0
let recording = true
const recorder = (async () => {
  while (recording) {
    const started = Date.now()
    await page.screenshot({ path: `${frames}/${String(n++).padStart(3, '0')}.jpg`, type: 'jpeg', quality: 85 })
    await page.waitForTimeout(Math.max(0, 200 - (Date.now() - started)))
  }
})()
await page.waitForTimeout(1500)
await page.getByRole('button', { name: 'Покласти' }).click()
await page.getByText('Збій знайдено').waitFor({ timeout: 25_000 })
await page.waitForTimeout(3500)
recording = false
await recorder
await shot('alarm')
await page.locator('#inside').screenshot({ path: `${out}crew.png` })

await page.getByRole('button', { name: 'Відкрити адмінку' }).click()
await page.waitForURL('**/admin/monitors')
await page.waitForTimeout(1500)
await shot('admin')
await page.goto(`${base}/admin/incidents`)
await page.getByRole('button', { name: 'Взяти в роботу' }).first().click()
await page.getByRole('button', { name: 'Історія' }).first().click()
await page.waitForTimeout(800)
await shot('incidents')
await page.goto(`${base}/admin/monitors/3`)
await page.waitForTimeout(2000)
await shot('report')
console.log(`${n} frames`)
await browser.close()
