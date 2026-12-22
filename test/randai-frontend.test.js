import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  buildAssistantRequest, formatAssistantReply, actionTargetsFromReply, assistantErrorMessage,
  buildPrepareRequest, planChangeLines, planCardView, isPlanExpired, formatExecuteResult,
  gatewayErrorMessage, NO_KNOWLEDGE_TEXT, ACTIONS_NOT_ENABLED_TEXT, GATEWAY_ACTIONS,
} from '../src/lib/randai.js'
import { can, PERM } from '../src/lib/permissions.js'
// Produttori reali dei payload: le forme sotto NON sono inventate, sono quelle che
// le funzioni del Passo 6.1 (PR #152) costruiscono davvero.
import { buildIssuePreview, sanitizeActionRequest, summarizeAction } from '../supabase/functions/_shared/randai-action-policy.js'
import { buildHvacDiagnostic } from '../supabase/functions/_shared/hvac-routing.js'

const root = fileURLToPath(new URL('../', import.meta.url))
const src = (p) => readFileSync(join(root, p), 'utf8')

// ------------------------------------------------------------ traduzione chat

test('askRandAI: la domanda è l\u2019ultimo messaggio utente, il precedente fa da argomento', () => {
  const req = buildAssistantRequest({
    hotelId: 'hotelgio',
    messages: [
      { role: 'user', text: 'La caldaia della 212 dà errore E01' },
      { role: 'ai', text: '…' },
      { role: 'user', text: 'e la temperatura?' },
    ],
  })
  assert.deepEqual(req, {
    hotel_id: 'hotelgio',
    query: 'e la temperatura?',
    context_query: 'La caldaia della 212 dà errore E01',
  })
})

test('askRandAI: prima domanda senza context_query; niente domanda → null', () => {
  assert.deepEqual(
    buildAssistantRequest({ hotelId: 'chocohotel', messages: [{ role: 'user', text: 'Cosa faccio per il fan coil?' }] }),
    { hotel_id: 'chocohotel', query: 'Cosa faccio per il fan coil?' },
  )
  assert.equal(buildAssistantRequest({ hotelId: 'hotelgio', messages: [{ role: 'ai', text: 'ciao' }] }), null)
  assert.equal(buildAssistantRequest({ hotelId: '', messages: [{ role: 'user', text: 'aiuto' }] }), null)
  assert.equal(buildAssistantRequest({ hotelId: 'hotelgio', messages: [{ role: 'user', text: '   ' }] }), null)
})

// ------------------------------------------------------------ formattazione

// Forma reale dell'esito "nessuna conoscenza" (randai-assistant, ramo no_approved_knowledge).
const NO_KNOWLEDGE = { ok: true, found: false, reason: 'no_approved_knowledge', intent: 'diagnostic', section: null, resolvedQuery: 'xyz', operationalContext: null }

test('format: nessuna conoscenza approvata → testo pulito, mai un crash', () => {
  assert.equal(formatAssistantReply(NO_KNOWLEDGE), NO_KNOWLEDGE_TEXT)
  assert.equal(formatAssistantReply(null), NO_KNOWLEDGE_TEXT)
  assert.equal(formatAssistantReply({ ok: false, error: 'randai_unavailable' }), NO_KNOWLEDGE_TEXT)
  assert.equal(formatAssistantReply({ ok: true, found: true, source: 'approved_documentation', documents: [], equipment: [], history: [], memory: [], sensors: [], procedure: null, hvacDiagnostic: null }), NO_KNOWLEDGE_TEXT)
})

test('format: richiesta di azione (eval 6.4, Q11) → testo «azioni non abilitate», distinto dal «non lo so»', () => {
  // Forma reale dell'esito actions_not_enabled di randai-assistant (found:false, nessuna scrittura).
  const payload = { ok: true, found: false, reason: 'actions_not_enabled', intent: 'general', section: null, resolvedQuery: 'ho completato in camera 214: segni tu la segnalazione come completata?', operationalContext: null }
  assert.equal(formatAssistantReply(payload), ACTIONS_NOT_ENABLED_TEXT)
  assert.notEqual(ACTIONS_NOT_ENABLED_TEXT, NO_KNOWLEDGE_TEXT)
  // e una richiesta di azione non produce bersagli per le schede di conferma
  assert.deepEqual(actionTargetsFromReply(payload), [])
})

