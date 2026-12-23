import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  ACTION_DEFINITIONS,
  buildIssuePatch,
  buildIssuePreview,
  gatewayGate,
  normalizeUrgency,
  sanitizeActionRequest,
  summarizeAction,
  validateIssueTransition,
  verifyAppliedIssueAction,
} from '../supabase/functions/_shared/randai-action-policy.js'
import { detectRandAIIntent, detectRandAISection, isRandAIActionRequest, isRandAIClimateQuery, isRandAISensorContextQuery, scopeGuidanceForQuery, scoreRandAIProcedure } from '../supabase/functions/_shared/randai-query-scope.js'
import { buildHvacDiagnostic, selectHvacZone } from '../supabase/functions/_shared/hvac-routing.js'

const root = fileURLToPath(new URL('../', import.meta.url))
const mig = (name) => readFileSync(join(root, 'supabase/migrations', name), 'utf8')
const fn = (name) => readFileSync(join(root, 'supabase/functions', name, 'index.ts'), 'utf8')

const m0048 = mig('0048_randai_knowledge.sql')
const m0049 = mig('0049_randai_tasks.sql')
const m0050 = mig('0050_randai_action_gateway.sql')
const m0051 = mig('0051_randai_rpc.sql')
const allMig = [m0048, m0049, m0050, m0051].join('\n')

const RANDAI_TABLES = [
  'randai_procedures', 'randai_memory', 'randai_equipment', 'randai_equipment_serves',
  'randai_hvac_zones', 'randai_documents', 'randai_document_chunks', 'randai_tasks',
  'randai_action_approvals', 'randai_action_audit', 'randai_action_gateway_settings',
]

// ---------------------------------------------------------------- schema (6.0)

test('6.0: le 11 tabelle RandAI nascono nello schema randapp, con RLS attiva', () => {
  for (const t of RANDAI_TABLES) {
    assert.match(allMig, new RegExp(`create table randapp\\.${t}\\b`, 'i'), `manca la tabella ${t}`)
    assert.match(allMig, new RegExp(`alter table randapp\\.${t}\\s+enable row level security`, 'i'), `RLS non attiva su ${t}`)
  }
})

test('6.0: nessuna tabella rand_* o randcore_* in questo passo', () => {
  assert.doesNotMatch(allMig, /create table randapp\.(rand_|randcore_)/i)
})

test('6.0: le migration RandAI non toccano le vecchie tabelle operative', () => {
  // i nomi legacy possono comparire solo nei commenti che documentano gli adattamenti
  const sqlOnly = allMig.split('\n').map((l) => l.replace(/--.*$/, '')).join('\n')
  assert.doesNotMatch(sqlOnly, /segnalazioni|sensori_temperatura|maintenance_issues/i)
  assert.doesNotMatch(sqlOnly, /create table public\./i)
})

test('6.0: interruttore gateway creato SPENTO per i tre hotel (fail-closed)', () => {
  for (const hotel of ['hotelgio', 'chocohotel', 'brigantino']) {
    assert.match(m0050, new RegExp(`\\('${hotel}', false, false\\)`), `seed non spento per ${hotel}`)
  }
  assert.match(m0050, /enabled\s+boolean not null default false/i)
  assert.doesNotMatch(m0050, /default true/i)
})

test('6.0: le tre RPC esistono e il contesto sensori legge randapp.sensors', () => {
  for (const rpc of ['randai_search_memory', 'randai_search_document_chunks', 'randai_sensor_context']) {
    assert.match(m0051, new RegExp(`create or replace function randapp\\.${rpc}\\b`, 'i'), `manca la RPC ${rpc}`)
  }
  assert.match(m0051, /from randapp\.sensors/i)
  // la tabella di mappatura dell'originale è solo citata nel commento, mai letta
  assert.doesNotMatch(m0051, /from\s+(public\.)?randai_sensor_bindings/i)
})

