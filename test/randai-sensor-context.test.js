import test from 'node:test'
import assert from 'node:assert/strict'
import { scoreRandAIProcedure } from '../supabase/functions/_shared/randai-query-scope.js'
import { isRandAISensorOverviewQuery, readRandAISensors, sensorContextForQuery } from '../supabase/functions/_shared/randai-sensor-context.js'
import { formatAssistantReply } from '../src/lib/randai.js'

const now = Date.parse('2026-12-25T21:00:00Z')
const recent = new Date(now - 20 * 60000).toISOString()
const roomProcedure = { title: 'Numerazione camere', category: 'struttura', area: 'Camere', keywords: ['camera', 'jazz', 'wine', 'hotel gio'] }
const rows = [
  { hotel_id: 'hotelgio', name: 'Sonda Jazz', kind: 'temperatura', role: 'motore', temperature: 19, online: true, active: true, last_seen: recent },
  { hotel_id: 'hotelgio', name: 'Sonda mai letta', kind: 'temperatura', temperature: null, online: true, active: true, last_seen: null, updated_at: recent },
  { hotel_id: 'hotelgio', name: 'Interruttore Wine', kind: 'relay', online: true, active: true, last_seen: recent, switch_state: 'on' },
  { hotel_id: 'chocohotel', name: 'Sonda Choco', kind: 'temperatura', temperature: 21, online: true, active: true, last_seen: recent },
  { hotel_id: 'hotelgio', name: 'Nascosta', kind: 'temperatura', active: false, last_seen: recent },
]

test('sensori della struttura o Hotel Giò non agganciano la procedura camere', () => {
  for (const q of ['Mostrami un riepilogo dei sensori di questa struttura e indica quelli non aggiornati. Non eseguire modifiche.', 'Quali sensori ha Hotel Giò?']) {
    assert.equal(scoreRandAIProcedure(roomProcedure, q), 0)
  }
  assert.ok(scoreRandAIProcedure(roomProcedure, 'La 212 è Wine?') > 0)
})

test('letture reali: hotel, nascosti, soglie stagionali e 30 minuti come nella schermata Sensori', () => {
  const out = sensorContextForQuery(rows, { season: 'inverno', winter_min: 20 }, 'hotelgio', 'Riepilogo sensori', now)
  assert.equal(out.sensorSummary.total, 3)
  assert.equal(out.sensorSummary.outdated, 1)
  assert.equal(out.sensorSummary.alert, 1)
  assert.equal(out.sensors.find(s => s.name === 'Sonda Jazz').stale, false)
  assert.equal(out.sensors.find(s => s.name === 'Sonda mai letta').stale, true)
  assert.equal(out.sensors.find(s => s.name === 'Sonda mai letta').updated_at, null)
  const summer = sensorContextForQuery(rows, { season: 'estate', summer_max: 18 }, 'hotelgio', 'Sensori Jazz', now)
  assert.equal(summer.sensors.length, 1)
  assert.equal(summer.sensors[0].alert, true)
})

test('richiesta non aggiornati: riepilogo completo e solo dispositivi da verificare', () => {
  const out = sensorContextForQuery(rows, {}, 'hotelgio', 'Sensori non aggiornati di questa struttura', now)
  assert.equal(out.sensorSummary.total, 3)
  assert.equal(out.sensors.length, 1)
  const reply = formatAssistantReply({ ok: true, found: true, source: 'live_sensor_context', ...out })
  assert.match(reply, /3 dispositivi/)
  assert.match(reply, /Sonda mai letta/)
  assert.doesNotMatch(reply, /Numerazione|Sonda Choco/)
})

test('interruttori: stato vero e assenza di dati dichiarata anche a elenco vuoto', () => {
  const out = sensorContextForQuery(rows, {}, 'hotelgio', 'Stato interruttori Wine', now)
  assert.equal(out.sensors.length, 1)
  assert.match(formatAssistantReply({ ok: true, found: true, ...out }), /Acceso/i)
  const empty = sensorContextForQuery([], {}, 'brigantino', 'Sensori', now)
  assert.match(formatAssistantReply({ ok: true, found: true, ...empty }), /Nessun dispositivo/)
})

test('senza sensors.view nessuna lettura privilegiata o risposta con misure', async () => {
  const client = { rpc: async (name, args) => {
    assert.equal(name, 'has_permission')
    assert.deepEqual(args, { p_hotel: 'hotelgio', p_permission: 'sensors.view' })
    return { data: false, error: null }
  }, from() { assert.fail('Lettura non autorizzata') } }
  const out = await readRandAISensors(client, 'hotelgio', 'Sensori', now)
  assert.equal(out.allowed, false)
  assert.deepEqual(out.sensors, [])
})

test('un errore di autorizzazione non viene trasformato in riepilogo vuoto', async () => {
  await assert.rejects(readRandAISensors({ rpc: async () => ({ error: new Error('unavailable') }) }, 'hotelgio', 'Sensori', now), /unavailable/)
})

test('una domanda tecnica con una sonda mantiene procedure e diagnostica HVAC', () => {
  assert.equal(isRandAISensorOverviewQuery('Il fan coil Wine non parte e la sonda segna 25 gradi, cosa controllo?'), false)
  assert.equal(isRandAISensorOverviewQuery('Mostrami un riepilogo dei sensori di questa struttura'), true)
})

test('relay recente senza stato resta da verificare come nella schermata Sensori', () => {
  const out = sensorContextForQuery([{ hotel_id: 'hotelgio', name: 'Relay', kind: 'relay', online: true, active: true, last_seen: recent, switch_state: null }], {}, 'hotelgio', 'Interruttori non raggiungibili', now)
  assert.equal(out.sensorSummary.current, 0)
  assert.equal(out.sensorSummary.outdated, 1)
  assert.equal(out.sensors.length, 1)
})

test('il riepilogo di sensori e interruttori include entrambe le categorie', () => {
  const out = sensorContextForQuery(rows, {}, 'hotelgio', 'Riepilogo sensori e interruttori', now)
  assert.equal(out.sensorSummary.total, 3)
  assert.ok(out.sensors.some(s => s.kind === 'temperatura'))
  assert.ok(out.sensors.some(s => s.kind === 'relay'))
})
