import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const callbackSrc = readFileSync(new URL('../supabase/functions/ewelink-oauth-callback/index.ts', import.meta.url), 'utf8')
const loginSrc = readFileSync(new URL('../supabase/functions/ewelink-oauth-login/index.ts', import.meta.url), 'utf8')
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
