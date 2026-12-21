import { credential, github, rotated } from './storage.js'

const root = new URL('../', location.href)
let checking = false
let dismissed

function notify(sha) {
  if (dismissed === sha || document.getElementById('atlas-update')) return
  const banner = document.createElement('div')
  banner.id = 'atlas-update'
  banner.setAttribute('role', 'status')
  banner.style.cssText = 'position:fixed;z-index:9999;bottom:calc(16px + env(safe-area-inset-bottom));left:50%;transform:translateX(-50%);display:flex;align-items:center;flex-wrap:wrap;justify-content:center;gap:8px;width:max-content;max-width:94vw;box-sizing:border-box;padding:10px 14px;border:1px solid #40544f;background:#192421;color:white;border-radius:18px;box-shadow:0 8px 30px #0006;font:500 15px system-ui'
  banner.append('Доступна новая версия Atlas')
  for (const label of ['Обновить', 'Позже']) {
    const button = document.createElement('button')
    button.textContent = label
    button.style.cssText = 'font:600 15px system-ui;min-height:44px;border:0;border-radius:12px;padding:0 14px;cursor:pointer;' +
      (label === 'Обновить' ? 'background:#a2efcd;color:#10261d' : 'background:transparent;color:white')
    button.onclick = () => {
      if (label === 'Обновить') location.assign(new URL('?settings&apply' + location.hash, root))
      else { dismissed = sha; banner.remove() }
    }
    banner.append(button)
  }
  document.body.append(banner)
}

async function check() {
  if (checking || document.hidden || !navigator.onLine) return
  checking = true
  try {
    const control = await caches.open('atlas-settings')
    const current = await (await control.match(new URL('current', root)))?.json()
    if (!current) return
    let saved = await credential()
    if (!saved || (saved.repo && saved.repo !== current.repo)) return
    if (saved.expires && saved.expires < Date.now() + 120000) saved = await rotated(saved)
    const latest = async () => (await github(current.repo, saved.access, 'commits/atlas-dist')).json()
    let release
    try { release = await latest() }
    catch (error) {
      if (error.status !== 401 || !saved.refresh) throw error
      saved = await rotated(saved)
      release = await latest()
    }
    if (/^[a-f0-9]{40}$/.test(release.sha) && release.sha !== current.sha) notify(release.sha)
    else document.getElementById('atlas-update')?.remove()
  } catch {
    // Offline mode and expired credentials must never block the installed snapshot.
  } finally { checking = false }
}
window.addEventListener('online', check)
document.addEventListener('visibilitychange', check)
setInterval(check, 15 * 60 * 1000)
check()
