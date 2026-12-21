import { credential, remember, vault, github, rotated } from './storage.js'
import { begin, finish, logout } from './auth.js'

const $ = selector => document.querySelector(selector)
const form = $('form')
const message = text => $('#state').textContent = text
const base = new URL('./', location.href)
const pointer = new URL('current', base)
const launch = $('#launch')
const progress = $('progress')
const settings = new URL(location.href).searchParams.has('settings')
const types = { js:'text/javascript', css:'text/css', html:'text/html', png:'image/png', md:'text/plain; charset=utf-8' }
let control, current, prompt, running = false

window.addEventListener('beforeinstallprompt', e => {
  e.preventDefault()
  prompt = e
  $('#install').hidden = false
})
$('#install').onclick = async () => {
  await prompt.prompt()
  $('#install').hidden = true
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

function exclusive(action) {
  return navigator.locks ? navigator.locks.request('atlas-snapshot', action) : action()
}

async function download(repo, token) {
  return exclusive(async () => {
    const latest = await (await control.match(pointer))?.json()
    if (current && !latest || latest && latest.repo !== repo) throw Error('Сеанс изменился. Откройте Atlas заново.')
    current = latest && await caches.has(latest.cache) ? latest : null
    return installSnapshot(repo, token)
  })
}

async function installSnapshot(repo, token) {
  const { sha } = await (await github(repo, token, 'commits/atlas-dist')).json()
  if (!/^[a-f0-9]{40}$/.test(sha)) throw Error('Нет версии для установки.')
  if (current?.sha === sha) return 0
  const file = path => github(repo, token, 'contents/' + path + '?ref=' + sha, true)
  const manifest = await (await file('manifest.json')).json()
  if (manifest.schema !== 1 || !Array.isArray(manifest.files) || !Array.isArray(manifest.history) ||
      !/^[a-f0-9]{40}$/.test(manifest.revision) || !['index.html','ScreenMap.html','Roadmap.md','Architecture.md']
        .every(name => manifest.files.some(f => f.path === name))) throw Error('Неполная публикация Atlas.')
  // Reuse legacy URL keys in place. New objects have immutable keys, so a failed
  // transfer cannot overwrite the active version and a retry can resume.
  const cache = current?.cache || 'atlas-files-' + crypto.randomUUID()
  const store = await caches.open(cache)
  const existing = new Set((await store.keys()).map(request => request.url))
  const available = new Map()
  const identity = f => f.sha256 + '.' + f.path.split('.').pop()
  for (const item of current?.files || []) {
    const key = item.key || new URL('app/' + item.path, base).href
    if (existing.has(key)) available.set(identity(item), key)
  }
  const missing = new Map()
  const paths = new Set()
  const files = manifest.files.map(item => {
    const {path, size, sha256} = item
    if (!/^[a-zA-Z0-9_-]+(?:\/[a-zA-Z0-9_-]+)*\.(js|css|html|png|md)$/.test(path) ||
        paths.has(path) || !Number.isSafeInteger(size) || size < 0 || !/^[a-f0-9]{64}$/.test(sha256))
      throw Error('Недопустимый файл в публикации.')
    paths.add(path)
    const id = identity(item)
    const key = available.get(id) || new URL('objects/' + id, base).href
    if (!existing.has(key) && !missing.has(key)) missing.set(key, item)
    return {path, size, sha256, key}
  })
  progress.max = missing.size || 1
  progress.value = 0
  progress.hidden = !missing.size
  try {
    for (const [key, {path, size, sha256}] of missing) {
      message('Загружаю изменения · ' + (progress.value + 1) + ' из ' + missing.size)
      const bytes = await (await file(path)).arrayBuffer()
      const digest = await crypto.subtle.digest('SHA-256', bytes)
      const hash = Array.from(new Uint8Array(digest), n => n.toString(16).padStart(2,'0')).join('')
      if (bytes.byteLength !== size || hash !== sha256) throw Error('Файл не прошёл проверку. Повторите загрузку.')
      await store.put(key, new Response(bytes, { headers:{
        'Content-Type':types[path.split('.').pop()], 'Cache-Control':'no-store'
      } }))
      progress.value++
    }
    const next = { ...manifest, files, cache, sha, repo }
    await control.put(pointer, Response.json(next))
    current = next
  } catch (error) {
    if (!current) await caches.delete(cache)
    throw error
  }
  const keep = new Set(files.map(item => item.key))
  for (const key of existing) if (!keep.has(key)) await store.delete(key).catch(() => {})
  return missing.size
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
    if (!settings || new URL(location.href).searchParams.has('apply')) location.replace(launch.href)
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
  if (!navigator.serviceWorker.controller) await navigator.serviceWorker.register('./worker.js', { updateViaCache:'none' })
  await navigator.serviceWorker.ready
  control = await caches.open('atlas-settings')
  current = await (await control.match(pointer))?.json()
  if (current && !await caches.has(current.cache)) current = null
  const params = new URL(location.href).searchParams
  form.elements.repo.value = current?.repo || params.get('repo') || ''
  form.elements.repo.readOnly = !!current
  display()
  if (current && !settings && !params.has('code') && !params.has('error')) {
    location.replace(launch.href)
    return
  }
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
  if (params.has('apply') && saved) await sync(saved, true)
  else if (!saved?.profile) signIn()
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
  await exclusive(async () => {
    await vault('delete')
    await control.delete(pointer)
    for (const key of await caches.keys()) if (key.startsWith('atlas-files-')) await caches.delete(key)
  })
  await logout(saved)
  location.replace(base.href)
}
start().catch(e => message(e.message))
