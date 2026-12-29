import { readFileSync } from 'node:fs'
import { expect, test, type Page } from '@playwright/test'

function failOnConsoleErrors(page: Page) {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  page.on('console', (m) => { if (m.type() === 'error' && !m.text().includes('401')) errors.push(m.text()) })
  return errors
}

test('visitor breaks a service, Pulse detects it and recovers', async ({ page }) => {
  const errors = failOnConsoleErrors(page)
  await page.goto('/')
  await page.getByRole('button', { name: 'Зображення' }).click()
  await expect(page.getByTestId('readout')).toContainText('мс')
  await page.getByRole('button', { name: 'Покласти' }).click()

  const steps = page.getByTestId('steps')
  await expect(steps).toContainText('Збій знайдено', { timeout: 25_000 })
  await expect(page.getByTestId('readout')).toHaveText('збій')
  await expect(page.getByRole('status')).toContainText('Зображення не відповідає')
  await expect(steps).toContainText('Інцидент закрито', { timeout: 60_000 })
  expect(errors).toEqual([])
})

test('demo editor manages own monitors but not public ones', async ({ page }) => {
  const errors = failOnConsoleErrors(page)
  await page.goto('/')
  await page.getByRole('button', { name: 'Відкрити адмінку' }).click()
  await expect(page.getByRole('heading', { name: 'Монітори' })).toBeVisible()
  await expect(page.getByRole('row', { name: /Оплата/ })).toContainText('Лише перегляд')
  await expect(page.getByRole('link', { name: 'Журнал' })).toHaveCount(0)

  // An address inside the private network must be refused by the SSRF guard.
  const name = `SSRF ${Date.now()}`
  await page.getByRole('button', { name: 'Додати монітор' }).click()
  await page.getByLabel('Назва').fill(name)
  await page.getByLabel('Адреса', { exact: true }).fill('http://postgres:5432/')
  await page.getByLabel('Інтервал, с').fill('3')
  await page.getByRole('button', { name: 'Зберегти' }).click()
  const row = page.getByRole('row', { name: new RegExp(name) })
  await expect(row).toContainText('Внутрішні адреси заборонені', { timeout: 15_000 })

  await row.getByRole('button', { name: 'Змінити' }).click()
  await page.getByRole('button', { name: 'Видалити' }).click()
  await page.getByRole('button', { name: 'Точно видалити?' }).click()
  await expect(row).toHaveCount(0)

  await page.getByRole('link', { name: 'Оплата' }).click()
  await expect(page.getByText('бюджет помилок')).toBeVisible()
  await expect(page.getByRole('img', { name: /прогноз/ })).toBeVisible()
  expect(errors).toEqual([])
})

test('an incident reaches a webhook; internal addresses and other roles do not', async ({ page, playwright, baseURL }) => {
  test.setTimeout(150_000)
  const errors = failOnConsoleErrors(page)
  const env = Object.fromEntries(readFileSync('../.env', 'utf8').split('\n').map((l) => l.split(/=(.*)/s).slice(0, 2)))
  const login = await page.request.post('/api/auth/login', { data: { email: env.ADMIN_EMAIL, password: env.ADMIN_PASSWORD } })
  expect(login.status()).toBe(200)
  await page.goto('/admin/webhooks')
  const add = async (url: string) => {
    await page.getByLabel('Адреса').fill(url)
    await page.getByRole('button', { name: 'Додати' }).click()
    await expect(page.locator('code')).toHaveText(/^whsec_/)
    return page.getByRole('region', { name: url })
  }
  const mark = Date.now()
  const good = await add(`http://demo-target:8081/hook?${mark}`)
  const bad = await add(`http://postgres:5432/?${mark}`)
  try {
    await good.getByRole('button', { name: 'Перевірити' }).click()
    await expect(good.getByRole('row', { name: /Перевірка/ })).toContainText('Доставлено', { timeout: 10_000 })
    await bad.getByRole('button', { name: 'Перевірити' }).click()
    await expect(bad.getByRole('row', { name: /Перевірка/ })).toContainText('Внутрішні адреси заборонені, повторимо о', { timeout: 10_000 })

    const monitors: { id: number; name: string }[] = await (await page.request.get('/api/monitors')).json()
    const { id } = monitors.find((m) => m.name === 'Оплата')!
    // An incident left by an earlier run would be continued, not opened.
    const active = async () => (await (await page.request.get(`/api/incidents?status=active&monitor=${id}`)).json()).length
    await expect.poll(active, { timeout: 70_000 }).toBe(0)
    await page.request.post('/api/public/chaos', { data: { monitorId: id, mode: 'errors' } })
    await expect(good.getByRole('row', { name: /Інцидент відкрито/ })).toContainText('Доставлено', { timeout: 30_000 })
    await page.setViewportSize({ width: 320, height: 640 })
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320)
    expect((await good.getByRole('checkbox', { name: 'Увімкнено' }).boundingBox())!.width).toBeGreaterThan(15)
    await page.reload()
    await expect(page.locator('code')).toHaveCount(0) // the secret is shown once
    expect(await (await page.request.get('/api/webhooks')).text()).not.toContain('whsec_')
    const demo = await playwright.request.newContext({ baseURL })
    await demo.post('/api/auth/demo', { data: {} })
    expect((await demo.get('/api/webhooks')).status()).toBe(403)
  } finally {
    for (const hook of await (await page.request.get('/api/webhooks')).json()) {
      if (hook.url.includes(mark)) await page.request.delete(`/api/webhooks/${hook.id}`)
    }
  }
  expect(errors).toEqual([])
})

