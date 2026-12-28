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
  await page.getByRole('button', { name: 'Картинки' }).click()
  await expect(page.getByTestId('readout')).toContainText('мс')
  await page.getByRole('button', { name: 'Уронить' }).click()

  const steps = page.getByTestId('steps')
  await expect(steps).toContainText('Сбой найден', { timeout: 25_000 })
  await expect(page.getByTestId('readout')).toHaveText('сбой')
  await expect(page.getByRole('status')).toContainText('Картинки не отвечает')
  await expect(steps).toContainText('Инцидент закрыт', { timeout: 60_000 })
  expect(errors).toEqual([])
})

test('demo editor manages own monitors but not public ones', async ({ page }) => {
  const errors = failOnConsoleErrors(page)
  await page.goto('/')
  await page.getByRole('button', { name: 'Открыть админку' }).click()
  await expect(page.getByRole('heading', { name: 'Мониторы' })).toBeVisible()
  await expect(page.getByRole('row', { name: /Оплата/ })).toContainText('Только чтение')
  await expect(page.getByRole('link', { name: 'Журнал' })).toHaveCount(0)

  // An address inside the private network must be refused by the SSRF guard.
  const name = `SSRF ${Date.now()}`
  await page.getByRole('button', { name: 'Добавить монитор' }).click()
  await page.getByLabel('Название').fill(name)
  await page.getByLabel('Адрес', { exact: true }).fill('http://postgres:5432/')
  await page.getByLabel('Интервал, с').fill('3')
  await page.getByRole('button', { name: 'Сохранить' }).click()
  const row = page.getByRole('row', { name: new RegExp(name) })
  await expect(row).toContainText('Внутренние адреса запрещены', { timeout: 15_000 })

  await row.getByRole('button', { name: 'Изменить' }).click()
  await page.getByRole('button', { name: 'Удалить' }).click()
  await page.getByRole('button', { name: 'Точно удалить?' }).click()
  await expect(row).toHaveCount(0)

  await page.getByRole('link', { name: 'Оплата' }).click()
  await expect(page.getByText('бюджет ошибок')).toBeVisible()
  await expect(page.getByRole('img', { name: /прогноз/ })).toBeVisible()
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
      if (path.startsWith('/admin')) await expect(page.getByText('Загружаем…')).toHaveCount(0)
      const { extra, hidden } = await page.evaluate(() => ({
        extra: document.documentElement.scrollWidth - innerWidth,
        hidden: [...document.querySelectorAll('.scroll')].filter((s) => s.scrollWidth > s.clientWidth + 1).length,
      }))
      expect(extra, `${path} is wider than the screen`).toBeLessThanOrEqual(0)
      expect(hidden, `${path} hides a part of a table`).toBe(0)
    }
    await page.goto('/')
    await expect(page.getByRole('button', { name: 'Уронить' })).toBeEnabled()
    await expect(page.getByRole('link', { name: 'Статус' })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Уронить' })).toBeInViewport()
  })
}

test('theme choice is kept and shared with the admin', async ({ page }) => {
  const errors = failOnConsoleErrors(page)
  const background = () => page.evaluate(() => getComputedStyle(document.body).backgroundColor)
  await page.emulateMedia({ colorScheme: 'light' })
  await page.goto('/')
  const light = await background()
  await page.getByRole('button', { name: 'Включить тёмную тему' }).click()
  const dark = await background()
  expect(dark).not.toBe(light)
  await page.reload()
  expect(await background()).toBe(dark)
  await page.getByRole('button', { name: 'Открыть админку' }).click()
  await page.getByRole('switch', { name: 'Тёмная тема' }).click()
  await page.goto('/')
  expect(await background()).toBe(light)
  expect(errors).toEqual([])
})
