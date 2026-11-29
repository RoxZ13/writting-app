import { createServer } from 'node:http'
import { createReadStream, readFileSync, readdirSync, statSync } from 'node:fs'
import { dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = dirname(fileURLToPath(import.meta.url))
const port = 4173
const bundles = join(root, 'bundles')
const revisionPattern = /^[0-9a-f]{40}$/
const types = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.webmanifest': 'application/manifest+json',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
}

function serve(request, response) {
  try {
    if (!['localhost:' + port, '127.0.0.1:' + port, '[::1]:' + port].includes(request.headers.host))
      return response.writeHead(403).end()
    if (request.method !== 'GET' && request.method !== 'HEAD') return response.writeHead(405).end()
    const revision = readFileSync(join(root, 'current.txt'), 'utf8').trim()
    if (!revisionPattern.test(revision)) return response.writeHead(503).end()
    const path = decodeURIComponent(new URL(request.url, 'http://localhost').pathname)
    if (path === '/__manuscript') return response.writeHead(200, { 'Cache-Control': 'no-store', 'Content-Type': 'text/plain' }).end(revision)
    const dir = join(bundles, revision)
    const file = resolve(dir, '.' + (path === '/' ? '/index.html' : path))
    const inner = relative(dir, file)
    if (!inner || inner.startsWith('..' + sep) || inner === '..' || isAbsolute(inner) || !types[extname(file)])
      return response.writeHead(404).end()
    let selected = file
    let info = statSync(selected, { throwIfNoEntry: false })
    // An open window can still request a hashed asset from its previous release.
    if (!info && /^\/assets\/[A-Za-z0-9_.-]+$/.test(path)) {
      for (const old of readdirSync(bundles)) {
        if (old === revision || !revisionPattern.test(old)) continue
        selected = join(bundles, old, inner)
        info = statSync(selected, { throwIfNoEntry: false })
        if (info) break
      }
    }
    if (!info?.isFile()) return response.writeHead(404).end()
    response.writeHead(200, {
      'Content-Type': types[extname(selected)],
      'Content-Length': info.size,
      'Cache-Control': path.startsWith('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache',
    })
    if (request.method === 'HEAD') return response.end()
    createReadStream(selected).on('error', () => response.destroy()).pipe(response)
  } catch {
    if (!response.headersSent) response.writeHead(503)
    response.end()
  }
}

for (const host of ['127.0.0.1', '::1']) {
  const server = createServer(serve)
  server.on('error', (error) => process.stderr.write(error.message + '\n'))
  server.listen(port, host)
}
