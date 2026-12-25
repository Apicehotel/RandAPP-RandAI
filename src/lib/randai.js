// RandAI, parte pura (testabile): traduzione della conversazione nel contratto della
// funzione `randai-assistant`, formattazione della sua risposta strutturata per la chat
// e viste/stati del flusso azioni di `randai-action-gateway` (prepare → conferma → execute).
// Le forme dei payload sono quelle REALI delle funzioni del Passo 6.1 (PR #152):
// qui non si inventa nulla, si traduce soltanto. La rete vive in `src/randai/client.js`.
import { statusLabel, urgencyLabel } from './queue.js'

const clean = (value, max = 1500) => String(value ?? '').trim().slice(0, max)
const num = (value) => (value === null || value === undefined || value === '' ? null : Number(value))
const fmtNum = (value) => {
  const n = num(value)
  return n === null || Number.isNaN(n) ? null : n.toLocaleString('it-IT', { maximumFractionDigits: 1 })
}
const fmtDate = (value) => {
  if (!value) return null
  const d = new Date(value)
  return Number.isNaN(d.getTime()) ? null : d.toLocaleDateString('it-IT', { day: '2-digit', month: '2-digit', year: 'numeric' })
}
const fmtTime = (value) => {
  if (!value) return null
  const d = new Date(value)
  return Number.isNaN(d.getTime()) ? null : d.toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit' })
}

// ------------------------------------------------------------------ assistant

// La funzione vuole { hotel_id, query, context_query? }: la domanda è l'ultimo messaggio
// dell'utente; il messaggio utente precedente fa da "argomento" (context_query), così i
// follow-up brevi ("e la temperatura?") si agganciano alla domanda che ha aperto il tema
// — è la semantica di resolveRandAIQuery lato server, non una nostra invenzione.
export function buildAssistantRequest({ hotelId, messages } = {}) {
  const userTexts = (messages || []).filter((m) => m?.role === 'user').map((m) => clean(m.text)).filter(Boolean)
  const query = userTexts.at(-1) || ''
  if (!hotelId || !query) return null
  const request = { hotel_id: hotelId, query }
  const topic = userTexts.at(-2)
  if (topic && topic !== query) request.context_query = topic
  return request
}

export const ASSISTANT_SOURCE_LABELS = {
  verified_memory: 'memoria dei casi verificata',
  approved_internal_knowledge: 'procedura interna approvata',
  approved_documentation: 'documentazione approvata',
  live_sensor_context: 'sensori in tempo reale',
  live_hvac_diagnostic: 'diagnostica HVAC in tempo reale',
  equipment_location: 'anagrafica impianti',
}

export const NO_KNOWLEDGE_TEXT =
  'Non ho trovato conoscenza approvata per questa richiesta. Prova a riformularla con più dettagli: camera o zona, impianto, sintomo o codice errore.'

// found:false con reason "actions_not_enabled": la richiesta era un'azione («segni tu…?»),
// non una domanda. L'assistente è in sola lettura e le azioni non sono abilitate:
// testo pulito e distinto dal «non lo so», mai un errore.
export const ACTIONS_NOT_ENABLED_TEXT =
  'Non posso eseguire azioni: lavoro in sola lettura e le azioni di RandAI non sono abilitate. Posso però cercare nella conoscenza approvata: chiedimi pure cosa controllare.'

const HVAC_CONCLUSIONS = {
  'insufficient-data': 'Dati insufficienti per una diagnosi.',
  'check-upstream-data': 'Controlla i dati a monte: una temperatura manca, è offline o non è aggiornata.',
  'circuit-off': 'Il circuito risulta spento.',
  'circuit-on-check-downstream': 'Il circuito è acceso: il problema va cercato a valle (valvole o terminali).',
  'check-circuit-state': 'Lo stato del circuito è da verificare sul posto.',
  'check-floor-temperature-data': 'Controlla i dati di temperatura del piano: una sonda manca, è offline o non è aggiornata.',
  'floor-temperature-available-switch-unmapped': 'Le temperature del piano ci sono, ma l\u2019interruttore del circuito non è mappato.',
  'floor-circuit-off': 'Il circuito del piano risulta spento.',
  'floor-circuit-on-check-downstream': 'Il circuito del piano è acceso: il problema va cercato a valle.',
}

function stepText(step) {
  if (typeof step === 'string') return step
  if (step && typeof step === 'object') return clean(step.title || step.text || step.description || step.label || '', 500)
  return ''
}

