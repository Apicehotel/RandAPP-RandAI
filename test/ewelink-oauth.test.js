import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const callbackSrc = readFileSync(new URL('../supabase/functions/ewelink-oauth-callback/index.ts', import.meta.url), 'utf8')
const loginSrc = readFileSync(new URL('../supabase/functions/ewelink-oauth-login/index.ts', import.meta.url), 'utf8')
const goSrc = readFileSync(new URL('../supabase/functions/ewelink-oauth-go/index.ts', import.meta.url), 'utf8')
const config = readFileSync(new URL('../supabase/config.toml', import.meta.url), 'utf8')

test('callback OAuth: scambia il code e salva i token nei segreti, mai in log o risposte', () => {
  assert.match(callbackSrc, /exchangeCode\(/)
  for (const key of ['ewelink_access_token', 'ewelink_refresh_token', 'ewelink_token_expires_at', 'ewelink_region']) {
    assert.match(callbackSrc, new RegExp(key))
  }
  assert.match(callbackSrc, /on conflict \(key\) do update/)
  // La pagina di conferma è statica: nessun valore dinamico oltre titolo/messaggio fissi.
  assert.doesNotMatch(callbackSrc, /console\.(log|error)\([^)]*(accessToken|refreshToken|tokens\.)/)
  assert.doesNotMatch(callbackSrc, /\$\{tokens\./)
})

test('callback OAuth: senza code risponde un errore pulito e non scrive nulla', () => {
  assert.match(callbackSrc, /if \(!code\)/)
  assert.match(callbackSrc, /400/)
  const handler = callbackSrc.slice(callbackSrc.indexOf('Deno.serve'))
  assert.ok(handler.indexOf('if (!code)') < handler.indexOf('exchangeCode('), 'il controllo del code precede lo scambio')
})

test('callback OAuth: il redirect dichiarato è il suo URL pubblico', () => {
  assert.match(callbackSrc, /functions\/v1\/ewelink-oauth-callback/)
})

test('login OAuth: protetta da x-sync-secret e costruisce l\'URL con la libreria condivisa', () => {
  assert.match(loginSrc, /x-sync-secret/)
  assert.match(loginSrc, /sameSecret\(/)
  assert.match(loginSrc, /buildLoginUrl\(/)
  assert.match(loginSrc, /sensor_sync_secret/)
})

test('config: callback e login sono pubbliche al gateway (controlli nel codice)', () => {
  assert.match(config, /\[functions\.ewelink-oauth-callback\]\nverify_jwt = false/)
  assert.match(config, /\[functions\.ewelink-oauth-login\]\nverify_jwt = false/)
})

test('OAuth: nessun comando ai dispositivi nelle due funzioni nuove', () => {
  const src = callbackSrc + loginSrc
  assert.ok(!/\/v2\/device\/thing/.test(src))
  assert.ok(!/updateState|control/.test(src))
})

test('go OAuth: verifica l\'hash SHA-256 del codice monouso, mai il codice in chiaro', () => {
  assert.match(goSrc, /oauth_link_hash/)
  assert.match(goSrc, /oauth_link_expires_at/)
  assert.match(goSrc, /crypto\.subtle\.digest\("SHA-256"/)
  assert.match(goSrc, /sameSecret\(candidateHash, storedHash\)/)
  // Nel database e nelle risposte non deve comparire nessun valore del codice.
  assert.doesNotMatch(goSrc, /console\.(log|error)\([^)]*\bk\b/)
})

test('go OAuth: monouso — invalida il codice prima del redirect 302 con la libreria condivisa', () => {
  assert.match(goSrc, /buildLoginUrl\(/)
  assert.match(goSrc, /status: 302/)
  assert.match(goSrc, /Location: target/)
  const handler = goSrc.slice(goSrc.indexOf('Deno.serve'))
  const afterCheck = handler.slice(handler.indexOf('sameSecret(candidateHash, storedHash)'))
  assert.ok(afterCheck.indexOf('burnLink()') < afterCheck.indexOf('buildLoginUrl('), 'dopo la verifica dell\'hash il codice si invalida prima di generare l\'URL')
})

test('go OAuth: senza codice o con codice errato risponde un errore pulito e non consuma il codice valido', () => {
  assert.match(goSrc, /if \(!k\)/)
  assert.match(goSrc, /400/)
  assert.match(goSrc, /410/)
  const handler = goSrc.slice(goSrc.indexOf('Deno.serve'))
  const wrongBranch = handler.slice(handler.indexOf('!sameSecret(candidateHash, storedHash)'), handler.indexOf('Monouso'))
  assert.ok(!wrongBranch.includes('burnLink()'), 'il ramo del codice errato non invalida il codice valido')
})

test('config: anche la funzione go è pubblica al gateway (controlli nel codice)', () => {
  assert.match(config, /\[functions\.ewelink-oauth-go\]\nverify_jwt = false/)
})

test('go OAuth: nessun comando ai dispositivi', () => {
  assert.ok(!/\/v2\/device\/thing/.test(goSrc))
  assert.ok(!/updateState|control/.test(goSrc))
})
