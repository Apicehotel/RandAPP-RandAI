// Regole condivise tra schermata Sensori e RandAI: stessa freschezza e stesse soglie.
export const STALE_MINUTES = 30
export const DEFAULT_SETTINGS = { season: 'inverno', winter_min: 20, summer_max: 18, fridge_max: 0 }
const has = (v) => v !== null && v !== undefined && v !== ''

export function isStale(sensor, now = Date.now()) {
  const seen = sensor.last_seen ? new Date(sensor.last_seen).getTime() : NaN
  return !Number.isFinite(seen) || now - seen > STALE_MINUTES * 60 * 1000
}

export function thresholdsFor(sensor, settings = DEFAULT_SETTINGS) {
  const cfg = { ...DEFAULT_SETTINGS, ...(settings || {}) }
  if (sensor.role === 'motore') {
    return cfg.season === 'estate' ? { min: null, max: Number(cfg.summer_max) } : { min: Number(cfg.winter_min), max: null }
  }
  if (sensor.role === 'frigo') return { min: null, max: Number(cfg.fridge_max) }
  return { min: has(sensor.alert_min) ? Number(sensor.alert_min) : null, max: has(sensor.alert_max) ? Number(sensor.alert_max) : null }
}

export function sensorState(sensor, now = Date.now(), settings = DEFAULT_SETTINGS) {
  if (!sensor.online || isStale(sensor, now)) return 'offline'
  if (sensor.kind === 'temperatura' && has(sensor.temperature)) {
    const t = Number(sensor.temperature)
    const { min, max } = thresholdsFor(sensor, settings)
    if (max !== null && t > max) return 'allerta'
    if (min !== null && t < min) return 'allerta'
  }
  return 'ok'
}
