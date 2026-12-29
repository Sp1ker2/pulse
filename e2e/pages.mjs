// Serves ../pages as GitHub Pages does: under /pulse/, with 404.html for unknown paths.
import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import { extname, join, normalize } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../pages', import.meta.url))
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.woff2': 'font/woff2' }

createServer(async (request, response) => {
  const path = normalize(new URL(request.url, 'http://x').pathname)
  if (path === '/frame') return response.end('<!doctype html><title>frame</title><style>body{margin:0}iframe{border:0;width:100vw;height:100vh;display:block}</style><iframe src="/pulse/"></iframe>')
  const file = path.startsWith('/pulse/') ? path.slice(7) + (path.endsWith('/') ? 'index.html' : '') : null
  let [status, name, body] = [200, file, null]
  try {
    body = await readFile(join(root, file ?? ''))
  } catch {
    ;[status, name] = [404, '404.html']
    body = file === null ? 'nothing here' : await readFile(join(root, name))
  }
  response.writeHead(status, { 'Content-Type': `${types[extname(name ?? '')] ?? 'text/plain'}; charset=utf-8` }).end(body)
}).listen(Number(process.env.PORT ?? 8223), '127.0.0.1')
