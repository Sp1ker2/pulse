import { expect, test as base, type Page } from '@playwright/test'

// Every test also checks that nothing fails quietly.
const test = base.extend<{ quiet: void }>({
  quiet: [async ({ context }, use) => {
    const problems: string[] = []
    context.on('weberror', (e) => problems.push(e.error().message))
    context.on('console', (m) => m.type() === 'error' && !/404/.test(m.text()) && problems.push(m.text()))
    context.on('requestfailed', (r) => problems.push(`failed: ${r.url()}`))
    context.on('request', (r) => !/^(blob|data):|^http:\/\/127\.0\.0\.1/.test(r.url()) && problems.push(`outside: ${r.url()}`))
    await use()
    expect(problems).toEqual([])
  }, { auto: true }],
})

async function openAdmin(page: Page) {
  await page.goto('admin/')
  await page.getByRole('button', { name: 'Войти без регистрации' }).click()
  await expect(page.getByRole('row', { name: /Оплата/ })).toContainText('Работает')
}

test('a visitor breaks a service, Pulse notices it and recovers', async ({ page }) => {
  await page.goto('')
  await expect(page.getByText('Работает в вашем браузере, без сервера')).toBeVisible()
  await page.getByRole('button', { name: 'Картинки' }).click()
  await expect(page.getByTestId('readout')).toContainText('мс')
  await page.getByRole('button', { name: 'Уронить' }).click()
  const steps = page.getByTestId('steps')
  await expect(steps).toContainText('Сбой найден', { timeout: 20_000 })
  await expect(page.getByRole('status')).toContainText('Картинки не отвечает')
  await expect(steps).toContainText('Инцидент закрыт', { timeout: 60_000 })
})

test('two tabs show the same incident, also after the first one is closed', async ({ page, context }) => {
  await page.goto('')
  await expect(page.getByTestId('readout')).toContainText('мс')
  const admin = await context.newPage()
  await openAdmin(admin)
  await expect(admin.getByText('Живые данные')).toBeVisible()
  await page.getByRole('button', { name: 'Уронить' }).click()
  await expect(admin.getByRole('row', { name: /Оплата/ })).toContainText('Недоступен', { timeout: 20_000 })
  await page.close() // it was running the core
  await admin.getByRole('link', { name: /^Инциденты/ }).click()
  await expect(admin.getByRole('row', { name: /Оплата/ }).first()).toContainText(/Закрыт(?!ь)/, { timeout: 70_000 })
})

test('monitors, webhooks and users of the visitor survive a reload', async ({ page }) => {
  await openAdmin(page)
  await page.getByRole('button', { name: 'Добавить монитор' }).click()
  await page.getByLabel('Название').fill('Домашний сервер')
  await page.getByLabel('Адрес', { exact: true }).fill('http://192.168.0.1/')
  await page.getByLabel('Интервал, с').fill('3')
  await page.getByRole('button', { name: 'Сохранить' }).click()
  const row = page.getByRole('row', { name: /Домашний сервер/ })
  await expect(row).toContainText('Внутренние адреса запрещены')
  await page.reload()
  await expect(row).toBeVisible()
  await row.getByRole('button', { name: 'Изменить' }).click()
  await page.getByRole('button', { name: 'Удалить' }).click()
  await page.getByRole('button', { name: 'Точно удалить?' }).click()
  await expect(row).toHaveCount(0)

  await page.getByRole('link', { name: 'Вебхуки' }).click()
  await page.getByLabel('Адрес').fill('https://example.com/503')
  await page.getByRole('button', { name: 'Добавить' }).click()
  await expect(page.locator('code')).toHaveText(/^whsec_/)
  const hook = page.getByRole('region', { name: 'https://example.com/503' })
  await hook.getByRole('button', { name: 'Проверить' }).click()
  await expect(hook).toContainText(/Код ответа 503, повторим в/)

  await page.getByRole('link', { name: 'Пользователи' }).click()
  await page.getByLabel('Почта').fill('eva@example.com')
  await page.getByLabel(/^Пароль/).fill('long password')
  await page.getByRole('button', { name: 'Создать' }).click()
  await expect(page.getByRole('row', { name: /eva@example.com/ })).toBeVisible()
  await page.getByRole('link', { name: 'Журнал' }).click()
  await expect(page.getByText('Создал пользователя').first()).toBeVisible()
  await page.getByRole('button', { name: 'Выйти' }).click()
  await page.getByLabel('Почта').fill('eva@example.com')
  await page.getByLabel('Пароль').fill('long password')
  await page.getByRole('button', { name: 'Войти с паролем' }).click()
  await expect(page.getByRole('row', { name: /Оплата/ })).toContainText('Только чтение')
})