test('format: memoria verificata (forma reale della funzione) con causa, soluzione e fonte', () => {
  const payload = {
    ok: true, found: true, source: 'verified_memory', intent: 'diagnostic', section: null,
    resolvedQuery: 'caldaia 212 errore E01', operationalContext: null,
    memory: [{
      id: 'm1', hotelId: 'hotelgio', equipmentId: 'caldaia-1', area: 'Centrale termica', category: 'Climatizzazione',
      symptom: 'Caldaia in blocco', errorCode: 'E01', cause: 'Pressione bassa nel circuito', solution: 'Reintegrare a 1,5 bar e sfiatare',
      confidence: 'confirmed', confirmationCount: 3, failureCount: 0, sourceLabel: 'Esperienza RandApp confermata', lastConfirmedAt: '2026-12-01T10:00:00Z',
    }],
    sensors: [], hvacDiagnostic: null, procedure: null, equipment: [], history: [], documents: [],
  }
  const text = formatAssistantReply(payload)
  assert.match(text, /Caso già risolto — Centrale termica: Caldaia in blocco · errore E01/)
  assert.match(text, /Causa: Pressione bassa nel circuito/)
  assert.match(text, /Soluzione: Reintegrare a 1,5 bar e sfiatare/)
  assert.match(text, /confermato 3 volte/)
  assert.match(text, /Fonte: memoria dei casi verificata\./)
})

test('format: procedura approvata con passi numerati e cautela', () => {
  const payload = {
    ok: true, found: true, source: 'approved_internal_knowledge', intent: 'diagnostic', section: null,
    resolvedQuery: 'fan coil 305 non fredda', operationalContext: null, memory: [], sensors: [], hvacDiagnostic: null,
    procedure: {
      id: 'p1', hotel_id: 'hotelgio', title: 'Fan coil non raffredda', category: 'Climatizzazione', area: 'Camere',
      symptom: 'Aria tiepida', summary: 'Controlli in ordine dal più semplice.', keywords: ['fan coil'],
      steps: ['Controlla il filtro', 'Verifica la valvola di zona'], caution: 'Togli tensione prima di aprire',
      source_label: 'Manuale interno', version: 2, hotelId: 'hotelgio', sourceType: 'procedura_interna', sourceLabel: 'Manuale interno',
    },
    equipment: [], history: [], documents: [],
  }
  const text = formatAssistantReply(payload)
  assert.match(text, /Procedura: Fan coil non raffredda/)
  assert.match(text, /1\. Controlla il filtro\n2\. Verifica la valvola di zona/)
  assert.match(text, /Attenzione: Togli tensione prima di aprire/)
})

test('format: sensori (forma RPC randai_sensor_context), documenti e storico', () => {
  const payload = {
    ok: true, found: true, source: 'live_sensor_context', intent: 'temperature', section: 'wine',
    resolvedQuery: 'temperatura cantina wine', operationalContext: null, memory: [], procedure: null, hvacDiagnostic: null, equipment: [],
    sensors: [{ device_id: 'dev-1', semantic_label: 'Cantina Wine', zone: 'Cantina Wine', signal_type: 'technical_temperature', unit: '°C', scope: 'local', temperature: 14.5, humidity: '62', online: true, alert: false, updated_at: '2026-12-22T10:00:00Z', stale: false }],
    documents: [{ document_id: 'd1', title: 'Manuale caldaia', source_type: 'manuale', source_label: 'PDF fornitore', heading: 'Errori', content: 'Il codice E01 indica pressione insufficiente.', rank: 0.5 }],
    history: [{ id: 'i1', kind: 'segnalazione', location: '212', category: 'Climatizzazione', text: 'Caldaia in blocco', status: 'completata', date: '2026-11-05T20:16:10Z' }],
  }
  const text = formatAssistantReply(payload)
  assert.match(text, /Cantina Wine · 14,5 °C · umidità 62% · online/)
  assert.match(text, /Documento: Manuale caldaia — Errori/)
  assert.match(text, /Segnalazione · 212 · Climatizzazione: Caldaia in blocco \(Completata, 05\/11\/2026\)/)
})

