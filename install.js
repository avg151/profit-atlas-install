import { begin, finish, renew, logout } from './auth.js'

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
  const data = await crypto.subtle.encrypt({name:'AES-GCM', iv}, key, new TextEncoder().encode(JSON.stringify(token)))
  await vault('put', {key, iv, data, format:2})
}

async function credential() {
  const saved = await vault('get')
  if (!saved) return
  const {key, iv, data} = saved
  const text = new TextDecoder().decode(await crypto.subtle.decrypt({name:'AES-GCM', iv}, key, data))
  return saved.format === 2 ? JSON.parse(text) : { access:text }
}

async function github(repo, token, path, raw = false) {
  const res = await fetch('https://api.github.com/repos/' + repo + '/' + path, {
    headers: { Authorization:'Bearer ' + token, Accept:raw ? 'application/vnd.github.raw+json' : 'application/vnd.github+json' },
    redirect:'error', cache:'no-store', credentials:'omit', signal:AbortSignal.timeout(45000)
  })
  if (!res.ok) {
    if ([401,403,404].includes(res.status)) {
      const error = Error('GitHub не предоставил доступ. Проверьте установку GitHub App или права токена. GitHub ' + res.status)
      error.status = res.status
      throw error
    }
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

function account(saved) {
  const user = saved?.profile
  $('#profile').hidden = !user
  $('h1').textContent = current ? 'Мой Atlas' : 'Вход в Atlas'
  if (user) {
    $('#profile b').textContent = user.name || user.login
    $('#profile small').textContent = '@' + user.login
    $('#profile img').src = 'https://avatars.githubusercontent.com/u/' + user.id + '?s=96'
  }
}

function signIn(manual = false) {
  $('#signin').hidden = false
  $('#manual').setAttribute('aria-expanded', String(manual))
  form.hidden = !manual
}

async function rotated(saved) {
  const refresh = async () => {
    const latest = await credential()
    if (!latest?.profile || latest.profile.id !== saved.profile.id) throw Error('Войдите через GitHub заново.')
    if (latest.access !== saved.access) return latest
    const fresh = await renew(saved)
    await remember(fresh)
    return fresh
  }
  return navigator.locks ? navigator.locks.request('atlas-github-token', refresh) : refresh()
}

async function sync(saved, automatic = false) {
  if (running) return
  running = true
  const repo = saved.repo || form.elements.repo.value.trim()
  form.hidden = $('#signin').hidden = $('#actions').hidden = true
  message('Проверяю версию на GitHub…')
  try {
    if (!/^[a-zA-Z0-9-]+\/[a-zA-Z0-9._-]+$/.test(repo) || !saved.access) throw Error('Укажите репозиторий и токен.')
    if (saved.expires && saved.expires < Date.now() + 120000 && automatic) saved = await rotated(saved)
    let count
    try {
      count = await download(repo, saved.access)
    } catch (error) {
      if (error.status !== 401 || !automatic || !saved.refresh) throw error
      saved = await rotated(saved)
      count = await download(repo, saved.access)
    }
    if (!automatic) {
      if (saved.profile || form.elements.remember.checked) await remember(saved)
      else await vault('delete')
      form.elements.secret.value = ''
    }
    display()
    account(saved)
    if (!settings) location.replace(launch.href)
    else message('Atlas ' + current.version + (count ? ' · загружено файлов: ' + count : ' · обновлений нет'))
  } catch (e) {
    display()
    message(e.name === 'Error' ? e.message : 'Не удалось обновить Atlas. Проверьте сеть и свободное место.')
    signIn(!saved.profile)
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
  const params = new URL(location.href).searchParams
  form.elements.repo.value = current?.repo || params.get('repo') || ''
  form.elements.repo.readOnly = !!current
  display()
  const saved = await credential().catch(() => null)
  account(saved)
  if (params.has('code') || params.has('error')) {
    message('Подтверждаю вход через GitHub…')
    try {
      await sync(await finish(params))
    } catch (error) {
      message(error.message)
      signIn()
    }
    return
  }
  if (!current) {
    message('Подключите GitHub для первого запуска. Карта и макеты сохранятся в этом браузере.')
    signIn()
    return
  }
  if (settings) {
    if (!saved?.profile) signIn()
    return
  }
  if (navigator.onLine && saved) await sync(saved, true)
  else location.replace(launch.href)
}

$('#github').onclick = async () => {
  $('#github').disabled = true
  try {
    await begin()
  } catch {
    $('#github').disabled = false
    message('Вход временно недоступен. Повторите попытку или используйте токен.')
  }
}
$('#manual').onclick = () => signIn(form.hidden)
form.onsubmit = e => {
  e.preventDefault()
  sync({ access:form.elements.secret.value.trim() })
}
$('#refresh').onclick = async () => {
  const saved = await credential().catch(() => null)
  if (saved) await sync(saved, true)
  else {
    signIn(true)
    form.elements.secret.focus()
  }
}
$('#remove').onclick = async () => {
  if (running || !confirm('Удалить файлы Atlas и сохранённый доступ из этого браузера?')) return
  running = true
  $('#actions').hidden = true
  message('Удаляю локальные данные…')
  const saved = await credential().catch(() => null)
  await vault('delete')
  await control.delete(pointer)
  for (const key of await caches.keys()) if (key.startsWith('atlas-files-')) await caches.delete(key)
  await logout(saved)
  location.replace(base.href)
}
start().catch(e => message(e.message))
