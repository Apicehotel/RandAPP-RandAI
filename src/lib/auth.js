import { supabase, functionsUrl, publicKey } from './supabase.js'
import { isFutureJwtError, readAfterLogin } from './jwt-recovery.js'
import { logError } from './errorlog.js'
import { HOTELS } from './hotels.js'
import { fail, isNetworkError } from './outbox.js'
import { cachedContext, claimCache, purgeCache, saveContext, storedSessionUserId } from './offline-cache.js'

// Il frontend non confronta mai il PIN: lo manda alla funzione server "randapp-pin-auth".
async function callPinAuth(body) {
  let response
  try {
    response = await fetch(`${functionsUrl}/randapp-pin-auth`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        apikey: publicKey,
        Authorization: `Bearer ${publicKey}`,
      },
      body: JSON.stringify(body),
    })
  } catch (e) {
    logError('accesso', `${body.action}: connessione assente o bloccata`, e?.message)
    throw new Error('Connessione assente. Riprova.')
  }
  const payload = await response.json().catch(() => null)
  if (!response.ok || !payload?.ok) {
    // Si registra sempre: se è colpa dell'utente (PIN sbagliato, utente bloccato, troppi tentativi) il registro lo dice.
    logError('accesso', `${body.action} → ${response.status}: ${payload?.error || 'risposta non valida'}`,
      payload?.error ? '' : 'La risposta non è quella della funzione di accesso (indirizzo sbagliato o funzione non pubblicata?)',
      { status: response.status })
    throw new Error(payload?.error || `Errore di accesso (${response.status}). Vedi il registro errori.`)
  }
  return payload
}

export async function searchUsers(hotelId, query) {
  const payload = await callPinAuth({ action: 'directory', hotel_id: hotelId, q: query })
  return payload.users || []
}

// Come nella vecchia app: si scrive il nome senza scegliere prima la struttura. L'elenco si cerca in tutte le strutture
// e le persone uguali si uniscono (stesso id) con l'elenco delle loro strutture.
export async function searchUsersAcrossHotels(query) {
  const results = await Promise.allSettled(HOTELS.map((h) => searchUsers(h.id, query).then((users) => ({ hotel: h.id, users }))))
  const ok = results.filter((r) => r.status === 'fulfilled').map((r) => r.value)
  if (!ok.length) throw results[0].reason
  const byId = new Map()
  for (const { hotel, users } of ok) {
    for (const u of users) {
      const cur = byId.get(u.id) || { id: u.id, name: u.name, hotels: [] }
      cur.hotels.push(hotel)
      byId.set(u.id, cur)
    }
  }
  return [...byId.values()].sort((a, b) => a.name.localeCompare(b.name, 'it'))
}

// Accesso con nome + PIN. Il PIN si prova UNA volta (sulla struttura preferita o la prima): la sessione è della persona,
// quindi vale per tutte le sue strutture. Provarlo su ogni struttura sprecherebbe i tentativi (5 e blocco 10 minuti).
export async function loginUser({ user, pin, preferredHotel = null }) {
  const hotelId = user.hotels.includes(preferredHotel) ? preferredHotel : user.hotels[0]
  const ctx = await loginWithPin({ hotelId, userId: user.id, pin })
  if (!ctx) throw new Error('Accesso alla struttura non consentito')
  return ctx
}

// Impostazioni: come la vecchia app, un solo PIN amministratore (6 cifre), nessun nome. Entra come admin di sistema.
export async function loginAdminPin({ pin, preferredHotel = null }) {
  const payload = await callPinAuth({ action: 'admin_login', pin })
  const { access_token, refresh_token } = payload.session || {}
  if (!access_token || !refresh_token) throw new Error('Sessione non disponibile')
  const { error } = await supabase.auth.setSession({ access_token, refresh_token })
  if (error) throw new Error('Sessione non valida. Riprova.')
  const mine = await readAfterLogin(listMyHotels)
  const first = mine.find((m) => m.hotel_id === preferredHotel) || mine[0]
  const ctx = first ? await loadContext(first.hotel_id) : null
  if (!ctx) throw new Error('Accesso amministratore non disponibile')
  return ctx
}