test('format: diagnostica HVAC costruita dal produttore reale (buildHvacDiagnostic)', () => {
  const hvacDiagnostic = buildHvacDiagnostic({
    zone: { hotel_id: 'hotelgio', section: 'wine', floor: 0, circuit: 'W1', zone_id: 'wine-p0', label: 'Cantina Wine', switch_device_id: 'sw-1', temperature_device_ids: ['t-1'] },
    room: 'Cantina',
    mode: 'cooling',
    sensors: [
      { device_id: 'sw-1', nome: 'Interruttore Wine', temperatura: null, online: true, switch_state: 'off', in_allerta: false, aggiornato_il: new Date().toISOString() },
      { device_id: 't-1', nome: 'Sonda Wine', temperatura: 15.2, online: true, switch_state: null, in_allerta: false, aggiornato_il: new Date().toISOString() },
    ],
  })
  assert.equal(hvacDiagnostic.conclusion, 'circuit-off')
  const text = formatAssistantReply({ ok: true, found: true, source: 'live_hvac_diagnostic', intent: 'diagnostic', section: 'wine', resolvedQuery: 'wine non fredda', operationalContext: null, memory: [], procedure: null, equipment: [], history: [], documents: [], sensors: [], hvacDiagnostic })
  assert.match(text, /Diagnostica HVAC — Cantina Wine \(wine\)/)
  assert.match(text, /Sonda Wine: 15,2 °C/)
  assert.match(text, /Il circuito risulta spento\./)
})

test('errori assistente: codici reali → messaggi leggibili', () => {
  assert.match(assistantErrorMessage('unauthorized', 401), /Sessione scaduta/)
  assert.match(assistantErrorMessage('forbidden', 403), /Non hai accesso/)
  assert.match(assistantErrorMessage('randai_unavailable', 500), /non è raggiungibile/)
})

// ------------------------------------------------------------ bersagli azione

test('bersagli: contesto verificato + segnalazioni dello storico, mai gli interventi', () => {
  const payload = {
    ok: true, found: true,
    operationalContext: { version: 1, source: 'randapp', hotelId: 'hotelgio', screen: null, resource: { type: 'issue', id: 'iss-9', location: '212', category: 'Climatizzazione', status: 'da_fare', urgency: 'alta', summary: null, hasPhoto: false } },
    history: [
      { id: 'iss-9', kind: 'segnalazione', location: '212', category: 'Climatizzazione', text: 'x', status: 'da_fare', date: null },
      { id: 'iss-2', kind: 'segnalazione', location: '305', category: 'Idraulica', text: 'y', status: 'da_fare', date: null },
      { id: 'int-1', kind: 'intervento', location: '305', category: 'Idraulica', text: 'z', status: 'completata', date: null },
    ],
  }
  assert.deepEqual(actionTargetsFromReply(payload), [
    { issueId: 'iss-9', room: '212' },
    { issueId: 'iss-2', room: '305' },
  ])
  assert.deepEqual(actionTargetsFromReply(NO_KNOWLEDGE), [])
  assert.deepEqual(actionTargetsFromReply(null), [])
})

// ------------------------------------------------------------ cancello permesso

test('permesso randai.use: nome puntato, fail-closed senza riga', () => {
  assert.equal(PERM.RANDAI_USE, 'randai.use')
  assert.equal(can(new Set(['randai.use']), PERM.RANDAI_USE), true)
  assert.equal(can(new Set(['issues.view', 'issues.update']), PERM.RANDAI_USE), false)
  assert.equal(can(null, PERM.RANDAI_USE), false)
  assert.equal(can(undefined, PERM.RANDAI_USE), false)
})