function formatMemoryItem(item) {
  const lines = []
  const head = [item.symptom, item.errorCode ? `errore ${item.errorCode}` : null].filter(Boolean).join(' · ')
  lines.push(`Caso già risolto${item.area ? ` — ${item.area}` : ''}${head ? `: ${head}` : ''}`)
  if (item.cause) lines.push(`Causa: ${item.cause}`)
  if (item.solution) lines.push(`Soluzione: ${item.solution}`)
  const meta = [item.sourceLabel, item.confirmationCount > 1 ? `confermato ${item.confirmationCount} volte` : null].filter(Boolean).join(' · ')
  if (meta) lines.push(`(${meta})`)
  return lines.join('\n')
}

function formatProcedure(procedure) {
  const lines = [`Procedura: ${procedure.title}`]
  if (procedure.summary) lines.push(procedure.summary)
  const steps = (Array.isArray(procedure.steps) ? procedure.steps : []).map(stepText).filter(Boolean)
  if (steps.length) {
    lines.push('Passi:')
    steps.forEach((s, i) => lines.push(`${i + 1}. ${s}`))
  }
  if (procedure.caution) lines.push(`Attenzione: ${procedure.caution}`)
  if (procedure.sourceLabel || procedure.source_label) lines.push(`(Fonte: ${procedure.sourceLabel || procedure.source_label})`)
  return lines.join('\n')
}

function formatSensor(sensor) {
  const name = sensor.semantic_label || sensor.name || sensor.device_id || 'Sensore'
  const parts = [name]
  const t = fmtNum(sensor.temperature)
  if (t !== null) parts.push(`${t} ${sensor.unit || '°C'}`)
  if (sensor.kind === 'relay') parts.push(({ on: 'Acceso', off: 'Spento', mixed: 'Misto' })[sensor.switch_state] || 'Stato sconosciuto')
  if (sensor.humidity !== null && sensor.humidity !== undefined && sensor.humidity !== '') parts.push(`umidità ${sensor.humidity}%`)
  parts.push(sensor.online ? 'online' : 'OFFLINE')
  if (sensor.alert) parts.push('IN ALLERTA')
  if (sensor.stale) parts.push('dato non aggiornato')
  if (sensor.missing) parts.push('lettura mancante')
  return parts.join(' · ')
}

function formatHvac(d) {
  const lines = [`Diagnostica HVAC — ${d.zone_label || d.zone_id || 'zona'}${d.section ? ` (${d.section})` : ''}`]
  if (d.switch) lines.push(`Interruttore circuito: ${d.switch.status_label || d.switch.state || 'stato ignoto'}${d.switch.stale ? ' (dato non aggiornato)' : ''}`)
  for (const t of d.temperatures || []) {
    const v = fmtNum(t.temperature)
    lines.push(`${t.name || t.device_id}: ${v === null ? '—' : `${v} °C`}${t.online ? '' : ' · OFFLINE'}${t.alert ? ' · IN ALLERTA' : ''}${t.stale ? ' · dato non aggiornato' : ''}`)
  }
  const conclusion = HVAC_CONCLUSIONS[d.conclusion]
  if (conclusion) lines.push(conclusion)
  return lines.join('\n')
}

function formatEquipment(item) {
  const serves = (item.randai_equipment_serves || []).map((s) => s?.served_area).filter(Boolean)
  const lines = [`Impianto: ${item.name}${item.location ? ` — ${item.location}` : ''}`]
  if (item.description) lines.push(item.description)
  if (serves.length) lines.push(`Serve: ${serves.join(', ')}`)
  return lines.join('\n')
}

function formatDocument(doc) {
  const lines = [`Documento: ${doc.title}${doc.heading ? ` — ${doc.heading}` : ''}`]
  const content = clean(doc.content, 400)
  if (content) lines.push(content)
  if (doc.source_label) lines.push(`(Fonte: ${doc.source_label})`)
  return lines.join('\n')
}

function formatHistoryItem(item) {
  const kind = item.kind === 'intervento' ? 'Intervento' : 'Segnalazione'
  const head = [kind, item.location, item.category].filter(Boolean).join(' · ')
  const tail = [item.status ? statusLabel(item.status) : null, fmtDate(item.date)].filter(Boolean).join(', ')
  return `${head}${item.text ? `: ${item.text}` : ''}${tail ? ` (${tail})` : ''}`
}