test('the steps of docs/guide.json work', async ({ page }) => {
  await page.goto('')
  await page.getByRole('button', { name: 'Уронить' }).click()
  await expect(page.getByTestId('steps')).toContainText('Сбой найден', { timeout: 20_000 })
  await page.getByRole('link', { name: 'Статус' }).click()
  await expect(page.getByRole('heading', { name: 'Есть проблемы: Оплата' })).toBeVisible()
  await page.getByRole('button', { name: 'Открыть админку' }).click()
  await page.getByRole('button', { name: 'Добавить монитор' }).click()
  await page.getByLabel('Название').fill('Мой сайт')
  await page.getByLabel('Адрес', { exact: true }).fill('https://example.com/503')
  await page.getByLabel('Интервал, с').fill('3')
  await page.getByRole('button', { name: 'Сохранить' }).click()
  await expect(page.getByRole('row', { name: /Мой сайт/ })).toBeVisible()
  await expect(page.getByRole('row', { name: /Мой сайт/ })).toContainText('Недоступен', { timeout: 15_000 })
  await page.getByRole('link', { name: /^Инциденты/ }).click()
  const incident = page.getByRole('row', { name: /Мой сайт/ })
  await incident.getByRole('button', { name: 'Взять в работу' }).click()
  await incident.getByRole('button', { name: 'История' }).click()
  await expect(page.getByRole('listitem').filter({ hasText: 'В работе' })).toContainText('demo@pulse.local')
  await page.getByRole('link', { name: 'Вебхуки' }).click()
  await page.getByRole('button', { name: 'Проверить' }).click()
  await expect(page.getByRole('row', { name: /Проверка/ })).toContainText('Доставлено (показ)')
  await page.getByRole('link', { name: 'Мониторы' }).click()
  await page.getByRole('link', { name: 'Оплата' }).click()
  await expect(page.getByText('бюджет ошибок')).toBeVisible()
  await expect(page.getByRole('img', { name: /прогноз/ })).toBeVisible()
})

test('deep links work after a reload and inside a frame', async ({ page }) => {
  await page.goto('')
  await page.getByRole('link', { name: 'Поиск' }).click()
  await expect(page.getByText('Скорость ответа')).toBeVisible()
  await page.reload()
  await expect(page.getByRole('heading', { name: 'Поиск' })).toBeVisible()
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
  await expect(frame.getByRole('link', { name: 'Все проекты' })).toHaveAttribute('target', '_top')
  await frame.getByRole('button', { name: 'Открыть админку' }).click()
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
        await expect(page.getByText('Загружаем…')).toHaveCount(0)
        await expect(page.getByRole('link', { name: 'Все проекты' })).toBeInViewport({ ratio: 1 })
        expect(await page.evaluate(() => document.documentElement.scrollWidth), `${path} ${width}`).toBeLessThanOrEqual(width)
        if (process.env.SHOTS) await page.waitForTimeout(900)
        if (!path) await expect(page.getByRole('button', { name: 'Уронить' })).toBeInViewport({ ratio: 1 })
        await shot(`${path.replace('/', '-') || 'home'}-${width}`)
      }
    }
  })
}