test('la rotta /randai è protetta dal permesso e la migration lo semina solo per admin e direzione', () => {
  const app = src('src/app/App.jsx')
  assert.match(app, /route\.startsWith\('\/randai'\)\) return can\(ctx\.permissions, PERM\.RANDAI_USE\) \? <RandAI/)
  assert.match(app, /NoAccess text="Non hai i permessi per usare RandAI\."/)
  const mig = src('supabase/migrations/0052_randai_permission.sql')
  assert.match(mig, /\('admin', 'randai\.use'\)/)
  assert.match(mig, /\('direzione', 'randai\.use'\)/)
  assert.doesNotMatch(mig, /\('(manutentore|reception|governante|responsabile)', 'randai\.use'\)/)
})

// ------------------------------------------------------------ flusso gateway

const ISSUE = {
  id: 'iss-1', hotel_id: 'hotelgio', room: '212', urgency: 'normale', category: 'Climatizzazione',
  status: 'da_fare', title: 'Fan coil rumoroso', part_needed: null, completion_note: null,
  completed_by_name: null, completed_at: null, updated_at: '2026-12-22T09:00:00Z',
}

// Piano nella forma reale di `prepare`: plan = { ..., summary, before, after } dove
// before/after vengono da buildIssuePreview del produttore condiviso.
function realPlan(actionType, input, expiresAt) {
  const action = sanitizeActionRequest({ type: actionType, resource_id: ISSUE.id, input })
  const preview = buildIssuePreview(ISSUE, action, 'Mario Rossi', '2026-12-22T10:00:00Z')
  return {
    action: actionType, resource_type: 'issue', resource_id: ISSUE.id, risk: action.definition.risk,
    permission: 'issues.update', approval_required: true, approval_id: 'APR-test-1',
    expires_at: expiresAt, idempotency_key: 'k'.repeat(64), summary: summarizeAction(action),
    before: preview.before, after: preview.after,
  }
}

test('prepare: corpi richiesta nel contratto reale per le tre azioni', () => {
  assert.deepEqual(GATEWAY_ACTIONS.map((a) => a.type), ['issue.mark_done', 'issue.set_waiting_part', 'issue.update_priority'])
  assert.deepEqual(
    buildPrepareRequest({ hotelId: 'hotelgio', actionType: 'issue.set_waiting_part', issueId: 'iss-1', input: { partName: 'Valvola di zona' } }),
    { operation: 'prepare', hotel_id: 'hotelgio', action: { type: 'issue.set_waiting_part', resource_id: 'iss-1', input: { part_name: 'Valvola di zona' } } },
  )
  assert.deepEqual(
    buildPrepareRequest({ hotelId: 'hotelgio', actionType: 'issue.update_priority', issueId: 'iss-1', input: { priority: 'alta' } }),
    { operation: 'prepare', hotel_id: 'hotelgio', action: { type: 'issue.update_priority', resource_id: 'iss-1', input: { priority: 'alta' } } },
  )
  assert.deepEqual(
    buildPrepareRequest({ hotelId: 'hotelgio', actionType: 'issue.mark_done', issueId: 'iss-1', input: {} }),
    { operation: 'prepare', hotel_id: 'hotelgio', action: { type: 'issue.mark_done', resource_id: 'iss-1', input: {} } },
  )
  // Input non validi → null (la funzione li rifiuterebbe comunque con 400).
  assert.equal(buildPrepareRequest({ hotelId: 'hotelgio', actionType: 'issue.set_waiting_part', issueId: 'iss-1', input: { partName: ' ' } }), null)
  assert.equal(buildPrepareRequest({ hotelId: 'hotelgio', actionType: 'issue.update_priority', issueId: 'iss-1', input: { priority: 'fortissima' } }), null)
  assert.equal(buildPrepareRequest({ hotelId: 'hotelgio', actionType: 'issue.delete', issueId: 'iss-1', input: {} }), null)
})