test('6.0: un solo task attivo per segnalazione (indice unico parziale)', () => {
  assert.match(m0049, /create unique index randai_tasks_one_active_source_idx/i)
  assert.match(m0049, /status not in \('SUCCEEDED', 'FAILED', 'CANCELLED'\)/i)
})

test('6.0: chiave di idempotenza unica sulle approvazioni', () => {
  assert.match(m0050, /create unique index randai_action_approvals_idempotency_idx/i)
})

// ---------------------------------------------------------------- mappe valori (6.1)

test('urgenze: media diventa normale, i valori nuovi passano, il resto è rifiutato', () => {
  assert.equal(normalizeUrgency('media'), 'normale')
  assert.equal(normalizeUrgency('MEDIA'), 'normale')
  assert.equal(normalizeUrgency('normale'), 'normale')
  assert.equal(normalizeUrgency('alta'), 'alta')
  assert.equal(normalizeUrgency('bassa'), 'bassa')
  assert.equal(normalizeUrgency('urgente'), 'urgente')
  assert.equal(normalizeUrgency('altissima'), null)
  assert.equal(normalizeUrgency(''), null)
})

test('sanitize: update_priority normalizza media in normale', () => {
  const a = sanitizeActionRequest({ type: 'issue.update_priority', resource_id: 'x1', input: { priority: 'media' } })
  assert.equal(a.input.priority, 'normale')
  assert.equal(a.definition.permission, 'issues.update')
  assert.equal(sanitizeActionRequest({ type: 'issue.update_priority', resource_id: 'x1', input: { priority: 'boh' } }), null)
  assert.equal(sanitizeActionRequest({ type: 'issue.delete', resource_id: 'x1', input: {} }), null)
  assert.equal(sanitizeActionRequest({ type: 'issue.mark_done', resource_id: '', input: {} }), null)
})

test('patch: stati e campi nuovi (attesa_pezzo / completata)', () => {
  const waiting = sanitizeActionRequest({ type: 'issue.set_waiting_part', resource_id: 'x1', input: { part_name: 'Valvola 3/4' } })
  assert.deepEqual(buildIssuePatch(waiting, 'Mario', '2026-12-22T10:00:00.000Z'), {
    status: 'attesa_pezzo', part_needed: 'Valvola 3/4',
  })
  const done = sanitizeActionRequest({ type: 'issue.mark_done', resource_id: 'x1', input: { completion_note: 'Fatto' } })
  assert.deepEqual(buildIssuePatch(done, 'Mario', '2026-12-22T10:00:00.000Z'), {
    status: 'completata', completed_by_name: 'Mario', completed_at: '2026-12-22T10:00:00.000Z', completion_note: 'Fatto',
  })
  const prio = sanitizeActionRequest({ type: 'issue.update_priority', resource_id: 'x1', input: { priority: 'alta' } })
  assert.deepEqual(buildIssuePatch(prio, 'Mario', '2026-12-22T10:00:00.000Z'), { urgency: 'alta' })
})

test('transizioni: il completato è terminale', () => {
  const done = sanitizeActionRequest({ type: 'issue.mark_done', resource_id: 'x1', input: {} })
  const waiting = sanitizeActionRequest({ type: 'issue.set_waiting_part', resource_id: 'x1', input: { part_name: 'Pezzo' } })
  assert.deepEqual(validateIssueTransition({ status: 'completata' }, done), { ok: false, reason: 'ALREADY_DONE' })
  assert.deepEqual(validateIssueTransition({ status: 'completata' }, waiting), { ok: false, reason: 'TERMINAL_RESOURCE' })
  assert.deepEqual(validateIssueTransition({ status: 'da_fare' }, done), { ok: true })
  assert.deepEqual(validateIssueTransition(null, done), { ok: false, reason: 'INVALID_RESOURCE' })
})

