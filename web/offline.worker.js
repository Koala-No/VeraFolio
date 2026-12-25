const base = new URL(self.registration.scope).pathname
const prefix = base === '/' ? 'verafolio-static-' : 'verafolio-scope-' + encodeURIComponent(base) + '-'
const cacheName = prefix + version

function asset(path) {
  return new Request(base + path.slice(1), {
    integrity: files[path], cache: 'no-cache', credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer',
  })
}

self.addEventListener('install', event => {
  // The whole release must pass integrity checks before it can replace a working one.
  event.waitUntil(caches.open(cacheName).then(cache => cache.addAll(Object.keys(files).map(asset))))
})

self.addEventListener('message', event => {
  if (event.data?.activateVersion === appVersion) event.waitUntil(self.skipWaiting())
})

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    for (const name of await caches.keys()) {
      if (name.startsWith(prefix) && name !== cacheName) await caches.delete(name)
    }
    await self.clients.claim()
  })())
})

self.addEventListener('fetch', event => {
  const { request } = event
  const url = new URL(request.url)
  if (url.origin !== self.location.origin || request.method !== 'GET' || request.cache === 'no-store'
    || request.headers.has('Authorization') || request.headers.has('Range')) return
  if (!url.pathname.startsWith(base)) return
  const pathname = url.pathname.slice(base.length - 1)
  const navigation = request.mode === 'navigate' && request.destination === 'document'
  if (navigation) {
    if (!/^\/(?:index\.html|spaces|sources|chat\/[^/]+|space\/[^/]+(?:\/(?:doc\/[^/]+|tools(?:\/[^/]+)?))?)?$/.test(pathname)) return
    for (const key of url.searchParams.keys()) if (!['settings', 'importSources', 'page', 'view'].includes(key)) return
  } else {
    if (url.search || pathname === '/index.html' || !Object.hasOwn(files, pathname)) return
    // Only the SQLite, OCR and PDF runtimes fetch static data programmatically.
    if (!request.destination && !pathname.startsWith('/pdfjs/') && !/\.(?:wasm|gz)$/.test(pathname)) return
  }
  const path = navigation ? '/index.html' : pathname
  event.respondWith((async () => {
    const cache = await caches.open(cacheName)
    const hit = await cache.match(base + path.slice(1))
    if (hit) return hit
    const source = asset(path)
    const response = await fetch(source)
    if (response.ok) event.waitUntil(cache.put(source, response.clone()))
    return response
  })())
})
