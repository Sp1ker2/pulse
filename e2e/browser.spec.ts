import { expect, test as base, type Page } from '@playwright/test'

// Every test also checks that nothing fails quietly.
const test = base.extend<{ quiet: void }>({
  quiet: [async ({ context }, use) => {
    const problems: string[] = []
    context.on('weberror', (e) => problems.push(e.error().message))
    context.on('console', (m) => m.type() === 'error' && !/404/.test(m.text()) && problems.push(m.text()))
    // A page that is left stops its downloads: that is not a failure.
    context.on('requestfailed', (r) => r.failure()?.errorText !== 'net::ERR_ABORTED' && problems.push(`failed: ${r.url()}`))
    context.on('request', (r) => !/^(blob|data):|^http:\/\/127\.0\.0\.1/.test(r.url()) && problems.push(`outside: ${r.url()}`))
    await use()
    expect(problems).toEqual([])
  }, { auto: true }],
})

async function openAdmin(page: Page) {
  await page.goto('admin/')
  await page.getByRole('button', { name: 'Увійти без реєстрації' }).click()
  await expect(page.getByRole('row', { name: /Оплата/ })).toContainText('Працює')
}

test('a visitor breaks a service, Pulse notices it and recovers', async ({ page }) => {
  await page.goto('')
  await expect(page.getByText('Працює у вашому браузері, без сервера')).toBeVisible()
  await page.getByRole('button', { name: 'Зображення' }).click()
  await expect(page.getByTestId('readout')).toContainText('мс')
  await page.getByRole('button', { name: 'Покласти' }).click()
  const steps = page.getByTestId('steps')
  await expect(steps).toContainText('Збій знайдено', { timeout: 20_000 })
  await expect(page.getByRole('status')).toContainText('Зображення не відповідає')
  await expect(steps).toContainText('Інцидент закрито', { timeout: 60_000 })
})

test('two tabs show the same incident, also after the first one is closed', async ({ page, context }) => {
  await page.goto('')
  await expect(page.getByTestId('readout')).toContainText('мс')
  const admin = await context.newPage()
  await openAdmin(admin)
  await expect(admin.getByText('Живі дані')).toBeVisible()
  await page.getByRole('button', { name: 'Покласти' }).click()
  await expect(admin.getByRole('row', { name: /Оплата/ })).toContainText('Недоступний', { timeout: 20_000 })
  await page.close() // it was running the core
  await admin.getByRole('link', { name: /^Інциденти/ }).click()
  await expect(admin.getByRole('row', { name: /Оплата/ }).first()).toContainText(/Закрито/, { timeout: 70_000 })
})

test('monitors, webhooks and users of the visitor survive a reload', async ({ page }) => {
  await openAdmin(page)
  await page.getByRole('button', { name: 'Додати монітор' }).click()
  await page.getByLabel('Назва').fill('Домашній сервер')
  await page.getByLabel('Адреса', { exact: true }).fill('http://192.168.0.1/')
  await page.getByLabel('Інтервал, с').fill('3')
  await page.getByRole('button', { name: 'Зберегти' }).click()
  const row = page.getByRole('row', { name: /Домашній сервер/ })
  await expect(row).toContainText('Внутрішні адреси заборонені')
  await page.reload()
  await expect(row).toBeVisible()
  await row.getByRole('button', { name: 'Змінити' }).click()
  await page.getByRole('button', { name: 'Видалити' }).click()
  await page.getByRole('button', { name: 'Точно видалити?' }).click()
  await expect(row).toHaveCount(0)

  await page.getByRole('link', { name: 'Вебхуки' }).click()
  await page.getByLabel('Адреса').fill('https://example.com/503')
  await page.getByRole('button', { name: 'Додати' }).click()
  await expect(page.locator('code')).toHaveText(/^whsec_/)
  const hook = page.getByRole('region', { name: 'https://example.com/503' })
  await hook.getByRole('button', { name: 'Перевірити' }).click()
  await expect(hook).toContainText(/Код відповіді 503, повторимо о/)

  await page.getByRole('link', { name: 'Користувачі' }).click()
  await page.getByLabel('Пошта').fill('eva@example.com')
  await page.getByLabel(/^Пароль/).fill('long password')
  await page.getByRole('button', { name: 'Створити' }).click()
  await expect(page.getByRole('row', { name: /eva@example.com/ })).toBeVisible()
  await page.getByRole('link', { name: 'Журнал' }).click()
  await expect(page.getByText('Створено користувача').first()).toBeVisible()
  await page.getByRole('button', { name: 'Вийти' }).click()
  await page.getByLabel('Пошта').fill('eva@example.com')
  await page.getByLabel('Пароль').fill('long password')
  await page.getByRole('button', { name: 'Увійти з паролем' }).click()
  await expect(page.getByRole('row', { name: /Оплата/ })).toContainText('Лише перегляд')
})