export async function loginWithPin({ hotelId, userId, pin }) {
  const payload = await callPinAuth({ action: 'login', hotel_id: hotelId, user_id: userId, pin })
  const { access_token, refresh_token } = payload.session || {}
  if (!access_token || !refresh_token) throw new Error('Sessione non disponibile')
  const { error } = await supabase.auth.setSession({ access_token, refresh_token })
  if (error) throw new Error('Sessione non valida. Riprova.')
  const ctx = await loadContext(hotelId)
  if (!ctx) return ctx
  // Primo accesso con PIN base: l'app mostra la schermata di cambio obbligato prima dell'uso normale.
  return { ...ctx, mustChangePin: Boolean(payload.must_change_pin) }
}

// Cambio PIN obbligato al primo accesso: a differenza delle altre azioni, qui l'Authorization è il token
// di sessione appena creato (non la chiave pubblica): il server identifica la persona dal token,
// verifica il PIN attuale e spegne must_change_pin.
export async function changePin({ currentPin, newPin }) {
  const { data } = await supabase.auth.getSession()
  const token = data?.session?.access_token
  if (!token) throw new Error('Sessione non valida. Riprova.')
  let response
  try {
    response = await fetch(`${functionsUrl}/randapp-pin-auth`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', apikey: publicKey, Authorization: `Bearer ${token}` },
      body: JSON.stringify({ action: 'change_pin', current_pin: currentPin, new_pin: newPin }),
    })
  } catch (e) {
    logError('accesso', 'change_pin: connessione assente o bloccata', e?.message)
    throw new Error('Connessione assente. Riprova.')
  }
  const payload = await response.json().catch(() => null)
  if (!response.ok || !payload?.ok) {
    logError('accesso', `change_pin → ${response.status}: ${payload?.error || 'risposta non valida'}`, '', { status: response.status })
    throw new Error(payload?.error || `Errore nel cambio PIN (${response.status}). Vedi il registro errori.`)
  }
  return payload
}

// Ruolo e permessi si leggono dal database, non dalla risposta del login.
// Senza rete si riapre con l'ultima copia (stesso utente e stessa struttura): i permessi servono a disegnare le schermate,
// il server li ricontrolla a ogni richiesta.
async function loadContextOnline(hotelId) {
  const { data: userData, error: userError } = await supabase.auth.getUser()
  const user = userData?.user
  if (!user) {
    if (isFutureJwtError(userError)) throw userError
    if (userError && isNetworkError(userError)) throw fail('Server non raggiungibile', userError)
    return null
  }

  const [{ data: profile, error: profileError }, { data: membership, error: memberError }] = await Promise.all([
    supabase.from('profiles').select('display_name').eq('auth_user_id', user.id).maybeSingle(),
    supabase
      .from('hotel_memberships')
      .select('role, active')
      .eq('auth_user_id', user.id)
      .eq('hotel_id', hotelId)
      .maybeSingle(),
  ])
  for (const error of [profileError, memberError]) {
    if (error && isNetworkError(error)) throw fail('Server non raggiungibile', error)
    if (error) throw error
  }
  if (!membership?.active) return null

  const { data: perms, error: permError } = await supabase
    .from('role_permissions')
    .select('permission')
    .eq('role', membership.role)
  if (permError && isNetworkError(permError)) throw fail('Server non raggiungibile', permError)
  if (permError) throw permError

  return {
    userId: user.id,
    name: profile?.display_name || '',
    hotelId,
    role: membership.role,
    permissions: new Set((perms || []).map((p) => p.permission)),
  }
}

