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

test('guest is sent to login, foreign origin is rejected', async ({ page, request }) => {
  await page.goto('/admin/users')
  await expect(page).toHaveURL(/\/admin\/login$/)
  const res = await request.post('/api/auth/demo', { headers: { Origin: 'https://evil.example', 'Sec-Fetch-Site': 'cross-site' }, data: {} })
  expect(res.status()).toBe(403)
})

test('pages fit a phone', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 800 })
  for (const path of ['/', '/status', '/services/1', '/admin/login']) {
    await page.goto(path)
    await page.waitForLoadState('load')
    const extra = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)
    expect(extra, path).toBeLessThanOrEqual(0)
  }
})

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
  await page.getByRole('button', { name: 'Светлая тема' }).click()
  await page.goto('/')
  expect(await background()).toBe(light)
  expect(errors).toEqual([])
})