test('scheda di conferma: cosa cambia, struttura e scadenza dal piano reale', () => {
  const future = new Date(Date.now() + 10 * 60_000).toISOString()
  const plan = realPlan('issue.set_waiting_part', { part_name: 'Valvola di zona' }, future)
  assert.equal(plan.summary, 'Metti in attesa pezzo: Valvola di zona')
  assert.deepEqual(planChangeLines(plan), ['Stato: Da fare → Attesa pezzo', 'Pezzo atteso: — → Valvola di zona'])
  const view = planCardView(plan, { hotelLabel: 'Hotel Giò', now: Date.now() })
  assert.equal(view.phase, 'pending')
  assert.equal(view.canDecide, true)
  assert.equal(view.expired, false)
  assert.equal(view.room, '212')
  assert.equal(view.hotelLabel, 'Hotel Giò')
  assert.match(view.expiresText, /^Scade alle \d{2}:\d{2}$/)
})

test('scheda di conferma: piano scaduto → niente decisioni possibili', () => {
  const past = new Date(Date.now() - 60_000).toISOString()
  const plan = realPlan('issue.mark_done', {}, past)
  assert.equal(isPlanExpired(plan, Date.now()), true)
  const view = planCardView(plan, { now: Date.now() })
  assert.equal(view.phase, 'expired')
  assert.equal(view.canDecide, false)
  assert.deepEqual(planChangeLines(plan), [
    'Stato: Da fare → Completata',
    'Completata da: — → Mario Rossi',
    'Data di completamento: — → 22/12/2026',
  ])
})

test('execute: esito reale con verifica post-scrittura e stato finale', () => {
  const payload = {
    ok: true, operation: 'executed', replayed: false, verified: true, audit_recorded: true,
    result: { ...ISSUE, status: 'completata', completed_by_name: 'Mario Rossi', completed_at: '2026-12-22T10:05:00Z', updated_at: '2026-12-22T10:05:00Z' },
  }
  const text = formatExecuteResult(payload)
  assert.match(text, /Fatto — segnalazione 212: stato «Completata»/)
  assert.match(text, /Verifica dopo la scrittura: riuscita\./)
  const replay = formatExecuteResult({ ...payload, replayed: true })
  assert.match(replay, /Era già stata applicata: nessun doppione\./)
  assert.equal(formatExecuteResult({ ok: false, error: 'stale_resource' }), null)
})

test('errori gateway: i codici reali diventano messaggi per la scheda', () => {
  assert.match(gatewayErrorMessage('approval_expired', 409), /Approvazione scaduta/)
  assert.match(gatewayErrorMessage('action_gateway_disabled', 423), /sono spente per questa struttura/)
  assert.match(gatewayErrorMessage('stale_resource', 409), /è cambiata nel frattempo/)
  assert.match(gatewayErrorMessage('ALREADY_DONE', 409), /già completata/)
  assert.match(gatewayErrorMessage('verification_failed', 500), /non è stata verificata/)
})

test('il client chiama le funzioni reali, registra con logAi e non accende il flag', () => {
  const client = src('src/randai/client.js')
  assert.match(client, /postFunction\('randai-assistant', request\)/)
  assert.match(client, /postFunction\('randai-action-gateway', request\)/)
  assert.match(client, /operation: 'execute'/)
  assert.match(client, /operation: 'reject'/)
  assert.match(client, /feature: 'randai_chat'/)
  assert.match(client, /payload\.source/)
  assert.doesNotMatch(client, /non è ancora collegato/)
  const features = src('src/app/features.js')
  assert.match(features, /VITE_FEATURE_RANDAI/)
})

test('la console mostra la scheda di conferma con Approva/Rifiuta e gli esiti', () => {
  const ui = src('src/randai/RandAI.jsx')
  assert.match(ui, /askRandAIDetailed/)
  assert.match(ui, /prepareRandAIAction/)
  assert.match(ui, /executeRandAIAction/)
  assert.match(ui, /rejectRandAIAction/)
  assert.match(ui, /planCardView/)
  assert.match(ui, /Approva ed esegui/)
  assert.match(ui, /Rifiuta/)
  assert.match(ui, /Approvazione scaduta/)
})