test('the steps of docs/guide.json work', async ({ page }) => {
  await page.goto('')
  await page.getByRole('button', { name: 'Покласти' }).click()
  await expect(page.getByTestId('steps')).toContainText('Збій знайдено', { timeout: 20_000 })
  await page.getByRole('link', { name: 'Статус' }).click()
  await expect(page.getByRole('heading', { name: 'Є проблеми: Оплата' })).toBeVisible()
  await page.getByRole('button', { name: 'Відкрити адмінку' }).click()
  await page.getByRole('button', { name: 'Додати монітор' }).click()
  await page.getByLabel('Назва').fill('Мій сайт')
  await page.getByLabel('Адреса', { exact: true }).fill('https://example.com/503')
  await page.getByLabel('Інтервал, с').fill('3')
  await page.getByRole('button', { name: 'Зберегти' }).click()
  await expect(page.getByRole('row', { name: /Мій сайт/ })).toBeVisible()
  await expect(page.getByRole('row', { name: /Мій сайт/ })).toContainText('Недоступний', { timeout: 15_000 })
  await page.getByRole('link', { name: /^Інциденти/ }).click()
  const incident = page.getByRole('row', { name: /Мій сайт/ })
  await incident.getByRole('button', { name: 'Взяти в роботу' }).click()
  await incident.getByRole('button', { name: 'Історія' }).click()
  await expect(page.getByRole('listitem').filter({ hasText: 'В роботі' })).toContainText('demo@pulse.local')
  await page.getByRole('link', { name: 'Вебхуки' }).click()
  await page.getByRole('button', { name: 'Перевірити' }).click()
  await expect(page.getByRole('row', { name: /Перевірка/ })).toContainText('Доставлено (показ)')
  await page.getByRole('link', { name: 'Монітори' }).click()
  await page.getByRole('link', { name: 'Оплата' }).click()
  await expect(page.getByText('бюджет помилок')).toBeVisible()
  await expect(page.getByRole('img', { name: /прогноз/ })).toBeVisible()
})

test('deep links work after a reload and inside a frame', async ({ page }) => {
  await page.goto('')
  await page.getByRole('link', { name: 'Пошук' }).click()
  await expect(page.getByText('Швидкість відповіді')).toBeVisible()
  await page.reload()
  await expect(page.getByRole('heading', { name: 'Пошук' })).toBeVisible()
  await page.goto('admin/webhooks')
  await expect(page).toHaveURL(/\/pulse\/admin\/login$/)
  await openAdmin(page)
  await page.goto('admin/webhooks')
  await expect(page.getByRole('heading', { name: 'Вебхуки' })).toBeVisible()
  await expect(page).toHaveURL(/\/pulse\/admin\/webhooks$/)
  await page.getByRole('link', { name: 'Pulse', exact: true }).click()
  await expect(page).toHaveURL(/\/pulse\/$/)

  await page.goto('/frame')
  const frame = page.frameLocator('iframe')
  await expect(frame.getByTestId('readout')).toContainText('мс')
  await expect(frame.getByRole('link', { name: 'Усі проєкти' })).toHaveAttribute('target', '_top')
  await frame.getByRole('button', { name: 'Відкрити адмінку' }).click()
  await expect(frame.getByRole('row', { name: /Оплата/ })).toBeVisible()
})

for (const colorScheme of ['light', 'dark'] as const) {
  test(`every screen fits, ${colorScheme}`, async ({ page }) => {
    await page.emulateMedia({ colorScheme })
    await openAdmin(page)
    const shot = (name: string) => process.env.SHOTS && page.screenshot({ path: `${process.env.SHOTS}/${name}-${colorScheme}.png`, fullPage: name.startsWith('admin') })
    for (const [width, height] of [[320, 640], [390, 844], [1280, 800]] as const) {
      await page.setViewportSize({ width, height })
      for (const path of ['', 'status', 'admin/login', 'admin/monitors', 'admin/incidents', 'admin/webhooks', 'admin/users', 'admin/audit']) {
        await page.goto(path)
        await expect(page.getByRole('heading').first()).toBeVisible()
        await expect(page.getByText('Завантажуємо…')).toHaveCount(0)
        await expect(page.getByRole('link', { name: 'Усі проєкти' })).toBeInViewport({ ratio: 1 })
        expect(await page.evaluate(() => document.documentElement.scrollWidth), `${path} ${width}`).toBeLessThanOrEqual(width)
        if (process.env.SHOTS) await page.waitForTimeout(900)
        if (!path) await expect(page.getByRole('button', { name: 'Покласти' })).toBeInViewport({ ratio: 1 })
        await shot(`${path.replace('/', '-') || 'home'}-${width}`)
      }
    }
  })
}

test('the line above the page does not repaint the site', async ({ page }) => {
  await page.goto('')
  await expect(page.getByText('Працює у вашому браузері, без сервера')).toBeVisible()
  // On the black part of the page, so nothing of its own behind the text.
  await expect(page.locator('.note').last()).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
})

test('the description of the API is published too, and says that there is no server here', async ({ page }) => {
  await page.goto('')
  await page.getByRole('link', { name: 'API', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'API Pulse' })).toBeVisible()
  await expect(page.locator('article')).not.toHaveCount(0)
  await expect(page.getByText('Адреса: http://localhost:8090')).toBeVisible()
})
