const $ = selector => document.querySelector(selector)
const form = $('form')
const message = text => $('#state').textContent = text
const base = new URL('./', location.href)
const pointer = new URL('current', base)
const launch = $('#launch')
const progress = $('progress')
const settings = new URL(location.href).searchParams.has('settings')
const types = { js:'text/javascript', css:'text/css', html:'text/html', png:'image/png', md:'text/plain; charset=utf-8' }
let control, current, db, prompt, running = false

window.addEventListener('beforeinstallprompt', e => {
  e.preventDefault()
  prompt = e
  $('#install').hidden = false
})
$('#install').onclick = async () => {
  await prompt.prompt()
  $('#install').hidden = true
}

function database() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open('atlas-credentials', 1)
    req.onupgradeneeded = () => req.result.createObjectStore('device')
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })
}

function vault(operation, value) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction('device', operation === 'get' ? 'readonly' : 'readwrite')
    const store = tx.objectStore('device')
    const request = operation === 'put' ? store.put(value, 'github') : store[operation]('github')
    tx.oncomplete = () => resolve(request.result)
    tx.onabort = () => reject(tx.error)
  })
}

// This protects against copying the stored token alone. Scripts on this origin are trusted.
async function remember(token) {
  const key = await crypto.subtle.generateKey({name:'AES-GCM', length:256}, false, ['encrypt','decrypt'])
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const data = await crypto.subtle.encrypt({name:'AES-GCM', iv}, key, new TextEncoder().encode(token))
  await vault('put', {key, iv, data})
}

async function credential() {
  const saved = await vault('get')
  if (!saved) return
  const {key, iv, data} = saved
  return new TextDecoder().decode(await crypto.subtle.decrypt({name:'AES-GCM', iv}, key, data))
}

async function github(repo, token, path, raw = false) {
  const res = await fetch('https://api.github.com/repos/' + repo + '/' + path, {
    headers: { Authorization:'Bearer ' + token, Accept:raw ? 'application/vnd.github.raw+json' : 'application/vnd.github+json' },
    redirect:'error', cache:'no-store', credentials:'omit', signal:AbortSignal.timeout(45000)
  })
  if (!res.ok) {
    if ([401,403,404].includes(res.status)) throw Error('Проверьте имя репозитория, срок токена и право Contents: Read-only. GitHub ' + res.status)
    throw Error('GitHub ' + res.status + '. Повторите позже.')
  }
  return res
}

function display() {
  launch.hidden = $('#actions').hidden = !current
  if (!current) return
  const list = $('ul')
  list.replaceChildren()
  for (const text of current.history) {
    const line = document.createElement('li')
    line.textContent = text
    list.append(line)
  }
  message('Atlas ' + current.version + ' · ' + current.revision.slice(0,7) + ' · доступен офлайн')
  launch.href = new URL('app/' + location.hash, base)
}

