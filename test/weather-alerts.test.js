import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import {
  WEATHER_HOTELS, evaluateWeather, shouldNotifyWeather, weatherBody, weatherTitle,
} from '../supabase/functions/_shared/weather.js'

// Costruisce una risposta Open-Meteo con ore da -1 h a +3 h rispetto a `nowMs`;
// `per` mappa chiave → funzione dell'indice orario (0 = ora -1, 1 = ora corrente, ...).
const NOW = Date.parse('2026-12-22T10:00:00.000Z')
function payload(per = {}) {
  const keys = ['wind_gusts_10m', 'wind_speed_10m', 'precipitation_probability', 'precipitation']
  const hourly = { time: [] }
  for (const k of keys) hourly[k] = []
  for (let i = 0; i < 5; i++) {
    hourly.time.push(new Date(NOW - 3600_000 + i * 3600_000).toISOString())
    for (const k of keys) hourly[k].push(per[k] ? per[k](i) : 0)
  }
  return { hourly }
}
const at = (idx, value) => (i) => (i === idx ? value : 0)

test('coordinate: le tre strutture del vecchio worker, stessi valori', () => {
  assert.deepEqual(WEATHER_HOTELS, {
    hotelgio: { latitude: 43.112685, longitude: 12.37818 },
    chocohotel: { latitude: 43.09932, longitude: 12.38469 },
    brigantino: { latitude: 43.46171, longitude: 13.62708 },
  })
})

test('calma: livello ok e nessuna azione', () => {
  const r = evaluateWeather(payload(), NOW)
  assert.equal(r.level, 'ok')
  assert.deepEqual(r.actions, [])
  assert.equal(r.message, 'Nessuna azione richiesta')
  assert.equal(r.signature, 'ok:')
})

test('raffiche: a 55 scatta il pericolo, a 40 l\u2019attenzione, sotto resta ok', () => {
  const danger = evaluateWeather(payload({ wind_gusts_10m: at(1, 55) }), NOW)
  assert.equal(danger.level, 'danger')
  assert.deepEqual(danger.actions, ['Chiudere subito gli ombrelloni'])
  const warning = evaluateWeather(payload({ wind_gusts_10m: at(2, 40) }), NOW)
  assert.equal(warning.level, 'warning')
  assert.deepEqual(warning.actions, ['Controllare e chiudere gli ombrelloni'])
  assert.equal(evaluateWeather(payload({ wind_gusts_10m: at(1, 39) }), NOW).level, 'ok')
})

test('soglie sui valori grezzi: 54,6 è attenzione anche se il testo mostra 55', () => {
  const r = evaluateWeather(payload({ wind_gusts_10m: at(1, 54.6) }), NOW)
  assert.equal(r.level, 'warning')
  assert.equal(r.gust, 55)
})

test('pioggia: probabilità 60 o 0,4 mm fanno sospendere l\u2019irrigazione (almeno attenzione)', () => {
  const byProb = evaluateWeather(payload({ precipitation_probability: at(1, 60) }), NOW)
  assert.equal(byProb.level, 'warning')
  assert.deepEqual(byProb.actions, ['Sospendere irrigazione'])
  const byAmount = evaluateWeather(payload({ precipitation: at(3, 0.4) }), NOW)
  assert.equal(byAmount.level, 'warning')
  assert.deepEqual(byAmount.actions, ['Sospendere irrigazione'])
  assert.equal(evaluateWeather(payload({ precipitation_probability: at(1, 59), precipitation: at(1, 0.3) }), NOW).level, 'ok')
})

test('vento e pioggia insieme: livello pericolo e le due azioni in fila', () => {
  const r = evaluateWeather(payload({ wind_gusts_10m: at(1, 70), precipitation_probability: at(2, 80) }), NOW)
  assert.equal(r.level, 'danger')
  assert.deepEqual(r.actions, ['Chiudere subito gli ombrelloni', 'Sospendere irrigazione'])
  assert.equal(r.signature, 'danger:Chiudere subito gli ombrelloni|Sospendere irrigazione')
})

