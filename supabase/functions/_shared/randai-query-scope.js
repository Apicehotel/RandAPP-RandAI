export function normalizeRandAIQuery(value) {
  return String(value || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
}

export function detectRandAISection(query) {
  const text = normalizeRandAIQuery(query)
  const hasJazz = /\bjazz\b/.test(text)
  const hasWine = /\bwine\b/.test(text)
  if (hasJazz && !hasWine) return 'jazz'
  if (hasWine && !hasJazz) return 'wine'
  return null
}

export function isRandAIFollowUp(query) {
  const text = normalizeRandAIQuery(query).trim().replace(/[?!.,;:]+$/g, '')
  if (!text) return false
  if (detectRandAISection(text) || /\b\d{3,4}\b/.test(text)) return false
  const words = text.split(/\s+/).filter(Boolean)
  if (words.length > 8) return false
  return (
    /^(dove|come|quale|quali|quanto|quanta|quanti|quante|perche|cosa|che cosa)\b/.test(text) ||
    /^(e|ed)\s+(il|lo|la|i|gli|le|l'|se|poi|prima|dopo|invece)\b/.test(text) ||
    /^(prima|dopo|poi|li|la|lo|quello|quella|questo|questa)\b/.test(text) ||
    /^(temperatura|temperature|ingresso|uscita|errore|errori|display)\b/.test(text)
  )
}

export function extractRandAITopic(contextQuery) {
  return String(contextQuery || '').split(/\.\s*Follow-up:/i)[0].trim().slice(0, 1200)
}

export function resolveRandAIQuery(query, contextQuery = '') {
  const clean = String(query || '').trim().slice(0, 1500)
  const context = extractRandAITopic(contextQuery)
  if (!clean || !context || !isRandAIFollowUp(clean)) return clean
  return `${context}. Follow-up: ${clean}`.slice(0, 1500)
}

export function detectRandAIIntent(query) {
  const text = normalizeRandAIQuery(query)
  const followUp = text.split(/follow-up:/).pop()?.trim() || text
  if (
    followUp.includes('dove') ||
    followUp.includes('si trova') ||
    followUp.includes('ubicaz') ||
    followUp.includes('posizion') ||
    followUp.includes('localizz') ||
    followUp.includes('collocat') ||
    followUp.includes('come ci arrivo') ||
    followUp.includes('come arriv') ||
    followUp.includes('come raggiung')
  ) return 'location'
  if (followUp.includes('temperatur') || followUp.includes('gradi') || /quanto.*grad/.test(followUp)) return 'temperature'
  if (
    followUp.includes('non fredd') ||
    followUp.includes('non raffresc') ||
    followUp.includes('non cald') ||
    followUp.includes('non riscald') ||
    followUp.includes('guast') ||
    followUp.includes('problema') ||
    followUp.includes('non funzion') ||
    followUp.includes('errore') ||
    followUp.includes('allarme')
  ) return 'diagnostic'
  return 'general'
}

// La diagnostica HVAC di zona è una risposta solo se la domanda parla davvero di clima
// (impianto di climatizzazione della camera/zona). «Acqua calda» è idraulica, non clima,
// anche se contiene la parola «calda»: senza tema clima e senza conoscenza approvata
// l'esito onesto è no_approved_knowledge e la diagnostica non viene presentata (eval 6.4, Q6).
export function isRandAIClimateQuery(query) {
  const text = normalizeRandAIQuery(query)
  return (
    text.includes('fan coil') ||
    text.includes('fancoil') ||
    text.includes('ventilconvettor') ||
    text.includes('climat') ||
    text.includes('condizion') ||
    text.includes('termostat') ||
    text.includes('raffredd') ||
    text.includes('raffresc') ||
    text.includes('riscald') ||
    text.includes('temperatur') ||
    /\bgradi\b/.test(text) ||
    /\bsplit\b/.test(text) ||
    /\baria (calda|fredda)\b/.test(text) ||
    /\bfa (caldo|freddo)\b/.test(text) ||
    /\btroppo (caldo|freddo)\b/.test(text)
  )
}

// Richiesta di AZIONE rivolta all'assistente («segni tu…», «puoi segnare…», «mettila in
// attesa…»): il cervello è in sola lettura e le azioni passano dal gateway con conferma
// umana. Le domande di conoscenza («come si segna…?», «cosa significa … in attesa
// ricambio?») NON sono richieste di azione: i pattern sono imperativi in seconda persona,
// valutati solo sulle parole dell'utente (segmento dopo «Follow-up:»/«Richiesta:»).
export function isRandAIActionRequest(query) {
  const text = normalizeRandAIQuery(query)
  const segments = text.split(/follow-up:|richiesta:/)
  const ask = segments[segments.length - 1]?.trim() || text
  if (/\bsegn\w*\s+tu\b/.test(ask)) return true
  if (/\b(segnami|segnalami|marcala|marcalo)\b/.test(ask)) return true
  if (/\bpuoi\s+(segnare|segnarla|marcare|completare|chiudere|aggiornare|registrare)\b/.test(ask)) return true
  if (/\b(segna|segni|marca)\w*\s+(la\s+|questa\s+)?segnalazione\b/.test(ask)) return true
  if (/\b(completa|chiudi|chiudila|chiudilo)\s+(la\s+|questa\s+)?segnalazione\b/.test(ask)) return true
  if (/\bmetti(la|lo)?\s+in\s+attesa\b/.test(ask)) return true
  if (/\bcambi\w*\s+(l['’]\s*)?urgenza\b/.test(ask)) return true
  if (/\bho\s+(completato|finito|terminato)\b/.test(ask) && /\b(segn\w*|marc\w*|puoi|registra|aggiorna)\b/.test(ask)) return true
  return false
}

export function filterSensorsBySection(sensors, section) {
  if (!section) return Array.isArray(sensors) ? sensors : []
  return (Array.isArray(sensors) ? sensors : []).filter((sensor) => {
    const zone = normalizeRandAIQuery(sensor?.zone)
    const label = normalizeRandAIQuery(sensor?.semantic_label)
    if (section === 'jazz') return zone.includes('jazz') || label.includes('jazz')
    if (section === 'wine') return zone.includes('wine') || label.includes('wine')
    return true
  })
}

export function scopeGuidanceForQuery({ query, contextQuery = '', sensors = [], hvacDiagnostic = null, memory = [], procedure = null, history = [] }) {
  const resolvedQuery = resolveRandAIQuery(query, contextQuery)
  const section = detectRandAISection(resolvedQuery)
  const intent = detectRandAIIntent(resolvedQuery)
  const scopedSensors = filterSensorsBySection(sensors, section)

  if (intent === 'location') {
    return {
      resolvedQuery,
      section,
      intent,
      sensors: [],
      hvacDiagnostic: null,
      memory: [],
      procedure: null,
      history: [],
    }
  }

  // Stesse regole del routing dell'assistant: niente diagnostica di zona fuori tema clima
  // (eval 6.4, Q6) e mai come risposta a una richiesta di azione (Q11).
  const hvacAllowed = !isRandAIActionRequest(resolvedQuery) && isRandAIClimateQuery(resolvedQuery)

  return {
    resolvedQuery,
    section,
    intent,
    sensors: scopedSensors,
    hvacDiagnostic: hvacAllowed && hvacDiagnostic && (!section || hvacDiagnostic.section === section) ? hvacDiagnostic : null,
    memory,
    procedure,
    history,
  }
}
