import test from 'node:test'
import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { buildLoginUrl, exchangeCode, login, listThings, listThingsByIds, matchReadingsByName, refreshAccessToken, sensorPatch, signBody, switchState, toReading, toReadings } from '../supabase/functions/_shared/ewelink.js'

const NOW = new Date('2026-11-02T20:00:00Z')
const thing = (params, extra = {}) => ({ itemType: 1, itemData: { deviceid: '1000abc', name: 'Cella', online: true, params, ...extra } })

test('firma del login = HMAC-SHA256 base64 del corpo', async () => {
  const body = '{"email":"a@b.it","password":"x","countryCode":"+39"}'
  assert.equal(await signBody(body, 'segreto'), createHmac('sha256', 'segreto').update(body).digest('base64'))
})

test('relay: un canale, più canali, misto, nessuno', () => {
  assert.equal(switchState({ switch: 'on' }), 'on')
  assert.equal(switchState({ switch: 'off' }), 'off')
  assert.equal(switchState({ switches: [{ switch: 'on' }, { switch: 'on' }] }), 'on')
  assert.equal(switchState({ switches: [{ switch: 'on' }, { switch: 'off' }] }), 'mixed')
  assert.equal(switchState({}), null)
})

test('sensore temperatura: numeri anche se arrivano come testo', () => {
  const r = toReading(thing({ currentTemperature: '4.5', currentHumidity: '61', switch: 'on' }), NOW)
  assert.equal(r.device_key, '1000abc')
  assert.equal(r.temperature, 4.5)
  assert.equal(r.humidity, 61)
  assert.equal(r.online, true)
  assert.equal(r.last_seen, NOW.toISOString())
})

test('valori assenti o non validi diventano null, umidità fuori scala scartata', () => {
  const r = toReading(thing({ currentTemperature: 'abc', currentHumidity: '250' }), NOW)
  assert.equal(r.temperature, null)
  assert.equal(r.humidity, null)
  assert.equal(r.switch_state, null)
  assert.equal(toReading({ itemData: {} }, NOW), null)
  assert.equal(toReading(null, NOW), null)
  assert.equal(toReading(thing({}, { online: undefined }), NOW).online, false)
})

test('toReadings salta gli elementi senza id', () => {
  assert.equal(toReadings([thing({}), { itemData: {} }], NOW).length, 1)
})

test('sensorPatch scrive solo quello che il dispositivo ha (un relay non azzera la temperatura)', () => {
  const relay = sensorPatch(toReading(thing({ switch: 'off' }), NOW))
  assert.deepEqual(relay, { online: true, last_seen: NOW.toISOString(), switch_state: 'off' })
  const temp = sensorPatch(toReading(thing({ currentTemperature: 3, currentHumidity: 50 }), NOW))
  assert.deepEqual(Object.keys(temp).sort(), ['humidity', 'last_seen', 'online', 'temperature'])
})

const reply = (obj, status = 200) => ({ status, json: async () => obj })

