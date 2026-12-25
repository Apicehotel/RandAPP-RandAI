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

// Pertinenza tematica delle procedure approvate (eval 6.4, Q6 secondo aggancio):
// il numero camera, la parola «camera» e il nome di sezione (Jazz/Wine) da soli NON
// presentano una procedura come risposta a una domanda su un altro tema («acqua calda
// 212» agganciava la procedura di riconoscimento camere). Una procedura è pertinente
// solo se la domanda condivide con lei almeno un termine tematico vero (keyword,
// categoria, area o sintomo non generici), oppure se la domanda parla SOLO di
// camera/sezione (riconoscimento/numerazione: «212 è Jazz o Wine? E la 1101?»),
// senza altri termini di contenuto che la procedura non copre. Fail-closed: nel
// dubbio la procedura non viene presentata e l'esito resta no_approved_knowledge.
const RANDAI_GENERIC_WORDS = new Set(['camera', 'camere', 'stanza', 'stanze', 'room', 'rooms', 'piano', 'piani', 'struttura', 'strutture', 'hotel', 'albergo', 'alberghi', 'gio'])
const RANDAI_SECTION_WORDS = new Set(['jazz', 'wine'])
const RANDAI_QUESTION_WORDS = new Set([
  'cosa', 'come', 'dove', 'quando', 'perche', 'quale', 'quali', 'quanto', 'quanta', 'quanti', 'quante',
  'nella', 'nelle', 'nello', 'della', 'delle', 'dello', 'sono', 'anche', 'questa', 'questo', 'quella',
  'quello', 'controllo', 'controllare', 'verifica', 'verificare', 'guardo', 'guardare', 'prima', 'dopo',
  // vocabolario di riconoscimento/numerazione: è il tema stesso della domanda Q2
  'numerazione', 'riconoscimento', 'riconosco', 'riconoscere', 'distinguo', 'distinguere',
  'sezione', 'sezioni', 'cifre', 'numero', 'numeri', 'zona', 'zone',
])

function randAIWords(value) {
  return normalizeRandAIQuery(value).split(/[^a-z0-9']+/).filter(Boolean)
}

function isWeakRandAIToken(token) {
  const words = randAIWords(token)
  return words.length > 0 && words.every((word) => /^\d+$/.test(word) || RANDAI_GENERIC_WORDS.has(word) || RANDAI_SECTION_WORDS.has(word))
}

// Termini di contenuto della domanda: tutto ciò che non è numero camera, parola
// generica, nome di sezione o parola interrogativa/di servizio.
export function randAIQueryTopicWords(query) {
  return [...new Set(randAIWords(query).filter((word) => (
    word.length > 3 &&
    !/^\d+$/.test(word) &&
    !RANDAI_GENERIC_WORDS.has(word) &&
    !RANDAI_SECTION_WORDS.has(word) &&
    !RANDAI_QUESTION_WORDS.has(word)
  )))]
}

// Punteggio di pertinenza di una procedura approvata rispetto alla domanda.
// 0 = non pertinente, non va presentata. I match deboli (numero camera, «camera»,
// Jazz/Wine) contano solo per domande di solo riconoscimento/numerazione.
export function scoreRandAIProcedure(procedure, query) {
  const text = normalizeRandAIQuery(query)
  let strongScore = 0
  const weakWords = new Set()
  const coveredWords = new Set()
  const consider = (token, points) => {
    const normalized = normalizeRandAIQuery(token).trim()
    if (!normalized || !text.includes(normalized)) return
    for (const word of randAIWords(normalized)) coveredWords.add(word)
    // i match deboli contano per parole distinte coperte (212+Wine batte solo Wine)
    if (isWeakRandAIToken(normalized)) for (const word of randAIWords(normalized)) weakWords.add(word)
    else strongScore += points
  }
  for (const keyword of procedure?.keywords || []) {
    consider(keyword, normalizeRandAIQuery(keyword).includes(' ') ? 3 : 2)
  }
  for (const field of [procedure?.category, procedure?.area, procedure?.symptom]) consider(field, 3)
  if (strongScore > 0) return strongScore + weakWords.size
  if (weakWords.size === 0) return 0
  const uncoveredTopic = randAIQueryTopicWords(query).filter((word) => !coveredWords.has(word))
  return uncoveredTopic.length === 0 ? weakWords.size : 0
}

// Il contesto sensori (temperature) è una risposta solo per domande di clima o sui
// sensori stessi: «acqua calda» contiene «cald» e agganciava i sensori via RPC.
export function isRandAISensorContextQuery(query) {
  const text = normalizeRandAIQuery(query)
  return isRandAIClimateQuery(query) || /\b(sensor|sond|interruttor|relay)/.test(text)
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
    // Sensori di temperatura solo per domande di clima/sensori, non per «acqua calda».
    sensors: isRandAISensorContextQuery(resolvedQuery) ? scopedSensors : [],
    hvacDiagnostic: hvacAllowed && hvacDiagnostic && (!section || hvacDiagnostic.section === section) ? hvacDiagnostic : null,
    memory,
    // Procedura presentata solo se tematicamente pertinente: il solo numero camera
    // non basta (Q6), il riconoscimento camere resta per le domande Q2.
    procedure: procedure && scoreRandAIProcedure(procedure, resolvedQuery) > 0 ? procedure : null,
    history,
  }
}