test('finestra: contano solo le ore da -30 minuti a +2 ore', () => {
  // indice 0 = un'ora fa (fuori), indice 4 = +3 ore (fuori), indice 3 = +2 ore (dentro, al limite)
  assert.equal(evaluateWeather(payload({ wind_gusts_10m: at(0, 90) }), NOW).level, 'ok')
  assert.equal(evaluateWeather(payload({ wind_gusts_10m: at(4, 90) }), NOW).level, 'ok')
  assert.equal(evaluateWeather(payload({ wind_gusts_10m: at(3, 90) }), NOW).level, 'danger')
})

test('testo avviso: titolo e corpo come il vecchio messaggio ntfy', () => {
  const r = evaluateWeather(payload({ wind_gusts_10m: at(1, 62), precipitation_probability: at(1, 75) }), NOW)
  assert.equal(weatherTitle('Hotel Giò'), 'METEO OPERATIVO · Hotel Giò')
  assert.equal(weatherBody(r), 'Chiudere subito gli ombrelloni · Sospendere irrigazione · Raffiche 62 km/h · Pioggia 75%')
})

test('antiripetizione: stessa firma non si ripete, firma nuova o escalation sì', () => {
  const warning = evaluateWeather(payload({ wind_gusts_10m: at(1, 45) }), NOW)
  const danger = evaluateWeather(payload({ wind_gusts_10m: at(1, 60) }), NOW)
  const ok = evaluateWeather(payload(), NOW)
  assert.equal(shouldNotifyWeather(null, warning), true)
  assert.equal(shouldNotifyWeather({ level: 'warning', signature: warning.signature }, warning), false)
  assert.equal(shouldNotifyWeather({ level: 'warning', signature: warning.signature }, danger), true)
  assert.equal(shouldNotifyWeather(null, ok), false)
  assert.equal(shouldNotifyWeather({ level: 'danger', signature: danger.signature }, ok), false)
})

test('funzione: consegna via randapp.notify, stato in notification_state, niente ntfy diretto', () => {
  const src = readFileSync(new URL('../supabase/functions/weather-alerts/index.ts', import.meta.url), 'utf8')
  assert.match(src, /x-sync-secret/)
  assert.match(src, /NOTIFY_SYNC_SECRET/)
  assert.match(src, /randapp\.notify\(/)
  assert.match(src, /'weather_alert'/)
  assert.match(src, /array\['manutentore'\]/)
  assert.match(src, /randapp\.notification_state/)
  assert.match(src, /api\.open-meteo\.com/)
  assert.doesNotMatch(src, /ntfy\.sh/) // la consegna ntfy la fa notify-dispatch, non questa funzione
  assert.doesNotMatch(src, /weather_alert_cron_secret/) // si riusa il segreto dei worker, non uno nuovo
  assert.doesNotMatch(src, /public\.weather_alert_state/) // la vecchia tabella non esiste nel nuovo schema
})

test('config: la funzione è dichiarata con verify_jwt=false (controlli nel codice, come gli altri worker)', () => {
  const toml = readFileSync(new URL('../supabase/config.toml', import.meta.url), 'utf8')
  assert.match(toml, /\[functions\.weather-alerts\]\nverify_jwt = false/)
})

test('migration 0047: aggiunge weather_alert alla lista dei tipi della 0013', () => {
  const sql = readFileSync(new URL('../supabase/migrations/0047_weather_alert_kind.sql', import.meta.url), 'utf8')
  assert.match(sql, /notifications_kind_check/)
  assert.match(sql, /'weather_alert'/)
  assert.match(sql, /'sync_stopped'/) // l'elenco completo viene riscritto, non solo il tipo nuovo
})

test('seed cron: stessa cadenza del vecchio job (ogni 2 ore, fascia diurna UTC), segnaposto al posto del segreto', () => {
  const sql = readFileSync(new URL('../supabase/seed/07_weather_cron.sql', import.meta.url), 'utf8')
  assert.match(sql, /randapp-weather-alerts/)
  assert.match(sql, /0 5,7,9,11,13,15,17,19 \* \* \*/)
  assert.match(sql, /__INSERIRE_QUI_NOTIFY_SYNC_SECRET__/)
  assert.match(sql, /weather-alerts/)
})