export async function loadContext(hotelId) {
  try {
    const ctx = await readAfterLogin(() => loadContextOnline(hotelId))
    if (ctx) { claimCache(ctx.userId); saveContext(ctx) }
    return ctx
  } catch (e) {
    if (!e?.network) throw e
    const cached = cachedContext(hotelId, storedSessionUserId())
    if (cached) return cached
    throw e
  }
}

// Telefono offline e sessione salvata (anche con il token scaduto): si può riaprire l'app con la copia locale.
export const canResumeOffline = () => globalThis.navigator?.onLine === false && Boolean(storedSessionUserId())

// Le strutture a cui l'utente collegato ha accesso (per cambiare struttura senza rifare il PIN).
export async function listMyHotels() {
  const { data: userData, error: userError } = await supabase.auth.getUser()
  if (isFutureJwtError(userError)) throw userError
  const user = userData?.user
  if (!user) return []
  const { data, error } = await supabase
    .from('hotel_memberships')
    .select('hotel_id, role')
    .eq('auth_user_id', user.id)
    .eq('active', true)
  if (isFutureJwtError(error)) throw error
  if (error) throw new Error('Impossibile caricare le strutture')
  return data || []
}

export async function hasActiveSession() {
  const { data } = await supabase.auth.getSession()
  return Boolean(data?.session)
}

export async function logout() {
  purgeCache() // le copie dei dati e il contesto non restano sul telefono; la coda delle modifiche da inviare sì
  await supabase.auth.signOut()
}

// Prova di collegamento per il login: dice in chiaro dove si ferma (configurazione, rete, funzione).
export async function testConnection() {
  if (!functionsUrl) return { ok: false, text: 'App non configurata: mancano indirizzo o chiave del server nella versione installata (causa: app).' }
  const host = functionsUrl.replace(/^https?:\/\//, '').split('/')[0]
  const t0 = Date.now()
  try {
    const r = await fetch(`${functionsUrl}/randapp-pin-auth`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', apikey: publicKey, Authorization: `Bearer ${publicKey}` },
      body: JSON.stringify({ action: 'directory', hotel_id: 'hotelgio', q: 'ma' }),
    })
    const ms = Date.now() - t0
    const j = await r.json().catch(() => null)
    if (r.ok && j?.ok) return { ok: true, text: `Server raggiunto (${host}, ${ms} ms). Il login funziona da qui.` }
    return { ok: false, text: `Il server ${host} risponde ${r.status}${j?.error ? `: ${j.error}` : ' ma non è la funzione di accesso (indirizzo o chiave sbagliati: causa app)'}.` }
  } catch (e) {
    return { ok: false, text: `Non riesco a raggiungere ${host} (${e?.message || 'errore di rete'}). Causa probabile: connessione del telefono, blocco del browser o rete aziendale.` }
  }
}

// Sessione persa: il server l'ha chiusa (per esempio un accesso dello stesso utente su un altro dispositivo) oppure
// il rinnovo non è riuscito. supabase-js lo segnala con SIGNED_OUT: l'app torna al login invece di restare "dentro" con richieste 401.
export const isSessionLost = (event, session) => event === 'SIGNED_OUT' && !session

export function onSessionLost(callback) {
  const { data } = supabase.auth.onAuthStateChange((event, session) => {
    if (isSessionLost(event, session)) callback()
  })
  return () => data.subscription.unsubscribe()
}

// Quando si torna sull'app controlla col server che la sessione esista ancora; se non c'è, chiude in modo pulito.
export async function verifySession() {
  const { data, error } = await supabase.auth.getUser()
  if (data?.user) return true
  if (error && !isNetworkError(error) && /session_not_found|refresh_token_not_found|refresh_token_already_used|bad_jwt|session expired|invalid refresh token/i.test(`${error.code} ${error.message}`)) {
    await supabase.auth.signOut({ scope: 'local' }).catch(() => {})
    return false
  }
  return true // rete assente o errore temporaneo: non si butta fuori nessuno
}
