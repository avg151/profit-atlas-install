const scope = self.registration.scope
const shell = 'atlas-installer-v4'
const local = path => new URL(path, scope).href
const app = local('app/')
const pages = ['', 'index.html', 'style.css', 'install.js', 'auth.js', 'notice.js', 'storage.js', 'atlas.webmanifest', 'icon-192.png', 'icon-512.png']

self.addEventListener('install', event => event.waitUntil((async () => {
  const cache = await caches.open(shell)
  await cache.addAll(pages.map(path => new Request(local(path), { cache: 'reload' })))
  await self.skipWaiting()
})()))
self.addEventListener('activate', event => event.waitUntil(Promise.all([
  caches.delete('atlas-installer-v1'), caches.delete('atlas-installer-v2'), caches.delete('atlas-installer-v3'), self.clients.claim()
])))

async function respond(url) {
  if (url.startsWith(app)) {
    const control = await caches.open('atlas-settings')
    const response = await control.match(local('current'))
    if (!response) return Response.redirect(scope)
    const { cache, files: entries } = await response.json()
    const files = await caches.open(cache)
    const key = url === app ? app + 'index.html' : url
    const entry = entries.find(item => item.path === key.slice(app.length))
    const file = entry && await files.match(entry.key || key)
    if (!file) return new Response('Нет файла', { status: 404 })
    // Also notify older snapshots that predate the installer banner.
    if (key !== app + 'index.html') return file
    const html = (await file.text()).replace('</body>', '<script type="module" src="../notice.js"></script></body>')
    return new Response(html, { headers: { 'Content-Type':'text/html; charset=utf-8' } })
  }
  return (await caches.open(shell)).match(url)
}

self.addEventListener('fetch', event => {
  const url = new URL(event.request.url)
  if (event.request.method !== 'GET' || !url.href.startsWith(scope)) return
  url.search = ''
  url.hash = ''
  if (url.href.startsWith(app) || pages.some(path => local(path) === url.href)) {
    event.respondWith(respond(url.href))
  }
})
