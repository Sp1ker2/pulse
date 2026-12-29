// Builds the browser version into pages/: the site at /pulse/, the admin at /pulse/admin/.
import { execFileSync } from 'node:child_process'
import { copyFileSync, cpSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const at = (path) => fileURLToPath(new URL(`../${path}`, import.meta.url))
const run = (cwd, script, ...args) => execFileSync(process.execPath, [script, ...args], { cwd: at(cwd), stdio: 'inherit', env: { ...process.env, BROWSER_BUILD: '1' } })

rmSync(at('pages'), { recursive: true, force: true })
run('web', 'node_modules/vite/bin/vite.js', 'build', '--base', '/pulse/', '--outDir', '../pages', '--emptyOutDir')
run('admin', 'node_modules/@angular/cli/bin/ng.js', 'build', '--configuration', 'production,browser')
cpSync(at('admin/dist/admin/browser'), at('pages/admin'), { recursive: true })

// GitHub Pages has one 404.html for the whole site. For an address inside the
// admin it goes to the admin, which then restores the address.
writeFileSync(at('pages/route.js'), readFileSync(at('sim/route.js')))

// There is nothing to connect to: the page may not send anything anywhere.
const csp = "default-src 'self'; connect-src 'none'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self' data:; object-src 'none'; base-uri 'self'; form-action 'none'"
for (const page of ['pages/index.html', 'pages/admin/index.html']) {
  const html = readFileSync(at(page), 'utf8')
  const next = html.replace(/<meta charset="utf-8"\s*\/?>/i, (m) => `${m}<meta http-equiv="Content-Security-Policy" content="${csp}"><script src="/pulse/route.js"></script>`)
  if (next === html) throw new Error(`${page}: no place for the CSP`)
  writeFileSync(at(page), next)
}
copyFileSync(at('pages/index.html'), at('pages/404.html'))
