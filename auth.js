const service = 'https://profit-atlas-auth.avg151-atlas.workers.dev'
const pendingKey = 'atlas-github-pending'
const url = new URL('./', location.href)

async function post(path, payload) {
  const response = await fetch(service + '/' + path, {
    method:'POST', headers:{ 'Content-Type':'application/json' },
    body:JSON.stringify(payload), cache:'no-store', credentials:'omit', redirect:'error',
    signal:AbortSignal.timeout(20000)
  })
  if (response.status === 401) throw Error('Срок доступа истёк. Войдите через GitHub ещё раз.')
  if (!response.ok) throw Error('Сервис входа временно недоступен. Повторите позже.')
  return response.json()
}

function encode(bytes) {
  return btoa(String.fromCharCode(...new Uint8Array(bytes))).replaceAll('+','-').replaceAll('/','_').replaceAll('=','')
}

export async function begin() {
  const { clientId } = await post('config', {})
  const verifier = encode(crypto.getRandomValues(new Uint8Array(32)))
  const state = encode(crypto.getRandomValues(new Uint8Array(32)))
  const challenge = encode(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)))
  localStorage.setItem(pendingKey, JSON.stringify({ verifier, state, created:Date.now(), hash:location.hash }))
  const params = new URLSearchParams({
    client_id:clientId, redirect_uri:url.href, scope:'offline_access',
    state, code_challenge:challenge, code_challenge_method:'S256'
  })
  location.assign('https://github.com/login/oauth/authorize?' + params)
}

function session(result, profile) {
  if (!result.access || !result.repo) throw Error('GitHub не предоставил доступ.')
  return { ...result, profile, expires:result.lifetime ? Date.now() + result.lifetime * 1000 : null }
}

export async function finish(params) {
  history.replaceState(null, '', url)
  const pending = JSON.parse(localStorage.getItem(pendingKey) || 'null')
  if (!pending || pending.state !== params.get('state') || Date.now() - pending.created > 600000) {
    throw Error('Не удалось подтвердить сеанс. Начните вход заново в том же браузере.')
  }
  localStorage.removeItem(pendingKey)
  if (params.has('error') || !params.get('code')) throw Error('Вход через GitHub отменён.')
  if (pending.hash) history.replaceState(null, '', pending.hash)
  const result = await post('exchange', {code:params.get('code'), verifier:pending.verifier})
  const res = await fetch('https://api.github.com/user', {
    headers:{Authorization:'Bearer ' + result.access}, credentials:'omit', cache:'no-store',
    redirect:'error', signal:AbortSignal.timeout(15000)
  })
  if (!res.ok) throw Error('Не удалось получить профиль GitHub. Повторите вход.')
  const {login, name, id} = await res.json()
  return session(result, { login, name, id })
}

export async function renew(saved) {
  if (!saved.refresh) throw Error('Войдите через GitHub ещё раз.')
  const result = await post('refresh', {refresh:saved.refresh})
  if (result.repo !== saved.repo) throw Error('Репозиторий изменился. Выполните вход заново.')
  return session(result, saved.profile)
}

export async function logout(saved) {
  localStorage.removeItem(pendingKey)
  if (navigator.onLine && saved?.profile) await post('logout', {access:saved.access}).catch(() => {})
}