async function download(repo, token) {
  const { sha } = await (await github(repo, token, 'commits/atlas-dist')).json()
  if (!/^[a-f0-9]{40}$/.test(sha)) throw Error('Нет версии для установки.')
  if (current?.sha === sha) return 0
  const file = path => github(repo, token, 'contents/' + path + '?ref=' + sha, true)
  const manifest = await (await file('manifest.json')).json()
  if (manifest.schema !== 1 || !Array.isArray(manifest.files) || !Array.isArray(manifest.history) ||
      !/^[a-f0-9]{40}$/.test(manifest.revision) || !['index.html','ScreenMap.html','Roadmap.md','Architecture.md']
        .every(name => manifest.files.some(f => f.path === name))) throw Error('Неполная публикация Atlas.')
  const cache = 'atlas-files-' + crypto.randomUUID()
  const stage = await caches.open(cache)
  const oldCache = current?.cache
  const prior = current && await caches.open(current.cache)
  const hashes = new Map(current?.files.map(f => [f.path, f.sha256]))
  let count = 0
  progress.max = manifest.files.length
  progress.value = 0
  progress.hidden = false
  try {
    for (const {path, size, sha256} of manifest.files) {
      if (!/^[a-zA-Z0-9_-]+(?:\/[a-zA-Z0-9_-]+)*\.(js|css|html|png|md)$/.test(path)) throw Error('Недопустимый путь.')
      const url = new URL('app/' + path, base)
      let response = hashes.get(path) === sha256 && await prior?.match(url)
      if (!response) {
        message('Загружаю файлы · ' + (progress.value + 1) + ' из ' + progress.max)
        const bytes = await (await file(path)).arrayBuffer()
        const digest = await crypto.subtle.digest('SHA-256', bytes)
        const hash = Array.from(new Uint8Array(digest), n => n.toString(16).padStart(2,'0')).join('')
        if (bytes.byteLength !== size || hash !== sha256) throw Error('Файл не прошёл проверку. Повторите загрузку.')
        response = new Response(bytes, { headers:{ 'Content-Type':types[path.split('.').pop()], 'Cache-Control':'no-store' } })
        count++
      }
      await stage.put(url, response)
      progress.value++
    }
    const next = { ...manifest, cache, sha, repo }
    await control.put(pointer, Response.json(next))
    current = next
  } catch (error) {
    await caches.delete(cache)
    throw error
  }
  if (prior) await caches.delete(oldCache).catch(() => {})
  return count
}

async function sync(token, automatic = false) {
  if (running) return
  running = true
  const repo = form.elements.repo.value.trim()
  form.hidden = true
  $('#actions').hidden = true
  message('Проверяю версию на GitHub…')
  try {
    if (!/^[a-zA-Z0-9-]+\/[a-zA-Z0-9._-]+$/.test(repo) || !token) throw Error('Укажите репозиторий и токен.')
    const count = await download(repo, token)
    if (!automatic) {
      if (form.elements.remember.checked) await remember(token)
      else await vault('delete')
      form.elements.secret.value = ''
    }
    display()
    if (!settings) location.replace(launch.href)
    else message('Atlas ' + current.version + (count ? ' · загружено файлов: ' + count : ' · обновлений нет'))
  } catch (e) {
    display()
    message(e.name === 'Error' ? e.message : 'Не удалось обновить Atlas. Проверьте сеть и свободное место.')
    form.hidden = false
  } finally {
    progress.hidden = true
    running = false
  }
}

async function start() {
  if (!('serviceWorker' in navigator)) throw Error('Откройте Atlas по HTTPS в обычном окне браузера.')
  await navigator.serviceWorker.register('./worker.js', { updateViaCache:'none' })
  await navigator.serviceWorker.ready
  db = await database()
  control = await caches.open('atlas-settings')
  current = await (await control.match(pointer))?.json()
  if (current && !await caches.has(current.cache)) current = null
  form.elements.repo.value = current?.repo || new URL(location.href).searchParams.get('repo') || ''
  form.elements.repo.readOnly = !!current
  display()
  if (!current) {
    message('Подключите GitHub для первого запуска. Карта и макеты сохранятся в этом браузере.')
    form.hidden = false
    return
  }
  if (settings) return
  const token = navigator.onLine && await credential().catch(() => null)
  if (token) await sync(token, true)
  else location.replace(launch.href)
}

form.onsubmit = e => {
  e.preventDefault()
  sync(form.elements.secret.value.trim())
}
$('#refresh').onclick = async () => {
  const token = await credential().catch(() => null)
  if (token) await sync(token, true)
  else {
    form.hidden = false
    form.elements.secret.focus()
  }
}
$('#remove').onclick = async () => {
  if (running || !confirm('Удалить файлы Atlas и сохранённый доступ из этого браузера?')) return
  await vault('delete')
  await control.delete(pointer)
  for (const key of await caches.keys()) if (key.startsWith('atlas-files-')) await caches.delete(key)
  location.replace(base.href)
}
start().catch(e => message(e.message))