// Risposta strutturata della funzione → testo per la bolla di chat.
// found:false è l'esito "nessuna conoscenza approvata": testo pulito, mai un errore.
export function formatAssistantReply(payload) {
  if (!payload || payload.ok !== true) return NO_KNOWLEDGE_TEXT
  if (payload.found !== true) return payload.reason === 'actions_not_enabled' ? ACTIONS_NOT_ENABLED_TEXT : NO_KNOWLEDGE_TEXT
  const blocks = []
  if (payload.sensorSummary) {
    const s = payload.sensorSummary
    blocks.push(s.total === 0 ? 'Nessun dispositivo registrato per questa richiesta nella struttura selezionata.' : `${s.total} dispositivi: ${s.current} con letture attuali, ${s.outdated} da verificare, ${s.alert} in allerta.`)
    if (s.total > 0 && !(payload.sensors || []).length && s.filtered) blocks.push(s.filtered === 'outdated' ? 'Nessun dispositivo non aggiornato.' : 'Nessun dispositivo in allerta.')
  }
  for (const item of payload.memory || []) blocks.push(formatMemoryItem(item))
  if (payload.procedure) blocks.push(formatProcedure(payload.procedure))
  if (payload.hvacDiagnostic) blocks.push(formatHvac(payload.hvacDiagnostic))
  if ((payload.sensors || []).length) blocks.push(['Sensori:', ...(payload.sensors || []).map(formatSensor)].join('\n'))
  for (const item of payload.equipment || []) blocks.push(formatEquipment(item))
  for (const doc of payload.documents || []) blocks.push(formatDocument(doc))
  if ((payload.history || []).length) blocks.push(['Già successo:', ...(payload.history || []).map(formatHistoryItem)].join('\n'))
  if (!blocks.length) return NO_KNOWLEDGE_TEXT
  const source = ASSISTANT_SOURCE_LABELS[payload.source]
  if (source) blocks.push(`Fonte: ${source}.`)
  return blocks.join('\n\n')
}

// Bersagli azione di una risposta: la segnalazione verificata nel contesto operativo
// e le segnalazioni citate nello storico. Sono gli unici id su cui il gateway può
// preparare azioni partendo da questa conversazione (contratto reale delle funzioni).
export function actionTargetsFromReply(payload) {
  if (!payload || payload.ok !== true || payload.found !== true) return []
  const targets = []
  const seen = new Set()
  const push = (id, room) => {
    if (!id || seen.has(id)) return
    seen.add(id)
    targets.push({ issueId: id, room: room || null })
  }
  const resource = payload.operationalContext?.resource
  if (resource?.type === 'issue') push(resource.id, resource.location)
  for (const item of payload.history || []) {
    if (item.kind === 'segnalazione') push(item.id, item.location)
  }
  return targets
}

// Errori della funzione assistente → messaggi per la chat (mai codici grezzi all'utente).
export function assistantErrorMessage(code, status) {
  if (status === 401 || code === 'unauthorized') return 'Sessione scaduta: rientra con il PIN.'
  if (status === 403 || code === 'forbidden') return 'Non hai accesso a RandAI per questa struttura.'
  if (code === 'hotel_and_query_required') return 'Scrivi una domanda prima di inviare.'
  if (code === 'context_hotel_mismatch') return 'Il contesto non corrisponde alla struttura selezionata: riprova.'
  return 'RandAI non è raggiungibile in questo momento. Riprova tra poco.'
}

// ------------------------------------------------------------------ gateway azioni

// Le tre azioni del gateway (definizioni in supabase/functions/_shared/randai-action-policy.js):
// type e input sono il contratto reale di `prepare`.
export const GATEWAY_ACTIONS = [
  { type: 'issue.mark_done', label: 'Segna completata', needsInput: null },
  { type: 'issue.set_waiting_part', label: 'Metti in attesa pezzo', needsInput: 'part' },
  { type: 'issue.update_priority', label: 'Cambia urgenza', needsInput: 'priority' },
]

export const URGENCY_CHOICES = ['bassa', 'normale', 'alta', 'urgente']

// Corpo della richiesta `prepare` nel contratto reale della funzione.
export function buildPrepareRequest({ hotelId, actionType, issueId, input = {} } = {}) {
  if (!hotelId || !issueId || !GATEWAY_ACTIONS.some((a) => a.type === actionType)) return null
  const action = { type: actionType, resource_id: issueId }
  if (actionType === 'issue.set_waiting_part') {
    const part = clean(input.partName || input.part_name, 180)
    if (!part) return null
    action.input = { part_name: part }
  } else if (actionType === 'issue.update_priority') {
    const priority = clean(input.priority, 20).toLowerCase()
    if (!URGENCY_CHOICES.includes(priority)) return null
    action.input = { priority }
  } else {
    const note = clean(input.completionNote || input.completion_note, 800)
    action.input = note ? { completion_note: note } : {}
  }
  return { operation: 'prepare', hotel_id: hotelId, action }
}

