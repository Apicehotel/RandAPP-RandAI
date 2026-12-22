import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

// Come session.test.js: le funzioni Edge e auth.js non si eseguono qui (Deno / variabili Vite),
// si controllano le regole sul sorgente, nella forma esatta in cui il server le applica.
const read = (rel) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8')
const pinAuth = read('../supabase/functions/randapp-pin-auth/index.ts')
const adminFn = read('../supabase/functions/randapp-admin/index.ts')
const recoveryFn = read('../supabase/functions/randapp-pin-recovery/index.ts')
const authJs = read('../src/lib/auth.js')
const appJsx = read('../src/app/App.jsx')
const changePinJsx = read('../src/screens/ChangePin.jsx')

const fnBody = (src, name) => {
  const start = src.indexOf(`async function ${name}`)
  assert.ok(start >= 0, `funzione ${name} presente`)
  const next = src.indexOf('\nasync function ', start + 1)
  return src.slice(start, next > start ? next : undefined)
}

test('pin-auth login: legge must_change_pin e lo restituisce nella risposta', () => {
  const login = fnBody(pinAuth, 'login')
  assert.match(login, /select pin_hash, failed_attempts, locked_until, must_change_pin from randapp\.auth_pin_credentials/)
  // Il valore restituito è quello letto dal database: copre sia true (primo accesso) sia false.
  assert.match(login, /must_change_pin: Boolean\(credential\.must_change_pin\)/)
})

test('pin-auth login: blocco invariato (5 tentativi, 10 minuti)', () => {
  assert.match(pinAuth, /const MAX_FAILED = 5/)
  assert.match(pinAuth, /const LOCK_MS = 10 \* 60 \* 1000/)
  const login = fnBody(pinAuth, 'login')
  assert.match(login, /failures >= MAX_FAILED/)
  assert.ok(login.includes('locked_until = ${new Date(Date.now() + LOCK_MS)}'))
})

test('admin reset_pin: imposta must_change_pin=true (insert e on conflict)', () => {
  assert.ok(adminFn.includes('values (${userId}, ${hash}, 0, null, true, now())'))
  assert.match(adminFn, /must_change_pin = true, updated_at = now\(\)/)
  assert.doesNotMatch(adminFn, /must_change_pin = false/)
})

test('admin create_user: le credenziali nascono con must_change_pin=true esplicito', () => {
  assert.ok(adminFn.includes('insert into randapp.auth_pin_credentials (auth_user_id, pin_hash, must_change_pin) values (${id}, ${hash}, true)'))
})

test('change_pin: successo → nuovo hash, contatori azzerati e flag spento lato server', () => {
  const cp = fnBody(pinAuth, 'changePin')
  assert.match(cp, /const hash = await bcrypt\.hash\(newPin, 10\)/)
  assert.ok(cp.includes('set pin_hash = ${hash}, failed_attempts = 0, locked_until = null, must_change_pin = false, updated_at = now()'))
})

test('change_pin: PIN attuale sbagliato conta come un login fallito (stessi contatori e blocco)', () => {
  const cp = fnBody(pinAuth, 'changePin')
  assert.match(cp, /await bcrypt\.compare\(currentPin, String\(credential\.pin_hash\)\)/)
  assert.match(cp, /const failures = Number\(credential\.failed_attempts \|\| 0\) \+ 1/)
  assert.match(cp, /failures >= MAX_FAILED/)
  assert.ok(cp.includes('locked_until = ${new Date(Date.now() + LOCK_MS)}'))
  // E se l'account è già bloccato, il cambio non parte nemmeno.
  assert.match(cp, /credential\.locked_until && new Date\(credential\.locked_until\)\.getTime\(\) > Date\.now\(\)/)
})

test('change_pin: senza sessione valida non si entra (identità dal token, mai dal corpo)', () => {
  const cp = fnBody(pinAuth, 'changePin')
  assert.match(cp, /await admin\.auth\.getUser\(token\)/)
  assert.match(cp, /if \(error \|\| !userId\) return json\(\{ ok: false, error: "Sessione non valida" \}, 401\)/)
  // Il dispatcher passa alla funzione solo i due PIN: nessun user_id letto dal corpo per change_pin.
  assert.ok(pinAuth.includes('if (action === "change_pin") return await changePin(req, String(body?.current_pin || "").trim(), String(body?.new_pin || "").trim());'))
})

test('change_pin: il nuovo PIN non può essere uguale a quello attuale', () => {
  const cp = fnBody(pinAuth, 'changePin')
  assert.match(cp, /await bcrypt\.compare\(newPin, String\(credential\.pin_hash\)\)/)
  assert.match(cp, /Il nuovo PIN deve essere diverso da quello attuale/)
})

test('recovery esistente: al successo continua a spegnere il flag', () => {
  assert.match(recoveryFn, /must_change_pin = false/)
})

test('frontend: il login porta il flag nel contesto e App blocca finché non cambia', () => {
  assert.match(authJs, /mustChangePin: Boolean\(payload\.must_change_pin\)/)
  assert.match(authJs, /action: 'change_pin', current_pin: currentPin, new_pin: newPin/)
  // changePin manda il token di sessione, non la chiave pubblica.
  assert.ok(authJs.includes('Authorization: `Bearer ${token}`'))
  assert.ok(appJsx.includes('if (ctx.mustChangePin) return <Suspense'))
  assert.ok(appJsx.includes('<ChangePin ctx={ctx} onDone={(c) => setCtx(c)} />'))
  // Schermata caricata lazy come le altre: non appesantisce il bundle principale (limite controllato in CI).
  assert.ok(appJsx.includes("const ChangePin = lazyWithRetry(() => import('../screens/ChangePin.jsx'))"))
  // La schermata non ha vie di uscita: nessun link alla home o al login.
  assert.doesNotMatch(changePinJsx, /href=/)
  assert.ok(changePinJsx.includes('onDone({ ...ctx, mustChangePin: false })'))
})