test('after logout a stolen cookie is worthless', async ({ playwright, baseURL }) => {
  const thief = { extraHTTPHeaders: {} as Record<string, string>, baseURL }
  const user = await playwright.request.newContext({ baseURL })
  const login = await user.post('/api/auth/demo', { data: {} })
  thief.extraHTTPHeaders.Cookie = login.headers()['set-cookie']!.split(';')[0]!
  const stolen = await playwright.request.newContext(thief)
  expect((await stolen.get('/api/auth/me')).status()).toBe(200)
  await user.post('/api/auth/logout')
  expect((await stolen.get('/api/auth/me')).status()).toBe(401)
  // The demo account cannot reach what belongs to the administrator.
  const demo = await playwright.request.newContext({ baseURL })
  await demo.post('/api/auth/demo', { data: {} })
  for (const path of ['/api/users', '/api/audit']) expect((await demo.get(path)).status()).toBe(403)
})

test('logout closes a live stream that is already open', async ({ page, playwright, baseURL }) => {
  await page.goto('/')
  await page.request.post('/api/auth/demo', { data: {} })
  await page.evaluate(() => {
    const socket = new WebSocket(`${location.origin.replace('http', 'ws')}/api/ws`)
    const seen = Object.assign(window, { stream: 'opening' })
    socket.onopen = () => (seen.stream = 'open')
    socket.onclose = () => (seen.stream = 'closed')
  })
  const stream = () => page.evaluate(() => (window as unknown as { stream: string }).stream)
  await expect.poll(stream).toBe('open')
  const other = await playwright.request.newContext({ baseURL })
  await other.post('/api/auth/demo', { data: {} })
  await other.post('/api/auth/logout')
  await page.waitForTimeout(1000)
  expect(await stream()).toBe('open') // another session has ended, not this one
  await page.request.post('/api/auth/logout')
  await expect.poll(stream, { timeout: 3000 }).toBe('closed')
})

test('guest is sent to login, foreign origin is rejected', async ({ page, request }) => {
  await page.goto('/admin/users')
  await expect(page).toHaveURL(/\/admin\/login$/)
  const res = await request.post('/api/auth/demo', { headers: { Origin: 'https://evil.example', 'Sec-Fetch-Site': 'cross-site' }, data: {} })
  expect(res.status()).toBe(403)
})

for (const [width, height] of [[320, 640], [390, 844], [844, 390], [768, 1024], [1024, 768], [2560, 1440]] as const) {
  test(`every page fits ${width}x${height}`, async ({ page }) => {
    await page.setViewportSize({ width, height })
    await page.request.post('/api/auth/demo', { data: {} })
    for (const path of ['/', '/status', '/services/1', '/admin/monitors', '/admin/incidents']) {
      await page.goto(path)
      await expect(page.getByRole('heading').first()).toBeVisible()
      if (path.startsWith('/admin')) await expect(page.getByText('Завантажуємо…')).toHaveCount(0)
      const { extra, hidden } = await page.evaluate(() => ({
        extra: document.documentElement.scrollWidth - innerWidth,
        hidden: [...document.querySelectorAll('.scroll')].filter((s) => s.scrollWidth > s.clientWidth + 1).length,
      }))
      expect(extra, `${path} is wider than the screen`).toBeLessThanOrEqual(0)
      expect(hidden, `${path} hides a part of a table`).toBe(0)
    }
    await page.goto('/')
    await expect(page.getByRole('button', { name: 'Покласти' })).toBeEnabled()
    await expect(page.getByRole('link', { name: 'Статус' })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Покласти' })).toBeInViewport()
  })
}

test('theme choice is kept and shared with the admin', async ({ page }) => {
  const errors = failOnConsoleErrors(page)
  const background = () => page.evaluate(() => getComputedStyle(document.body).backgroundColor)
  await page.emulateMedia({ colorScheme: 'light' })
  await page.goto('/')
  const light = await background()
  await page.getByRole('button', { name: 'Увімкнути темну тему' }).click()
  const dark = await background()
  expect(dark).not.toBe(light)
  await page.reload()
  expect(await background()).toBe(dark)
  await page.getByRole('button', { name: 'Відкрити адмінку' }).click()
  await page.getByRole('switch', { name: 'Темна тема' }).click()
  await page.goto('/')
  expect(await background()).toBe(light)
  expect(errors).toEqual([])
})