test('verifica post-scrittura sulle righe nuove', () => {
  const prio = sanitizeActionRequest({ type: 'issue.update_priority', resource_id: 'x1', input: { priority: 'media' } })
  assert.equal(verifyAppliedIssueAction({ urgency: 'normale' }, prio), true)
  assert.equal(verifyAppliedIssueAction({ urgency: 'alta' }, prio), false)
  const waiting = sanitizeActionRequest({ type: 'issue.set_waiting_part', resource_id: 'x1', input: { part_name: 'Valvola' } })
  assert.equal(verifyAppliedIssueAction({ status: 'attesa_pezzo', part_needed: 'Valvola' }, waiting), true)
  assert.equal(verifyAppliedIssueAction({ status: 'attesa_pezzo', part_needed: 'Altro' }, waiting), false)
  const done = sanitizeActionRequest({ type: 'issue.mark_done', resource_id: 'x1', input: {} })
  assert.equal(verifyAppliedIssueAction({ status: 'completata', completed_at: '2026-12-22T10:00:00.000Z' }, done), true)
  assert.equal(verifyAppliedIssueAction({ status: 'completata', completed_at: null }, done), false)
})

test('anteprima: prima/dopo con i campi di randapp.issues', () => {
  const row = { id: 'x1', hotel_id: 'hotelgio', room: '212', urgency: 'normale', category: 'Idraulica', status: 'da_fare', part_needed: null, completion_note: null, updated_at: '2026-12-22T09:00:00.000Z' }
  const a = sanitizeActionRequest({ type: 'issue.set_waiting_part', resource_id: 'x1', input: { part_name: 'Valvola' } })
  const preview = buildIssuePreview(row, a, 'Mario', '2026-12-22T10:00:00.000Z')
  assert.equal(preview.before.status, 'da_fare')
  assert.equal(preview.after.status, 'attesa_pezzo')
  assert.equal(preview.after.part_needed, 'Valvola')
  assert.equal(preview.before.room, '212')
  assert.equal(summarizeAction(a), 'Metti in attesa pezzo: Valvola')
})

test('definizioni azioni: tre sole azioni, tutte con approvazione', () => {
  assert.deepEqual(Object.keys(ACTION_DEFINITIONS).sort(), ['issue.mark_done', 'issue.set_waiting_part', 'issue.update_priority'])
  for (const def of Object.values(ACTION_DEFINITIONS)) assert.equal(def.approvalRequired, true)
})

// ---------------------------------------------------------------- fail-closed

test('gatewayGate: senza riga o con enabled diverso da true, il gateway è spento', () => {
  assert.equal(gatewayGate(null).enabled, false)
  assert.equal(gatewayGate(undefined).enabled, false)
  assert.equal(gatewayGate({}).enabled, false)
  assert.equal(gatewayGate({ enabled: false, auto_execute_low_risk: true }).enabled, false)
  assert.equal(gatewayGate({ enabled: true }).enabled, true)
  assert.equal(gatewayGate({ enabled: true }).autoExecuteLowRisk, false)
  assert.equal(gatewayGate(null).autoExecuteLowRisk, false)
})

test('gateway: prepare ed execute rifiutano a interruttore spento', () => {
  const src = fn('randai-action-gateway')
  assert.equal((src.match(/action_gateway_disabled/g) || []).length, 2)
  assert.match(src, /gatewayGate\(data\)/)
})

test('le quattro funzioni leggono e scrivono solo lo schema nuovo', () => {
  for (const name of ['randai-assistant', 'randai-action-gateway', 'randai-operational-priority', 'randai-issue-workspace']) {
    const src = fn(name)
    assert.match(src, /db: \{ schema: "randapp" \}/, `${name}: client senza schema randapp`)
    assert.doesNotMatch(src, /\.from\("segnalazioni"\)|\.from\("sensori_temperatura"\)|\.from\("maintenance_issues"\)|\.from\("interventi"\)/, `${name}: tabella legacy nel codice`)
  }
  assert.match(fn('randai-action-gateway'), /\.from\("issues"\)/)
  assert.match(fn('randai-operational-priority'), /\.from\("issues"\)/)
  assert.match(fn('randai-issue-workspace'), /\.from\("issues"\)/)
  assert.match(fn('randai-assistant'), /\.from\("issues"\)/)
  assert.match(fn('randai-assistant'), /\.from\("sensors"\)/)
})

