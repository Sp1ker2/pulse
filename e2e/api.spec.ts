import { readFileSync } from 'node:fs'
import { expect, test } from '@playwright/test'
import Ajv2020 from 'ajv/dist/2020.js'
import addFormats from 'ajv-formats'

// The running server is asked everything that can be asked without harm,
// and every answer must be exactly what the documentation promises.
const doc = JSON.parse(readFileSync('../web/public/docs/openapi.json', 'utf8'))
const ajv = new Ajv2020({ strict: false, allErrors: true })
addFormats.default(ajv)
ajv.addSchema({ $id: 'doc', components: doc.components })
const absolute = (x: unknown): unknown => JSON.parse(JSON.stringify(x).replaceAll('"#/components', '"doc#/components'))
function fits(schema: unknown, answer: unknown, what: string) {
  const check = ajv.compile(absolute(schema) as object)
  expect(check(answer), `${what}: ${ajv.errorsText(check.errors)}`).toBe(true)
}
const schemaOf = (path: string, verb: string, code: number) => {
  const r = doc.paths[path][verb].responses[code]
  expect(r, `${verb} ${path} may answer ${code}`).toBeTruthy()
  return (r.$ref ? doc.components.responses[r.$ref.split('/').pop()] : r).content?.['application/json'].schema
}

test('the answers are what the documentation promises', async ({ playwright, baseURL }) => {
  const env = Object.fromEntries(readFileSync('../.env', 'utf8').split('\n').map((l) => l.split(/=(.*)/s).slice(0, 2)))
  const admin = await playwright.request.newContext({ baseURL })
  expect((await admin.post('/api/auth/login', { data: { email: env.ADMIN_EMAIL, password: env.ADMIN_PASSWORD } })).status()).toBe(200)
  const made = await admin.post('/api/keys', { data: { name: 'Тест', days: 1, readOnly: false } })
  expect(made.status()).toBe(201)
  const { id, key } = await made.json()
  fits(schemaOf('/api/keys', 'post', 201), await made.json(), 'POST /api/keys')
  const program = await playwright.request.newContext({ baseURL, extraHTTPHeaders: { Authorization: `Bearer ${key}` } })

  const ids: Record<string, number> = {}
  for (const [what, list] of [['monitors', '/api/monitors'], ['incidents', '/api/incidents'], ['webhooks', '/api/webhooks']] as const) ids[what] = (await (await admin.get(list)).json())[0]?.id
  let asked = 0
  for (const [path, verbs] of Object.entries(doc.paths) as [string, Record<string, { security: Record<string, string[]>[]; parameters?: { name: string; in: string; example?: unknown }[] }>][]) {
    const op = verbs.get
    if (!op || path === '/api/ws') continue
    const of = ids[path.split('/').find((p) => p in ids) ?? '']
    if (path.includes('{id}') && !of) continue // nothing of the kind has happened yet
    const query = (op.parameters ?? []).filter((p) => p.in === 'query' && p.example !== undefined).map((p) => `${p.name}=${p.example}`).join('&')
    const url = `${path.replace('{id}', String(of))}?${query}`
    const answer = await (op.security.some((s) => 'key' in s) ? program : admin).get(url)
    const schema = schemaOf(path, 'get', answer.status())
    expect(answer.status() < 300 || answer.status() === 404, `${url}: ${answer.status()}`).toBe(true)
    fits(schema, await answer.json(), url)
    asked++
  }
  expect(asked).toBeGreaterThan(12)

  // The example of the documentation works as it is.
  const example = Object.fromEntries(Object.entries(doc.components.schemas.MonitorInput.properties as Record<string, { example?: unknown; items?: { example: unknown } }>).map(([k, v]) => [k, v.items ? [v.items.example] : v.example]))
  const monitor = await program.post('/api/monitors', { data: { ...example, enabled: false } })
  expect(monitor.status(), await monitor.text()).toBe(201)
  fits(schemaOf('/api/monitors', 'post', 201), await monitor.json(), 'POST /api/monitors')
  expect((await program.delete(`/api/monitors/${(await monitor.json()).id}`)).status()).toBe(204)

  // A key is never an administrator, cannot make keys, and dies at once.
  for (const path of ['/api/users', '/api/webhooks', '/api/audit', '/api/keys']) {
    const no = await program.get(path)
    expect(no.status(), path).toBe(403)
    fits(schemaOf(path, 'get', 403), await no.json(), path)
  }
  expect((await admin.delete(`/api/keys/${id}`)).status()).toBe(204)
  const dead = await program.get('/api/monitors')
  expect(dead.status()).toBe(401)
  fits(schemaOf('/api/monitors', 'get', 401), await dead.json(), 'a dead key')
})

test('the page of the documentation gets a key and tries a request', async ({ page }) => {
  await page.goto('/docs/')
  await expect(page.getByRole('heading', { name: 'API Pulse' })).toBeVisible()
  await page.getByRole('button', { name: 'Отримати ключ для спроб' }).click()
  await expect(page.getByText('Ключ готовий')).toBeVisible()
  const list = page.locator('#listMonitors')
  await list.getByText('Спробувати').click()
  await list.getByRole('button', { name: 'Надіслати' }).click()
  await expect(list.locator('.answer .ok')).toHaveText(/^200 /)
  await list.getByRole('tab', { name: 'Python' }).click()
  await expect(list.getByRole('tabpanel').or(list.locator('pre')).first()).toContainText("headers={'Authorization': f'Bearer {KEY}'}")
})