const CHANGE_FIELDS = [
  ['urgency', 'Urgenza', (v) => urgencyLabel(v)],
  ['status', 'Stato', (v) => statusLabel(v)],
  ['part_needed', 'Pezzo atteso', (v) => v],
  ['completion_note', 'Nota di completamento', (v) => v],
  ['completed_by_name', 'Completata da', (v) => v],
  ['completed_at', 'Data di completamento', (v) => fmtDate(v) || v],
]

// "Cosa cambia" di un piano preparato: differenze before → after del piano reale.
export function planChangeLines(plan) {
  const before = plan?.before || {}
  const after = plan?.after || {}
  const lines = []
  for (const [key, label, fmt] of CHANGE_FIELDS) {
    const a = before[key] ?? null
    const b = after[key] ?? null
    if (String(a ?? '') === String(b ?? '')) continue
    lines.push(`${label}: ${a ? fmt(a) : '—'} → ${b ? fmt(b) : '—'}`)
  }
  return lines
}

export const isPlanExpired = (plan, now = Date.now()) =>
  Boolean(plan?.expires_at) && new Date(plan.expires_at).getTime() <= now

// Vista della scheda di conferma: fasi e pulsanti ammessi in base a piano e orologio.
// phase: 'pending' | 'expired' — le fasi di rete (executing/done/…) le tiene il componente.
export function planCardView(plan, { hotelLabel = null, now = Date.now() } = {}) {
  const expired = isPlanExpired(plan, now)
  return {
    phase: expired ? 'expired' : 'pending',
    expired,
    canDecide: !expired,
    title: plan?.summary || 'Azione proposta da RandAI',
    room: plan?.before?.room || null,
    hotelLabel,
    lines: planChangeLines(plan),
    expiresText: plan?.expires_at ? `Scade alle ${fmtTime(plan.expires_at)}` : null,
  }
}

// Esito di `execute` nel contratto reale: verified=true è la verifica post-scrittura
// della funzione; result è la segnalazione riletta dopo la scrittura.
export function formatExecuteResult(payload) {
  if (!payload || payload.ok !== true) return null
  const r = payload.result || {}
  const state = [r.status ? `stato «${statusLabel(r.status)}»` : null, r.urgency ? `urgenza «${urgencyLabel(r.urgency)}»` : null].filter(Boolean).join(', ')
  const lines = [`Fatto${r.room ? ` — segnalazione ${r.room}` : ''}: ${state || 'modifica applicata'}.`]
  lines.push(payload.verified === true ? 'Verifica dopo la scrittura: riuscita.' : 'Verifica dopo la scrittura: non confermata.')
  if (payload.replayed) lines.push('Era già stata applicata: nessun doppione.')
  return lines.join('\n')
}

// Errori del gateway → messaggi per la scheda (mai codici grezzi all'utente).
export function gatewayErrorMessage(code, status) {
  switch (code) {
    case 'action_gateway_disabled': return 'Le azioni di RandAI sono spente per questa struttura.'
    case 'approval_expired': return 'Approvazione scaduta: prepara di nuovo l\u2019azione.'
    case 'approval_rejected': return 'Questa approvazione era già stata rifiutata.'
    case 'approval_not_pending': return 'Questa approvazione non è più in attesa.'
    case 'approval_not_found': return 'Approvazione non trovata: prepara di nuovo l\u2019azione.'
    case 'approval_actor_mismatch': return 'Solo chi ha preparato l\u2019azione può confermarla.'
    case 'permission_denied': return 'Non hai il permesso per questa azione.'
    case 'resource_not_found': return 'Segnalazione non trovata.'
    case 'stale_resource': return 'La segnalazione è cambiata nel frattempo: prepara di nuovo l\u2019azione.'
    case 'action_execution_failed': return 'Applicazione non riuscita: la segnalazione è cambiata nel frattempo.'
    case 'verification_failed': return 'La modifica non è stata verificata sul server: controlla la segnalazione prima di riprovare.'
    case 'approval_finalize_failed': return 'Modifica applicata e verificata, ma la registrazione dell\u2019approvazione è fallita.'
    case 'ALREADY_DONE': return 'La segnalazione è già completata.'
    case 'TERMINAL_RESOURCE': return 'La segnalazione è chiusa: non si può più modificare.'
    default:
      if (status === 401) return 'Sessione scaduta: rientra con il PIN.'
      if (status === 403) return 'Non hai accesso a questa azione per questa struttura.'
      return 'Azione non riuscita. Riprova tra poco.'
  }
}
