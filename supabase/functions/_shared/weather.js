// Meteo operativo (puro: si prova senza rete). Stesse soglie, stessi testi e stessa finestra
// del vecchio worker `weather-alert-worker` di MultiHotel (v10): massimi di raffiche, vento e
// pioggia nelle ore da 30 minuti fa a +2 ore, dalla risposta oraria di Open-Meteo.

// Coordinate delle strutture: la tabella `randapp.hotels` non le conserva, quindi stanno qui
// (id struttura → latitudine/longitudine), con gli stessi valori del vecchio worker.
export const WEATHER_HOTELS = {
  hotelgio: { latitude: 43.112685, longitude: 12.37818 },
  chocohotel: { latitude: 43.09932, longitude: 12.38469 },
  brigantino: { latitude: 43.46171, longitude: 13.62708 },
};

export const GUST_DANGER_KMH = 55; // raffiche: da qui è pericolo
export const GUST_WARNING_KMH = 40; // raffiche: da qui è attenzione
export const RAIN_PROBABILITY_MIN = 60; // probabilità di pioggia (%) che fa scattare l'azione
export const RAIN_AMOUNT_MIN_MM = 0.4; // pioggia (mm) che fa scattare l'azione anche da sola

const maxOf = (values) => values.reduce((best, value) => Math.max(best, Number(value) || 0), 0);

// Valuta la risposta Open-Meteo come il vecchio worker. Le soglie si applicano ai valori
// grezzi; l'arrotondamento è solo per la visualizzazione nel testo dell'avviso.
export function evaluateWeather(payload, nowMs = Date.now()) {
  const h = payload?.hourly || {};
  const idx = (h.time || [])
    .map((time, index) => ({ index, time: new Date(time).getTime() }))
    .filter((x) => x.time >= nowMs - 30 * 60 * 1000 && x.time <= nowMs + 2 * 60 * 60 * 1000)
    .map((x) => x.index);
  const pick = (key) => idx.map((i) => Number(h[key]?.[i]) || 0);
  const gust = maxOf(pick('wind_gusts_10m'));
  const wind = maxOf(pick('wind_speed_10m'));
  const rainProbability = maxOf(pick('precipitation_probability'));
  const rainAmount = maxOf(pick('precipitation'));
  let level = 'ok';
  const actions = [];
  if (gust >= GUST_DANGER_KMH) { level = 'danger'; actions.push('Chiudere subito gli ombrelloni'); }
  else if (gust >= GUST_WARNING_KMH) { level = 'warning'; actions.push('Controllare e chiudere gli ombrelloni'); }
  if (rainProbability >= RAIN_PROBABILITY_MIN || rainAmount >= RAIN_AMOUNT_MIN_MM) {
    if (level === 'ok') level = 'warning';
    actions.push('Sospendere irrigazione');
  }
  return {
    level,
    gust: Math.round(gust),
    wind: Math.round(wind),
    rainProbability: Math.round(rainProbability),
    rainAmount: Math.round(rainAmount * 10) / 10,
    actions,
    message: actions.length ? actions.join(' · ') : 'Nessuna azione richiesta',
    signature: `${level}:${actions.join('|')}`,
  };
}

// Titolo e testo dell'avviso: gli stessi del vecchio messaggio ntfy («METEO OPERATIVO · …»).
export const weatherTitle = (hotelName) => `METEO OPERATIVO · ${hotelName}`;
export const weatherBody = (result) => `${result.message} · Raffiche ${result.gust} km/h · Pioggia ${result.rainProbability}%`;

// Antiripetizione del vecchio worker: si avvisa solo se il livello è azionabile e la firma
// (livello + azioni) è cambiata rispetto all'ultimo controllo. L'escalation da attenzione a
// pericolo cambia comunque la firma, perché il livello ne fa parte.
export function shouldNotifyWeather(previous, result) {
  if (!result || result.level === 'ok') return false;
  const changed = !previous || previous.signature !== result.signature;
  const escalated = previous?.level === 'warning' && result.level === 'danger';
  return changed || escalated;
}
