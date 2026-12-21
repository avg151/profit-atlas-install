import { renew } from './auth.js'

function database() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open('atlas-credentials', 1)
    req.onupgradeneeded = () => req.result.createObjectStore('device')
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })
}

async function vault(operation, value) {
  const db = await database()
  return new Promise((resolve, reject) => {
    const tx = db.transaction('device', operation === 'get' ? 'readonly' : 'readwrite')
    const store = tx.objectStore('device')
    const request = operation === 'put' ? store.put(value, 'github') : store[operation]('github')
    db.close()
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

export { credential, remember, vault, github, rotated }