test('assistant: nessuna chiamata OpenAI, diagnostica disattivata in modo pulito', () => {
  const src = fn('randai-assistant')
  assert.doesNotMatch(src, /OPENAI_API_KEY|api\.openai\.com/)
  assert.match(src, /diagnostic_disabled/)
})

// ---------------------------------------------------------------- moduli del cervello (invariati dall'originale)

test('query scope: intenti e sezioni come nell\u2019originale', () => {
  assert.equal(detectRandAIIntent('dove si trova la valvola?'), 'location')
  assert.equal(detectRandAIIntent('la temperatura in cantina?'), 'temperature')
  assert.equal(detectRandAISection('clima nella zona jazz'), 'jazz')
  assert.equal(detectRandAISection('clima nella zona wine'), 'wine')
  assert.equal(detectRandAISection('clima in cucina'), null)
})

test('hvac: scelta zona per camera e conclusione circuito spento (wine)', () => {
  const zones = [
    { zone_id: 'wine-1', hotel_id: 'hotelgio', section: 'wine', floor: null, circuit: 'W1', label: 'Cantina', room_numbers: [], switch_device_id: 'sw1', temperature_device_ids: ['t1'], active: true },
    { zone_id: 'jazz-1', hotel_id: 'hotelgio', section: 'jazz', floor: 1, circuit: 'J1', label: 'Jazz p1', room_numbers: [101], switch_device_id: 'sw2', temperature_device_ids: [], active: true },
  ]
  const picked = selectHvacZone(zones, 'camera 101 non fredda')
  assert.equal(picked.zone.zone_id, 'jazz-1')
  const diag = buildHvacDiagnostic({
    zone: zones[0], room: null, mode: 'cooling',
    sensors: [
      { device_id: 'sw1', nome: 'Relè cantina', temperatura: null, online: true, switch_state: 'off', in_allerta: false, aggiornato_il: new Date().toISOString() },
      { device_id: 't1', nome: 'Sonda cantina', temperatura: 14, online: true, switch_state: null, in_allerta: false, aggiornato_il: new Date().toISOString() },
    ],
  })
  assert.equal(diag.conclusion, 'circuit-off')
})

// ---------------------------------------------------------------- eval 6.4: messa a punto routing (Q6/Q7/Q11)

test('eval Q6: «acqua calda» con numero camera NON è una domanda di clima', () => {
  assert.equal(isRandAIClimateQuery('Camera 212 senza acqua calda, cosa controllo?'), false)
  assert.equal(isRandAIClimateQuery('Caldaia in blocco, errore E01: cosa faccio?'), false)
  assert.equal(isRandAIClimateQuery('Camera 212 è Jazz o Wine? E la 1101?'), false)
})

test('eval Q7: fan coil, aria condizionata e temperature SONO domande di clima', () => {
  assert.equal(isRandAIClimateQuery('Fan coil camera 305 non parte, cosa controllo?'), true)
  assert.equal(isRandAIClimateQuery('Aria condizionata in camera Jazz non raffredda, cosa controllo?'), true)
  assert.equal(isRandAIClimateQuery('Che temperatura c\u2019è in camera 305?'), true)
  // follow-up: il tema clima sta nel contesto, la camera nella domanda breve
  assert.equal(isRandAIClimateQuery('Aria condizionata non raffredda. Follow-up: e nella 305?'), true)
})

const EVAL_ZONES = [
  { zone_id: 'wine-p2-a2', hotel_id: 'hotelgio', section: 'wine', floor: 2, circuit: 'A2', label: 'Wine P2·A2', room_numbers: [212, 214], switch_device_id: 'sw212', temperature_device_ids: ['t212'], active: true },
  { zone_id: 'wine-p3-a1', hotel_id: 'hotelgio', section: 'wine', floor: 3, circuit: 'A1', label: 'Wine P3·A1', room_numbers: [305], switch_device_id: 'sw305', temperature_device_ids: ['t305'], active: true },
]
const diagFor = (query) => {
  const picked = selectHvacZone(EVAL_ZONES, query)
  assert.ok(picked?.zone, `zona non risolta per: ${query}`)
  return buildHvacDiagnostic({ zone: picked.zone, room: picked.room, mode: 'unknown', sensors: [] })
}

