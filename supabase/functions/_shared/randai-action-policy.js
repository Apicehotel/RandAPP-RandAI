// Politica delle azioni RandAI (le «mani»): definizioni, anteprime, patch e verifiche.
// Port della `_shared/randai-action-policy.js` di MultiHotel, adattata allo schema nuovo:
// le azioni lavorano su `randapp.issues` (non più `segnalazioni`) e i valori sono quelli
// nuovi — urgenza bassa/normale/alta/urgente, stato da_fare/tecnico/attesa_pezzo/completata.
// Mappe valori dal piano Passo 6: urgenza `media` → `normale` (accettata in ingresso per i
// vecchi payload e normalizzata), stato `waiting` → `attesa_pezzo`, `done` → `completata`.
// Permessi: su MultiHotel il gateway cercava (modulo, azione, allowed) in una
// `role_permissions` diversa; qui i permessi sono stringhe puntate (`issues.update`, ...)
// e la riga presente = permesso concesso. Le tre azioni originali (edit / take_charge /
// complete sul modulo issues) collassano quindi tutte su `issues.update`, l'unico permesso
// di modifica segnalazioni del nuovo modello. Campi senza corrispondente in `issues`
// (attesa_da/attesa_dal di `segnalazioni`) non vengono più scritti: attore e tempi delle
// azioni restano comunque registrati in approvazioni e audit del gateway.
const clean = (value, max = 500) => String(value ?? '').trim().slice(0, max)

export const ACTION_DEFINITIONS = Object.freeze({
  'issue.update_priority': Object.freeze({
    resourceType: 'issue',
    module: 'issues',
    permission: 'issues.update',
    risk: 'MEDIUM',
    approvalRequired: true,
  }),
  'issue.set_waiting_part': Object.freeze({
    resourceType: 'issue',
    module: 'issues',
    permission: 'issues.update',
    risk: 'MEDIUM',
    approvalRequired: true,
  }),
  'issue.mark_done': Object.freeze({
    resourceType: 'issue',
    module: 'issues',
    permission: 'issues.update',
    risk: 'HIGH',
    approvalRequired: true,
  }),
})

export function getActionDefinition(type) {
  return ACTION_DEFINITIONS[clean(type, 120)] || null
}

// Fail-closed: senza una riga di impostazioni esplicita e accesa, il gateway è spento.
export function gatewayGate(settings) {
  return {
    enabled: settings?.enabled === true,
    autoExecuteLowRisk: settings?.auto_execute_low_risk === true,
  }
}

// Mappa urgenze in ingresso: accetta i valori nuovi e il vecchio `media` (→ `normale`).
export function normalizeUrgency(value) {
  const priority = clean(value, 20).toLowerCase()
  if (priority === 'media') return 'normale'
  return ['bassa', 'normale', 'alta', 'urgente'].includes(priority) ? priority : null
}

export function sanitizeActionRequest(input) {
  if (!input || typeof input !== 'object') return null
  const type = clean(input.type, 120)
  const resourceId = clean(input.resource_id || input.resourceId, 120)
  const definition = getActionDefinition(type)
  if (!definition || !resourceId) return null
  const raw = input.input && typeof input.input === 'object' ? input.input : {}
  let actionInput = {}
  if (type === 'issue.update_priority') {
    const priority = normalizeUrgency(raw.priority)
    if (!priority) return null
    actionInput = { priority }
  } else if (type === 'issue.set_waiting_part') {
    const partName = clean(raw.part_name || raw.partName, 180)
    if (!partName) return null
    actionInput = { partName }
  } else if (type === 'issue.mark_done') {
    actionInput = { completionNote: clean(raw.completion_note || raw.completionNote, 800) || null }
  }
  return { type, resourceId, input: actionInput, definition }
}

export function buildIssuePatch(action, actorName, nowIso) {
  if (!action) throw new TypeError('action is required')
  if (action.type === 'issue.update_priority') return { urgency: action.input.priority }
  if (action.type === 'issue.set_waiting_part') return {
    status: 'attesa_pezzo',
    part_needed: action.input.partName,
  }
  if (action.type === 'issue.mark_done') {
    const patch = {
      status: 'completata',
      completed_by_name: actorName || 'RandAI Action Gateway',
      completed_at: nowIso,
    }
    if (action.input.completionNote) patch.completion_note = action.input.completionNote
    return patch
  }
  throw new Error('unsupported_action')
}

export function buildIssuePreview(row, action, actorName, nowIso) {
  const before = {
    id: row.id,
    hotel_id: row.hotel_id,
    room: row.room,
    urgency: row.urgency,
    category: row.category,
    status: row.status,
    part_needed: row.part_needed || null,
    completion_note: row.completion_note || null,
    updated_at: row.updated_at,
  }
  const patch = buildIssuePatch(action, actorName, nowIso)
  return { before, patch, after: { ...before, ...patch } }
}

export function validateIssueTransition(row, action) {
  if (!row || !action) return { ok: false, reason: 'INVALID_RESOURCE' }
  if (action.type === 'issue.mark_done' && row.status === 'completata') return { ok: false, reason: 'ALREADY_DONE' }
  if (action.type === 'issue.set_waiting_part' && row.status === 'completata') return { ok: false, reason: 'TERMINAL_RESOURCE' }
  return { ok: true }
}

export function verifyAppliedIssueAction(row, action) {
  if (!row) return false
  if (action.type === 'issue.update_priority') return row.urgency === action.input.priority
  if (action.type === 'issue.set_waiting_part') return row.status === 'attesa_pezzo' && row.part_needed === action.input.partName
  if (action.type === 'issue.mark_done') return row.status === 'completata' && Boolean(row.completed_at)
  return false
}

export function summarizeAction(action) {
  if (action.type === 'issue.update_priority') return `Cambia urgenza in ${action.input.priority}`
  if (action.type === 'issue.set_waiting_part') return `Metti in attesa pezzo: ${action.input.partName}`
  if (action.type === 'issue.mark_done') return 'Segna la segnalazione come completata'
  return action.type
}
