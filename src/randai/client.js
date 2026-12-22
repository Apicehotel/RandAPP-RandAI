// Collegamento al servizio RandAI: la chat chiama la funzione `randai-assistant`
// (il «cervello», sola lettura) con la sessione vera dell'app; le azioni passano
// dalla funzione `randai-action-gateway` (le «mani»: prepare → conferma → execute).
// La traduzione dei payload e i messaggi stanno nella parte pura `src/lib/randai.js`;
// qui vive solo la rete. Ogni scambio della chat è registrato con `logAi`
// (feature `randai_chat`, source = quella restituita dalla funzione).
import { supabase, functionsUrl, publicKey } from '../lib/supabase.js'
import { logAi } from '../data/ai.js'
import { logError } from '../lib/errorlog.js'
import {
  buildAssistantRequest, formatAssistantReply, assistantErrorMessage,
  buildPrepareRequest, gatewayErrorMessage,
} from '../lib/randai.js'

async function sessionToken() {
  const { data } = await supabase.auth.getSession()
  const token = data?.session?.access_token
  if (!token) {
    const e = new Error('Sessione scaduta: rientra con il PIN')
    e.code = 'unauthorized'
    e.status = 401
    throw e
  }
  return token
}

// POST a una funzione RandAI con la sessione dell'utente. Gli errori escono come
// Error con `.code` (codice reale della funzione) e `.status`, così ogni chiamante
// li traduce con la sua mappa messaggi.
async function postFunction(name, body) {
  if (!functionsUrl) {
    const e = new Error('App non configurata: manca l\u2019indirizzo del server')
    e.code = 'not_configured'
    throw e
  }
  const token = await sessionToken()
  let res
  try {
    res = await fetch(`${functionsUrl}/${name}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', apikey: publicKey, Authorization: `Bearer ${token}` },
      body: JSON.stringify(body),
    })
  } catch {
    const e = new Error('Connessione assente. Riprova.')
    e.code = 'network'
    throw e
  }
  const payload = await res.json().catch(() => null)
  if (!res.ok || !payload?.ok) {
    const e = new Error(payload?.error || `HTTP ${res.status}`)
    e.code = payload?.error || null
    e.status = res.status
    e.payload = payload
    throw e
  }
  return payload
}

// Firma storica del guscio: restituisce la risposta come stringa.
export async function askRandAI(args) {
  const { text } = await askRandAIDetailed(args)
  return text
}

// Come askRandAI, ma espone anche il payload strutturato della funzione:
// alla console serve per i bersagli azione (scheda di conferma del gateway).
export async function askRandAIDetailed({ hotelId, messages }) {
  const request = buildAssistantRequest({ hotelId, messages })
  if (!request) throw new Error('Scrivi una domanda prima di inviare.')
  const started = Date.now()
  let payload
  try {
    payload = await postFunction('randai-assistant', request)
  } catch (e) {
    logError('randai', `assistant: ${e.code || e.message}`)
    throw new Error(assistantErrorMessage(e.code, e.status))
  }
  const text = formatAssistantReply(payload)
  void logAi(hotelId, {
    feature: 'randai_chat',
    source: payload.source || (payload.found ? 'randai_assistant' : (payload.reason || 'no_approved_knowledge')),
    input: { query: request.query },
    output: { text },
    latency: Date.now() - started,
  })
  return { text, payload }
}

// ------------------------------------------------------------- azioni (gateway)

// Prepara un'azione: la funzione restituisce il piano con anteprima e scadenza.
// La scheda di conferma in console mostra il piano e chiede Approva/Rifiuta.
export async function prepareRandAIAction({ hotelId, actionType, issueId, input } = {}) {
  const request = buildPrepareRequest({ hotelId, actionType, issueId, input })
  if (!request) throw new Error('Azione non valida.')
  try {
    const payload = await postFunction('randai-action-gateway', request)
    return payload.plan
  } catch (e) {
    throw new Error(gatewayErrorMessage(e.code, e.status))
  }
}

// Esegue un'azione approvata. L'esito porta `verified`: la verifica post-scrittura
// fatta dalla funzione stessa sulla segnalazione riletta.
export async function executeRandAIAction({ hotelId, approvalId } = {}) {
  try {
    return await postFunction('randai-action-gateway', { operation: 'execute', hotel_id: hotelId, approval_id: approvalId })
  } catch (e) {
    const err = new Error(gatewayErrorMessage(e.code, e.status))
    err.code = e.code
    throw err
  }
}

// Rifiuta un'azione preparata: l'approvazione viene chiusa e registrata in audit.
export async function rejectRandAIAction({ hotelId, approvalId } = {}) {
  try {
    return await postFunction('randai-action-gateway', { operation: 'reject', hotel_id: hotelId, approval_id: approvalId })
  } catch (e) {
    throw new Error(gatewayErrorMessage(e.code, e.status))
  }
}