test('login: firma, intestazioni e cambio regione indicato dall\'API', async () => {
  const calls = []
  const fetchImpl = async (url, opts) => {
    calls.push({ url, opts })
    return calls.length === 1 ? reply({ error: 10004, data: { region: 'as' } }) : reply({ error: 0, data: { at: 'TOKEN', region: 'as' } })
  }
  const s = await login({ appId: 'APP', appSecret: 'SEC', email: 'a@b.it', password: 'p', region: 'eu' }, fetchImpl)
  assert.deepEqual(s, { token: 'TOKEN', region: 'as' })
  assert.match(calls[0].url, /^https:\/\/eu-apia\.coolkit\.cc\/v2\/user\/login$/)
  assert.match(calls[1].url, /^https:\/\/as-apia\.coolkit\.cc\//)
  assert.equal(calls[0].opts.headers['X-CK-Appid'], 'APP')
  assert.match(calls[0].opts.headers.Authorization, /^Sign /)
})

test('login fallito: errore chiaro, senza password nel messaggio', async () => {
  await assert.rejects(
    () => login({ appId: 'A', appSecret: 'S', email: 'a@b.it', password: 'MiaPassword', region: 'eu' }, async () => reply({ error: 401 })),
    (e) => /codice 401/.test(e.message) && !/MiaPassword/.test(e.message),
  )
})

test('elenco dispositivi: sessione scaduta riconoscibile, altrimenti la lista', async () => {
  await assert.rejects(() => listThings({ token: 't', region: 'eu' }, 'A', async () => reply({}, 401)), (e) => e.code === 'expired')
  await assert.rejects(() => listThings({ token: 't', region: 'eu' }, 'A', async () => reply({ error: 401 })), (e) => e.code === 'expired')
  const list = await listThings({ token: 't', region: 'eu' }, 'A', async () => reply({ error: 0, data: { thingList: [thing({})], total: 1 } }))
  assert.equal(list.length, 1)
})

test('elenco dispositivi: paginazione oltre i 30 (beginIndex = index dell\'ultimo)', async () => {
  const page1 = Array.from({ length: 30 }, (_, i) => ({
    index: i + 1,
    itemType: 1,
    itemData: { deviceid: `d${i}`, name: `S${i}`, online: true, params: {} },
  }))
  const page2 = Array.from({ length: 15 }, (_, i) => ({
    index: 31 + i,
    itemType: 1,
    itemData: { deviceid: `d${30 + i}`, name: `S${30 + i}`, online: true, params: {} },
  }))
  const urls = []
  const fetchImpl = async (url) => {
    urls.push(url)
    const u = new URL(url)
    assert.equal(u.searchParams.get('num'), '30')
    const begin = Number(u.searchParams.get('beginIndex'))
    if (begin === -9999999) return reply({ error: 0, data: { thingList: page1, total: 45 } })
    if (begin === 30) return reply({ error: 0, data: { thingList: page2, total: 45 } })
    throw new Error(`beginIndex inatteso: ${begin}`)
  }
  const list = await listThings({ token: 't', region: 'eu' }, 'APP', fetchImpl)
  assert.equal(list.length, 45)
  assert.equal(urls.length, 2)
  assert.match(urls[0], /beginIndex=-9999999/)
  assert.match(urls[1], /beginIndex=30/)
  assert.equal(list[0].itemData.deviceid, 'd0')
  assert.equal(list[44].itemData.deviceid, 'd44')
})

test('recupero per id: POST a lotti di 10, poi itemType 2 se ancora assenti', async () => {
  const calls = []
  const fetchImpl = async (url, opts = {}) => {
    calls.push({ url, method: opts.method || 'GET', body: opts.body ? JSON.parse(opts.body) : null })
    assert.equal(opts.method, 'POST')
    const ids = (calls[calls.length - 1].body.thingList || []).map((t) => t.id)
    const type = calls[calls.length - 1].body.thingList[0].itemType
    // Prima passata (tipo 1): restituisce solo i primi 2; seconda (tipo 2): il terzo.
    if (type === 1) {
      return reply({
        error: 0,
        data: {
          thingList: ids.slice(0, 2).map((id) => ({ itemType: 1, itemData: { deviceid: id, name: id, online: true, params: {} } })),
        },
      })
    }
    return reply({
      error: 0,
      data: {
        thingList: ids.map((id) => ({ itemType: 2, itemData: { deviceid: id, name: id, online: true, params: { currentTemperature: 12 } } })),
      },
    })
  }
  const ids = Array.from({ length: 12 }, (_, i) => `id${i}`)
  const list = await listThingsByIds({ token: 't', region: 'eu' }, 'APP', ids, fetchImpl)
  // 10 + 2 tip1, poi i mancanti tip2: id2..id9 dalla prima batch tip2 + id10,id11 dalla seconda tip1 già parziale…
  // Batch1 tip1 (id0-9): torna id0,id1 → mancano id2-9
  // Batch2 tip1 (id10-11): torna id10 → manca id11 (slice 0,2 di 2 elementi = entrambi? ids.slice(0,2) of [id10,id11] = both)
  // Wait: for batch of 2, slice(0,2) returns both. So tip1 returns all from batch2.
  // still after tip1: id2..id9 (8 ids)
  // tip2 batches: id2-9 → all returned
  assert.equal(list.length, 12)
  assert.ok(calls.length >= 3)
  assert.equal(calls[0].body.thingList.length, 10)
  assert.equal(calls[0].body.thingList[0].itemType, 1)
  assert.ok(calls.some((c) => c.body.thingList[0].itemType === 2))
})

test('OAuth: URL di autorizzazione sulla pagina ufficiale, firmata con "<appId>_<seq>"', async () => {
  const url = await buildLoginUrl(
    { appId: 'APP', appSecret: 'SEC' },
    { redirectUrl: 'https://x.example/functions/v1/ewelink-oauth-callback', state: 'randapp', seq: 1700000000000, nonce: 'abcd1234' },
  )
  const u = new URL(url)
  assert.equal(`${u.origin}${u.pathname}`, 'https://c2ccdn.coolkit.cc/oauth/index.html')
  assert.equal(u.searchParams.get('clientId'), 'APP')
  assert.equal(u.searchParams.get('redirectUrl'), 'https://x.example/functions/v1/ewelink-oauth-callback')
  assert.equal(u.searchParams.get('grantType'), 'authorization_code')
  assert.equal(u.searchParams.get('state'), 'randapp')
  assert.equal(u.searchParams.get('seq'), '1700000000000')
  // La libreria ufficiale concatena i parametri grezzi (niente codifica): la firma base64
  // va letta dalla stringa grezza, perché URLSearchParams tradurrebbe '+' in spazio.
  const rawAuth = url.split('&authorization=')[1]
  assert.equal(rawAuth, createHmac('sha256', 'SEC').update('APP_1700000000000').digest('base64'))
})

test('OAuth: scambio code firmato, token dalla risposta, nessun segreto negli errori', async () => {
  const calls = []
  const fetchImpl = async (url, opts) => {
    calls.push({ url, opts })
    // Forma documentata dell'interfaccia oauth/token (doc. ufficiale OAuth2.0 e libreria
    // ufficiale): data.accessToken / data.refreshToken — NON at/rt come login e rinnovo.
    // Col mock at/rt il test vecchio passava mentre dal vivo lo scambio riuscito (error 0)
    // veniva scartato: è il difetto corretto il 2026-12-23.
    return reply({ error: 0, data: { accessToken: 'AT', refreshToken: 'RT', region: 'eu', user: { apikey: 'U1' } } })
  }
  const t = await exchangeCode({ appId: 'APP', appSecret: 'SEC' }, { code: 'CODE', redirectUrl: 'https://x.example/cb', region: 'eu' }, fetchImpl)
  assert.deepEqual(t, { accessToken: 'AT', refreshToken: 'RT', region: 'eu' })
  assert.equal(calls[0].url, 'https://eu-apia.coolkit.cc/v2/user/oauth/token')
  assert.equal(calls[0].opts.headers['X-CK-Appid'], 'APP')
  assert.equal(calls[0].opts.headers.Authorization, `Sign ${createHmac('sha256', 'SEC').update(calls[0].opts.body).digest('base64')}`)
  assert.deepEqual(JSON.parse(calls[0].opts.body), { redirectUrl: 'https://x.example/cb', code: 'CODE', grantType: 'authorization_code' })
  await assert.rejects(
    () => exchangeCode({ appId: 'A', appSecret: 'S' }, { code: 'C', redirectUrl: 'r', region: 'eu' }, async () => reply({ error: 407 })),
    (e) => /codice 407/.test(e.message) && !/AT|RT/.test(e.message),
  )
})

test('OAuth: scambio code con error 0 ma nessun campo token -> errore dichiarato (regressione dal vivo 2026-12-23)', async () => {
  // Dal vivo la callback ha ricevuto error 0 senza data.at e ha scartato i token veri
  // (accessToken/refreshToken). Se un domani la risposta non portasse NESSUNA delle due
  // forme, l'errore deve restare esplicito e includere il msg dell'interfaccia.
  await assert.rejects(
    () => exchangeCode({ appId: 'A', appSecret: 'S' }, { code: 'C', redirectUrl: 'r', region: 'eu' }, async () => reply({ error: 0, msg: 'ok', data: {} })),
    (e) => /codice 0/.test(e.message),
  )
  await assert.rejects(
    () => exchangeCode({ appId: 'A', appSecret: 'S' }, { code: 'C', redirectUrl: 'r', region: 'eu' }, async () => reply({ error: 405, msg: 'code expired' })),
    (e) => /codice 405/.test(e.message) && /code expired/.test(e.message),
  )
})

test('OAuth: rinnovo col refresh token su /v2/user/refresh', async () => {
  const calls = []
  const t = await refreshAccessToken({ appId: 'APP', appSecret: 'SEC' }, { refreshToken: 'RT0', region: 'us' }, async (url, opts) => {
    calls.push({ url, opts })
    // Forma documentata del rinnovo (doc. User Management): data.at / data.rt.
    return reply({ error: 0, data: { at: 'AT1', rt: 'RT1' } })
  })
  assert.equal(calls[0].url, 'https://us-apia.coolkit.cc/v2/user/refresh')
  assert.deepEqual(JSON.parse(calls[0].opts.body), { rt: 'RT0' })
  assert.deepEqual(t, { accessToken: 'AT1', refreshToken: 'RT1', region: 'us' })
})

const sensor = (device_key, name, hotel_id = 'hotelgio') => ({ id: `id-${device_key}`, hotel_id, device_key, name })
const reading = (device_key, name) => ({ device_key, name, temperature: 5, humidity: 50, switch_state: null, online: true, last_seen: NOW.toISOString() })

test('abbinamento per nome: stesso nome e id nuovo -> rekey sulla riga esistente', () => {
  const m = matchReadingsByName([sensor('old1', 'Cella frigo')], [reading('new9', 'Cella frigo')])
  assert.equal(m.pairs.length, 1)
  assert.equal(m.pairs[0].via, 'name')
  assert.equal(m.pairs[0].rekey, 'new9')
  assert.equal(m.unmatched.length, 0)
  assert.equal(m.missing.length, 0)
})

test('abbinamento per nome: normalizza spazi e maiuscole; id uguale -> nessun rekey', () => {
  const m = matchReadingsByName([sensor('a1', 'Sonda  Cantina')], [reading('a1', 'sonda cantina')])
  assert.equal(m.pairs.length, 1)
  assert.equal(m.pairs[0].rekey, null)
})

test('abbinamento: nome non visto = missing (non errore), lettura senza sensore = unmatched', () => {
  const m = matchReadingsByName(
    [sensor('a1', 'Cella'), sensor('a2', 'Sparito')],
    [reading('a1', 'Cella'), reading('zz', 'Sconosciuto')],
  )
  assert.equal(m.pairs.length, 1)
  assert.deepEqual(m.missing.map((s) => s.name), ['Sparito'])
  assert.deepEqual(m.unmatched.map((r) => r.name), ['Sconosciuto'])
})

test('abbinamento: nome ambiguo in anagrafica -> ripiego per id, mai a caso', () => {
  const known = [sensor('a1', 'Sonda', 'hotelgio'), sensor('a2', 'Sonda', 'chocohotel')]
  const m = matchReadingsByName(known, [reading('a2', 'Sonda')])
  assert.equal(m.pairs.length, 1)
  assert.equal(m.pairs[0].sensor.device_key, 'a2')
  assert.equal(m.pairs[0].via, 'id')
  const m2 = matchReadingsByName(known, [reading('a9', 'Sonda')])
  assert.equal(m2.pairs.length, 0)
  assert.equal(m2.unmatched.length, 1)
})

test('la funzione sync protegge la chiamata e non scrive in modalità prova', () => {
  const src = readFileSync(new URL('../supabase/functions/ewelink-sync/index.ts', import.meta.url), 'utf8')
  assert.match(src, /x-sync-secret/)
  assert.match(src, /sameSecret\(/)
  assert.match(src, /if \(!dry/)
  assert.doesNotMatch(src, /console\.(log|error)\([^)]*(password|secret|token)/i)
})

import { missingSensors, syncHealth, agoText } from '../src/lib/sensors.js'

// L'account eWeLink è condiviso e SOLO LETTURA: il codice non deve mai poter comandare un dispositivo.
test('eWeLink: solo lettura (login + elenco/recupero dispositivi, nessun comando)', () => {
  const src = ['supabase/functions/_shared/ewelink.js', 'supabase/functions/ewelink-sync/index.ts'].map((f) => readFileSync(f, 'utf8')).join('\n')
  const paths = [...src.matchAll(/\/v2\/[A-Za-z0-9/_-]+/g)].map((m) => m[0])
  assert.deepEqual([...new Set(paths)].sort(), ['/v2/device/thing', '/v2/user/login', '/v2/user/oauth/token', '/v2/user/refresh'])
  // POST: login + recupero specificato (GET elenco). Niente /status di comando né switch on/off.
  assert.ok(!/\/v2\/device\/thing\/status/.test(src))
  assert.ok(!/(control|switch)['"`]?\s*:\s*['"]on['"]/.test(src.replace(/switch_state|\.switch\b/g, '')))
  assert.match(src, /listThingsByIds/)
})

test('eWeLink: la funzione non usa la chiave service_role via API', () => {
  const fn = readFileSync('supabase/functions/ewelink-sync/index.ts', 'utf8')
  assert.ok(!/createClient\(|Deno\.env\.get\(["']SUPABASE_SERVICE_ROLE_KEY/.test(fn))
  assert.ok(/SUPABASE_DB_URL/.test(fn))
})

test('sensori mancanti e sincronizzazione ferma', () => {
  const now = new Date('2026-11-04T10:00:00Z').getTime()
  const at = (h) => new Date(now - h * 3600000).toISOString()
  const list = [
    { id: 'a', last_seen: at(0.2) }, { id: 'b', last_seen: at(30) },
    { id: 'c', last_seen: at(2000) }, { id: 'd', last_seen: null }, { id: 'e', last_seen: at(50), active: false },
  ]
  assert.deepEqual(missingSensors(list, now).map((s) => s.id), ['d', 'c', 'b'])
  assert.equal(syncHealth(list, now).stopped, false)
  assert.equal(syncHealth([{ last_seen: at(3) }], now).stopped, true)
  assert.deepEqual(syncHealth([], now), { stopped: false, minutes: null })
  assert.equal(agoText(at(5), now), '5 ore fa')
  assert.equal(agoText(at(100), now), '4 giorni fa')
})
