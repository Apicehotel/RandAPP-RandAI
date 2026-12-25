import { isStale, sensorState } from './sensor-rules.js'
import { detectRandAISection, filterSensorsBySection, normalizeRandAIQuery } from './randai-query-scope.js'

export function isRandAISensorOverviewQuery(query) {
  const text = normalizeRandAIQuery(query)
  if (!/\b(sensor\w*|sond\w*|interruttor\w*|relay)\b/.test(text)) return false
  // La presenza di una sonda in una domanda tecnica non la trasforma in un elenco.
  if (/cosa controll|come controll|perche|non part|non funzion|guast|problema|ripar|si blocc|sostitu/.test(text)) return false
  return /riepilog|elenc|lista|stato|lettur|quali|quant|mostr|aggiornat|online|offline|segnan|temperatur|valor|raggiungibil/.test(text) || text.trim().split(/\s+/).length <= 5
}

export function sensorContextForQuery(rows, settings, hotelId, query, now = Date.now()) {
  const text = normalizeRandAIQuery(query)
  const hasRelay = /\b(interruttor\w*|relay)\b/.test(text)
  const hasTemperature = /\b(temperatur\w*|sond\w*|clima\w*|condizion\w*|gradi)\b/.test(text)
  const relayOnly = hasRelay && !hasTemperature && !/\bsensor\w*\b/.test(text)
  const temperatureOnly = hasTemperature && !hasRelay
  const selected = (rows || []).filter(s => s.hotel_id === hotelId && s.active !== false)
    .filter(s => relayOnly ? s.kind === 'relay' : !temperatureOnly || s.kind === 'temperatura')
    .map(s => ({
      device_id: s.device_key, name: s.name, semantic_label: s.name, zone: s.name,
      kind: s.kind, temperature: s.temperature, humidity: s.humidity,
      switch_state: s.switch_state, online: s.online === true,
      stale: isStale(s, now), alert: sensorState(s, now, settings) === 'allerta',
      updated_at: s.last_seen || null,
      missing: s.kind === 'relay' ? !['on', 'off', 'mixed'].includes(s.switch_state) : s.temperature === null || s.temperature === undefined,
      unit: '°C',
    }))
  const scoped = filterSensorsBySection(selected, detectRandAISection(query))
  const outdated = s => !s.online || s.stale || s.missing
  const onlyOutdated = /non aggiornat|mai aggiornat|offline|non raggiungibil|dat[io] vecchi|senza lettur/.test(text)
  const onlyAlerts = !onlyOutdated && /\b(allert\w*|allarm\w*)\b/.test(text)
  return {
    allowed: true,
    sensorSummary: { total: scoped.length, current: scoped.filter(s => !outdated(s)).length, outdated: scoped.filter(outdated).length, alert: scoped.filter(s => s.alert).length, filtered: onlyOutdated ? 'outdated' : onlyAlerts ? 'alert' : null },
    sensors: onlyOutdated ? scoped.filter(outdated) : onlyAlerts ? scoped.filter(s => s.alert) : scoped,
  }
}

// Client della sessione: RLS attiva anche dopo il controllo esplicito del permesso.
export async function readRandAISensors(client, hotelId, query, now = Date.now()) {
  const permission = await client.rpc('has_permission', { p_hotel: hotelId, p_permission: 'sensors.view' })
  if (permission.error) throw permission.error
  if (permission.data !== true) return { allowed: false, sensors: [] }
  const [readings, settings] = await Promise.all([
    client.from('sensors').select('hotel_id,device_key,name,kind,role,temperature,humidity,switch_state,online,alert_min,alert_max,last_seen,active').eq('hotel_id', hotelId).eq('active', true).order('name'),
    client.from('sensor_settings').select('season,winter_min,summer_max,fridge_max').eq('hotel_id', hotelId).maybeSingle(),
  ])
  if (readings.error) throw readings.error
  if (settings.error) throw settings.error
  return sensorContextForQuery(readings.data, settings.data, hotelId, query, now)
}
