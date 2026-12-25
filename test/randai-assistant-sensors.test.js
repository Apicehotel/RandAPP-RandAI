import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'

const root = new URL('../supabase/functions/', import.meta.url)

async function handlerWith({ allowed = true, readError = null, hvac = false } = {}) {
  const filters = []
  const rows = [{ hotel_id: 'hotelgio', device_key: 'temp-1', name: 'Sonda reale', active: true, kind: 'temperatura', temperature: 22, online: true, last_seen: new Date().toISOString() }]
  const query = (table, dataOverride) => {
    let data = dataOverride || (table === 'sensors' ? rows : table === 'sensor_settings' ? {} : [])
    const out = () => ({ data, error: readError })
    const chain = {
      select() { return this }, order() { return this }, limit() { return this },
      eq(key, value) { filters.push([table, key, value]); if (Array.isArray(data)) data = data.filter(row => row[key] === value); return this },
      in(key, values) { if (Array.isArray(data)) data = data.filter(row => values.includes(row[key])); return this },
      maybeSingle: async () => out(),
      then: (resolve, reject) => Promise.resolve(out()).then(resolve, reject),
    }
    return chain
  }
  const client = {
    auth: { getUser: async () => ({ data: { user: { id: 'test-actor' } }, error: null }) },
    rpc: async (name) => { assert.equal(name, 'has_permission'); return { data: allowed, error: null } },
    from: query,
  }
  const membership = { select() { return this }, eq() { return this }, maybeSingle: async () => ({ data: { active: true } }) }
  const admin = {
    from(table) {
      if (table === 'hotel_memberships') return membership
      assert.equal(hvac, true, 'nessun recupero di procedure per un riepilogo sensori')
      if (table === 'randai_hvac_zones') return query(table, [{ active: true, hotel_id: 'hotelgio', zone_id: 'wine-test', section: 'wine', room_numbers: [212], temperature_device_ids: ['temp-1'] }])
      if (table === 'sensors') return query(table, [...rows, { ...rows[0], hotel_id: 'chocohotel', temperature: 99 }])
      return query(table, [])
    },
    rpc() { assert.equal(hvac, true, 'Le memorie non devono bloccare la lettura sensori'); return Promise.resolve({ data: [], error: null }) },
  }
  let handler
  globalThis.__randSensorTest = { createClient: (_url, key) => key === 'service-test' ? admin : client }
  globalThis.Deno = { env: { get: key => key === 'SUPABASE_SERVICE_ROLE_KEY' ? 'service-test' : 'test-value' }, serve: fn => { handler = fn } }
  let source = stripTypeScriptTypes(readFileSync(new URL('randai-assistant/index.ts', root), 'utf8'))
    .replace(/import \{ createClient \} from "npm:[^"]+";/, 'const { createClient } = globalThis.__randSensorTest;')
    .replace(/from "(\.\.\/_shared\/[^"]+)"/g, (_, relative) => `from ${JSON.stringify(new URL(relative, new URL('randai-assistant/', root)).href)}`)
  await import(`data:text/javascript;base64,${Buffer.from(source).toString('base64')}#${Math.random()}`)
  return { handler, filters }
}

test('handler reale: una domanda generica sui sensori torna sulle misure del nuovo hotel', async () => {
  const { handler, filters } = await handlerWith()
  const response = await handler(new Request('https://example.test', { method: 'POST', body: JSON.stringify({ hotel_id: 'hotelgio', query: 'Mostrami un riepilogo dei sensori di questa struttura' }) }))
  const out = await response.json()
  assert.equal(response.status, 200)
  assert.equal(out.source, 'live_sensor_context')
  assert.equal(out.sensorSummary.total, 1)
  assert.equal(out.sensors[0].temperature, 22)
  assert.equal(out.procedure, null)
  assert.ok(filters.some(([table, key, value]) => table === 'sensors' && key === 'hotel_id' && value === 'hotelgio'))
})

test('handler reale: il permesso sensori è richiesto anche agli iscritti alla struttura', async () => {
  const { handler, filters } = await handlerWith({ allowed: false })
  const response = await handler(new Request('https://example.test', { method: 'POST', body: JSON.stringify({ hotel_id: 'hotelgio', query: 'Sensori' }) }))
  assert.equal(response.status, 403)
  assert.equal((await response.json()).error, 'forbidden')
  assert.equal(filters.length, 0)
})

test('handler reale: errore dati esplicito, non una procedura fuori tema', async () => {
  const { handler } = await handlerWith({ readError: new Error('test data unavailable') })
  const response = await handler(new Request('https://example.test', { method: 'POST', body: JSON.stringify({ hotel_id: 'hotelgio', query: 'Sensori' }) }))
  assert.equal(response.status, 500)
  assert.equal((await response.json()).error, 'randai_unavailable')
})

test('diagnostica HVAC: stesso device_key in due hotel non mescola le misure', async () => {
  const { handler } = await handlerWith({ hvac: true })
  const response = await handler(new Request('https://example.test', { method: 'POST', body: JSON.stringify({ hotel_id: 'hotelgio', query: 'Fan coil Wine camera 212: temperatura?' }) }))
  assert.equal(response.status, 200)
  const out = await response.json()
  assert.equal(out.hvacDiagnostic.temperatures[0].temperature, 22)
})