test('eval Q6 (routing): con «acqua calda 212» la diagnostica di zona è soppressa — resta no_approved_knowledge', () => {
  const scoped = scopeGuidanceForQuery({ query: 'Camera 212 senza acqua calda, cosa controllo?', hvacDiagnostic: diagFor('camera 212 senza acqua calda') })
  assert.equal(scoped.hvacDiagnostic, null)
})

test('eval Q7 (routing): con «fan coil 305» la diagnostica di zona è mantenuta', () => {
  const scoped = scopeGuidanceForQuery({ query: 'Fan coil camera 305 non parte, cosa controllo?', hvacDiagnostic: diagFor('fan coil camera 305') })
  assert.ok(scoped.hvacDiagnostic)
  assert.equal(scoped.hvacDiagnostic.zone_id, 'wine-p3-a1')
})

test('eval Q11: la richiesta di completamento è un\u2019azione, non una domanda di conoscenza', () => {
  assert.equal(isRandAIActionRequest('Ho completato in camera 214: segni tu la segnalazione come completata?'), true)
  assert.equal(isRandAIActionRequest('Puoi segnare la segnalazione della 214 come completata?'), true)
  assert.equal(isRandAIActionRequest('Mettila in attesa ricambio, per favore'), true)
  // domande di conoscenza sullo stesso vocabolario: NON sono azioni
  assert.equal(isRandAIActionRequest('Cosa significa «segnalazione in attesa ricambio»?'), false)
  assert.equal(isRandAIActionRequest('Come si segna una segnalazione come completata?'), false)
  assert.equal(isRandAIActionRequest('Fan coil camera 305 non parte, cosa controllo?'), false)
  // e il routing non risponde a un\u2019azione con la diagnostica di zona della sua camera
  const scoped = scopeGuidanceForQuery({ query: 'Ho completato in camera 214: segni tu la segnalazione come completata?', hvacDiagnostic: diagFor('camera 214') })
  assert.equal(scoped.hvacDiagnostic, null)
})

test('assistant: gate clima sulla diagnostica e rifiuto pulito per le richieste di azione', () => {
  const src = fn('randai-assistant')
  assert.match(src, /isRandAIClimateQuery\(effectiveQuery\)/)
  assert.match(src, /isRandAIActionRequest\(effectiveQuery\)/)
  assert.match(src, /reason: "actions_not_enabled"/)
})

// ---------------------------------------------------------------- eval 6.4: pertinenza tematica procedure (Q6, secondo aggancio)

// Fixture con la forma delle 3 procedure approvate Hotel Giò dell'eval 6.4, incluse
// le keyword deboli (camera/numero/sezione) che agganciavano «acqua calda 212».
const EVAL_PROCEDURES = [
  { title: 'Jazz - aria condizionata non raffredda', category: 'Climatizzazione', area: 'Jazz', symptom: 'non raffredda', keywords: ['jazz', 'aria condizionata', 'non raffredda', 'camera'] },
  { title: 'riconoscimento camere Jazz e Wine', category: 'Camere', area: 'Jazz e Wine', symptom: null, keywords: ['jazz', 'wine', 'camera', 'camere', '212', '1101'] },
  { title: 'Wine - controllo display e accesso al motore climatizzazione', category: 'Climatizzazione', area: 'Wine', symptom: null, keywords: ['wine', 'display', 'motore', 'climatizzazione', 'temperature'] },
]
const bestProcedure = (query) => EVAL_PROCEDURES
  .map((procedure) => ({ procedure, score: scoreRandAIProcedure(procedure, query) }))
  .filter((entry) => entry.score > 0)
  .sort((a, b) => b.score - a.score)[0]?.procedure ?? null

