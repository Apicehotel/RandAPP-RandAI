// Classificazione DETERMINISTICA delle risposte WhatsApp del tecnico (Fase 4-bis, 4b.3).
// Decisione D1 (2026-12-22): niente AI — parole chiave e orario esplicito; in dubbio vince
// 'reply' (il testo resta nella nota dell'evento e lo legge il personale). Su HotelGio la
// stessa classificazione la faceva un modello AI: qui le categorie sono le stesse
// (conferma con/senza orario, rifiuto, altro), ma le regole sono ispezionabili e provate.
// Parte pura: niente rete né database. L'inbound la usa solo per i tecnici con una
// chiamata in attesa; gli altri messaggi seguono il percorso normale.

const strip = (s) => String(s ?? '')
  .normalize('NFD').replace(/[̀-ͯ]/g, '') // via gli accenti: «sarò» → «saro»
  .toLowerCase().replace(/['']/g, "'").replace(/\s+/g, ' ').trim()

// Orario esplicito: «15:30», «15.30», «alle 15», «ore 9». Restituisce 'HH:MM' o null.
export function replyTime(body) {
  const t = strip(body)
  const hm = /\b([01]?\d|2[0-3])[:.]([0-5]\d)\b/.exec(t)
  if (hm) return `${hm[1].padStart(2, '0')}:${hm[2]}`
  const h = /\b(?:alle|ore)\s+([01]?\d|2[0-3])\b/.exec(t)
  if (h) return `${h[1].padStart(2, '0')}:00`
  return null
}

const REFUSALS = [
  'non posso', 'non riesco', 'non sono disponibile', 'non disponibile', 'non vengo',
  'non ce la faccio', 'impossibile', 'rifiuto', 'non ho tempo', 'sono impegnato',
  'non sono in zona', 'sono fuori zona', 'sono in ferie',
]
const CONFIRMS = [
  'ok', 'va bene', 'confermo', 'confermato', 'arrivo', 'vengo', 'passo', 'ci sono',
  "d'accordo", 'perfetto', 'certamente', 'volentieri', 'saro li', 'saro da voi',
  'intervengo', 'me ne occupo', 'preso in carico',
]

// Esito: { outcome: 'confirmed' | 'refused' | 'reply', time: 'HH:MM' | null }.
// Regole, in ordine:
//  1. rifiuto esplicito SENZA una conferma → 'refused' («Non posso alle 15» è un rifiuto:
//     l'orario resta nel testo che legge il personale, non diventa un appuntamento);
//  2. conferma esplicita OPPURE un orario da solo → 'confirmed' (con l'orario, se c'è);
//     «Non posso prima delle 15, arrivo alle 15:30» contiene una conferma → confirmed;
//  3. tutto il resto → 'reply'.
export function classifyTechnicianReply(body) {
  const t = strip(body)
  const time = replyTime(t)
  if (!t) return { outcome: 'reply', time: null }
  const refused = REFUSALS.some((p) => t.includes(p)) || t === 'no' || /^no[.! ]*$/.test(t)
  const confirmed = CONFIRMS.some((p) => new RegExp(`(^|[^a-z])${p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}([^a-z]|$)`).test(t))
  if (refused && !confirmed) return { outcome: 'refused', time: null }
  if (confirmed || time) return { outcome: 'confirmed', time }
  return { outcome: 'reply', time: null }
}

// Istante ISO dell'orario di arrivo: OGGI (giorno di Roma) all'ora indicata.
// L'offset di Europe/Rome si ricava dalla data stessa (CET/CEST), senza tabelle.
export function arrivalIsoFor(time, now = new Date()) {
  const [h, m] = String(time || '').split(':').map(Number)
  if (!Number.isFinite(h) || !Number.isFinite(m)) return null
  const parts = {}
  for (const p of new Intl.DateTimeFormat('en-US', { timeZone: 'Europe/Rome', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(now)) {
    parts[p.type] = p.value
  }
  const wallAsUtc = Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day), h, m)
  // Offset di Roma in quel giorno: differenza tra l'ora di parete di Roma e UTC, misurata a mezzogiorno UTC.
  const probe = new Date(Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day), 12, 0))
  const romeWall = {}
  for (const p of new Intl.DateTimeFormat('en-US', { timeZone: 'Europe/Rome', hour: '2-digit', minute: '2-digit', hour12: false }).formatToParts(probe)) {
    romeWall[p.type] = p.value
  }
  const offsetMs = ((Number(romeWall.hour) % 24) * 60 + Number(romeWall.minute) - 12 * 60) * 60_000
  return new Date(wallAsUtc - offsetMs).toISOString()
}
