import test from 'node:test'
import assert from 'node:assert/strict'
import { SYNC_MANAGER_ROLES, canLaunchManualSync, pickSyncOutcome } from '../supabase/functions/_shared/manual-sync.js'

// Lancio manuale della sync eWeLink (funzione ewelink-sync-manual):
// la porta di ruolo e il filtro dell'esito vivono in _shared/manual-sync.js.

test('lancio manuale: solo admin e direzione', () => {
  assert.deepEqual(SYNC_MANAGER_ROLES, ['admin', 'direzione'])
  assert.equal(canLaunchManualSync('admin'), true)
  assert.equal(canLaunchManualSync('direzione'), true)
  for (const role of ['responsabile', 'manutentore', 'governante', 'reception', 'capo_governante', 'portiere_notturno', 'direttore_congressi', 'tecnico_esterno', 'supremo', 'randai', '', null, undefined]) {
    assert.equal(canLaunchManualSync(role), false, String(role))
  }
})

test('esito per il browser: solo i campi dichiarati, mai segreti o dettagli interni', () => {
  const out = pickSyncOutcome({
    ok: true, auth: 'oauth', found: 43, matched: 43, matched_by_name: 37,
    updated: 43, rekeyed: 2, recovered: 6,
    unmatched: [{ device_key: '1000x', name: 'Sconosciuto' }],
    missing: [{ device_key: '1000y', name: 'A2 da 109 a 125', last_seen: null }],
    sensor_sync_secret: 'NON-DEVE-USCIRE', access_token: 'NON-DEVE-USCIRE', error: 'dettaglio interno',
  })
  assert.equal(out.ok, true)
  assert.equal(out.auth, 'oauth')
  assert.equal(out.updated, 43)
  assert.equal(out.matched_by_name, 37)
  assert.equal(out.unmatched.length, 1)
  assert.equal(out.missing.length, 1)
  assert.equal('sensor_sync_secret' in out, false)
  assert.equal('access_token' in out, false)
  assert.equal('error' in out, false)
})

test('esito vuoto o non oggetto: oggetto vuoto, nessun crash', () => {
  assert.deepEqual(pickSyncOutcome(null), {})
  assert.deepEqual(pickSyncOutcome(undefined), {})
  assert.deepEqual(pickSyncOutcome('testo'), {})
  assert.deepEqual(pickSyncOutcome(42), {})
})