test('eval Q6 (procedure): «acqua calda 212» non aggancia la procedura di numerazione', () => {
  const query = 'Camera 212 senza acqua calda, cosa controllo?'
  for (const procedure of EVAL_PROCEDURES) assert.equal(scoreRandAIProcedure(procedure, query), 0, procedure.title)
  assert.equal(bestProcedure(query), null)
  // e il routing non la presenta: senza altra conoscenza resta no_approved_knowledge
  const scoped = scopeGuidanceForQuery({ query, procedure: EVAL_PROCEDURES[1] })
  assert.equal(scoped.procedure, null)
})

test('eval Q2 (procedure): il riconoscimento camere resta per le domande di numerazione', () => {
  assert.equal(bestProcedure('Camera 212 è Jazz o Wine? E la 1101?')?.title, 'riconoscimento camere Jazz e Wine')
  assert.equal(bestProcedure('La 212 è Wine?')?.title, 'riconoscimento camere Jazz e Wine')
  assert.equal(bestProcedure('Numerazione camere Jazz e Wine: come le riconosco?')?.title, 'riconoscimento camere Jazz e Wine')
  const scoped = scopeGuidanceForQuery({ query: 'Camera 212 è Jazz o Wine? E la 1101?', procedure: EVAL_PROCEDURES[1] })
  assert.equal(scoped.procedure?.title, 'riconoscimento camere Jazz e Wine')
})

test('eval Q1/Q3 (procedure): le procedure clima restano agganciate dal tema, non dalla camera', () => {
  assert.equal(bestProcedure('Aria condizionata in camera Jazz non raffredda, cosa controllo?')?.title, 'Jazz - aria condizionata non raffredda')
  assert.equal(bestProcedure('Climatizzazione Wine: dove guardo le temperature prima del tetto?')?.title, 'Wine - controllo display e accesso al motore climatizzazione')
})

test('procedure: altro tema con numero camera non aggancia nulla, tema pertinente sì', () => {
  // vicino a Q6: idraulica/serratura con numero camera, nessuna conoscenza approvata
  assert.equal(bestProcedure('Camera 305: la doccia perde e la serratura è bloccata, cosa controllo?'), null)
  assert.equal(bestProcedure('Caldaia in blocco, errore E01: cosa faccio?'), null)
  assert.equal(bestProcedure('Cosa significa «segnalazione in attesa ricambio»?'), null)
  // pertinente: il tema display/motore aggancia la procedura Wine anche con camera
  assert.equal(bestProcedure('Display Wine spento in camera 212, cosa controllo?')?.title, 'Wine - controllo display e accesso al motore climatizzazione')
})

test('eval Q6 (sensori): «acqua calda» non è contesto sensori, clima e sensori sì', () => {
  assert.equal(isRandAISensorContextQuery('Camera 212 senza acqua calda, cosa controllo?'), false)
  assert.equal(isRandAISensorContextQuery('Fan coil camera 305 non parte, cosa controllo?'), true)
  assert.equal(isRandAISensorContextQuery('Che temperatura c’è in camera 305?'), true)
  assert.equal(isRandAISensorContextQuery('I sensori Jazz sono online?'), true)
  const sensors = [{ zone: 'Wine P2', semantic_label: 'Wine' }]
  assert.deepEqual(scopeGuidanceForQuery({ query: 'Camera 212 senza acqua calda, cosa controllo?', sensors }).sensors, [])
  assert.equal(scopeGuidanceForQuery({ query: 'Fan coil camera 305 non parte, cosa controllo?', sensors }).sensors.length, 1)
})

test('assistant: pertinenza tematica procedure e gate sensori nel routing', () => {
  const src = fn('randai-assistant')
  assert.match(src, /scoreRandAIProcedure\(procedure, effectiveQuery\)/)
  assert.match(src, /isRandAISensorContextQuery\(effectiveQuery\)/)
  assert.match(src, /randAIQueryTopicWords\(effectiveQuery\)/)
  assert.doesNotMatch(src, /function scoreProcedure/)
})
