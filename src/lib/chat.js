// Logica pura (testabile) della chat interna (migrazione 0064):
// titoli, anteprime, conteggi non letti e unione dei messaggi.
// I dati veri li danno le RPC (src/data/chat.js); qui niente rete.

// Titolo della conversazione nell'elenco: per il canale il nome della struttura,
// per le DM il nome del collega, per i gruppi il nome scelto alla creazione
// (li restituisce già chat_threads_list).
export const threadTitle = (t) => {
  if (t?.kind === 'channel') return `Canale · ${t.title || 'Struttura'}`
  if (t?.kind === 'gruppo') return t.title || 'Gruppo'
  return t?.title || 'Collega'
}

// Anteprima dell'ultimo messaggio: «Tu: …» se l'ho scritto io; in canale e
// gruppi «Nome: …» con il nome di chi ha scritto (stile WhatsApp), tagliata a 90.
// Foto e vocali senza didascalia si annunciano col tipo; i messaggi eliminati
// col segnaposto (la lista server azzera corpo e tipo per gli eliminati).
export function previewOf(t, myId) {
  if (!t?.last_at) return 'Nessun messaggio ancora'
  if (!t.last_kind) return 'Messaggio eliminato'
  const raw = t.last_kind === 'photo' ? (t.last_body || 'Foto')
    : t.last_kind === 'voice' ? (t.last_body || 'Messaggio vocale')
    : (t.last_body || '')
  const body = String(raw).replace(/\s+/g, ' ').trim()
  const cut = body.length > 90 ? `${body.slice(0, 90)}…` : body
  if (t.last_sender_id === myId) return `Tu: ${cut}`
  if ((t.kind === 'channel' || t.kind === 'gruppo') && t.last_sender_name) return `${t.last_sender_name}: ${cut}`
  return cut
}

// Emoji delle reazioni (set fisso: lo stesso del vincolo in tabella e della RPC).
export const CHAT_EMOJIS = ['👍', '❤️', '😂', '😮', '😢', '🙏']

// Filtro dell'elenco conversazioni per nome (struttura, collega, gruppo).
export function filterThreads(threads, query) {
  const q = String(query || '').trim().toLowerCase()
  if (!q) return threads || []
  return (threads || []).filter((t) => threadTitle(t).toLowerCase().includes(q))
}

// Testo breve di un messaggio per citazioni e risultati di ricerca.
export function quoteText(m) {
  if (!m) return ''
  if (m.deleted_at || m.q_deleted) return 'Messaggio eliminato'
  if (m.kind === 'photo') return m.body ? `Foto: ${m.body}` : 'Foto'
  if (m.kind === 'voice') return 'Messaggio vocale'
  const body = String(m.body || '').replace(/\s+/g, ' ').trim()
  return body.length > 90 ? `${body.slice(0, 90)}…` : body
}

// Ricevuta di lettura DM: «Letto» se il segno dell'altro copre il messaggio.
export const receiptLabel = (msg, otherReadAt) =>
  otherReadAt && msg?.created_at && msg.created_at <= otherReadAt ? 'Letto' : 'Inviato'

// Durata dei vocali: 0:32.
export function formatSeconds(total) {
  const s = Math.max(0, Math.round(Number(total) || 0))
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
}

// Totale dei non letti sulle conversazioni visibili (badge).
export const totalUnread = (threads) => (threads || []).reduce((n, t) => n + (t.unread || 0), 0)

// Unione di due elenchi di messaggi senza doppioni, in ordine cronologico crescente.
// Lo storico arriva dal server in ordine discendente: qui si normalizza tutto.
export function mergeMessages(current, incoming) {
  const byId = new Map()
  for (const m of current || []) byId.set(m.id, m)
  for (const m of incoming || []) byId.set(m.id, m)
  return [...byId.values()].sort((a, b) =>
    a.created_at === b.created_at ? String(a.id).localeCompare(String(b.id)) : a.created_at < b.created_at ? -1 : 1)
}

const dayOf = (iso) => {
  const d = new Date(iso)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

export const dayLabel = (iso, now = new Date()) => {
  const key = dayOf(iso)
  if (key === dayOf(now.toISOString())) return 'Oggi'
  const yesterday = new Date(now.getTime() - 86400e3)
  if (key === dayOf(yesterday.toISOString())) return 'Ieri'
  return new Date(iso).toLocaleDateString('it-IT', { weekday: 'long', day: 'numeric', month: 'long' })
}

// Inserisce i separatori di giorno in un elenco crescente di messaggi:
// [{ type: 'day', key, label } | { type: 'msg', msg }].
export function withDaySeparators(messages, now = new Date()) {
  const out = []
  let lastDay = null
  for (const msg of messages || []) {
    const key = dayOf(msg.created_at)
    if (key !== lastDay) {
      out.push({ type: 'day', key, label: dayLabel(msg.created_at, now) })
      lastDay = key
    }
    out.push({ type: 'msg', msg })
  }
  return out
}

export const messageTime = (iso) =>
  iso ? new Date(iso).toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit' }) : ''

// Ora breve per l'elenco conversazioni: ora se oggi, data breve altrimenti.
export function threadTime(iso, now = new Date()) {
  if (!iso) return ''
  return dayOf(iso) === dayOf(now.toISOString())
    ? messageTime(iso)
    : new Date(iso).toLocaleDateString('it-IT', { day: '2-digit', month: '2-digit' })
}
