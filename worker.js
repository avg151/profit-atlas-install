const scope = self.registration.scope
const shell = 'atlas-installer-v2'
const local = path => new URL(path, scope).href
const app = local('app/')
const pages = ['', 'index.html', 'style.css', 'install.js', 'auth.js', 'atlas.webmanifest', 'icon-192.png', 'icon-512.png']

self.addEventListener('install', event => event.waitUntil((async () => {
  const cache = await caches.open(shell)
  await cache.addAll(pages.map(path => new Request(local(path), { cache: 'reload' })))
  await self.skipWaiting()
})()))
self.addEventListener('activate', event => event.waitUntil(Promise.all([
  caches.delete('atlas-installer-v1'), self.clients.claim()
])))

async function respond(url) {
  if (url.startsWith(app)) {
    const control = await caches.open('atlas-settings')
    const response = await control.match(local('current'))
    if (!response) return Response.redirect(scope)
    const { cache } = await response.json()
    const files = await caches.open(cache)
    return await files.match(url === app ? app + 'index.html' : url) || new Response('Нет файла', { status: 404 })
  }
  return (await caches.open(shell)).match(url)
}

self.addEventListener('fetch', event => {
  const url = new URL(event.request.url)
  if (event.request.method !== 'GET' || !url.href.startsWith(scope)) return
  url.search = ''
  if (url.href.startsWith(app) || pages.some(path => local(path) === url.href)) {
    event.respondWith(respond(url.href))
  }
})
