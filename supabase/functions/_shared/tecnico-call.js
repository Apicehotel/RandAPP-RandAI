// Piano di chiamata WhatsApp al tecnico esterno (Fase 4-bis, flusso F1): parte pura,
// senza rete né database — la funzione `randapp-technician-whatsapp` legge le righe e
// poi applica questo piano. I SID dei modelli stanno nella configurazione del canale
// (migration 0053, decisione D2): qui arrivano già letti e si sceglie testo o foto.
// Modelli approvati (account Twilio unico): testo {{1}} camera · {{2}} problema;
// foto aggiunge {{3}} indirizzo pubblico della foto (bucket foto-tecnici, decisione D3).
import { isContentSid } from './urgenza.js'

// WhatsApp non accetta a capo, tab o spazi ripetuti dentro le variabili, né variabili vuote.
const oneLine = (s, n) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, n)

// mediaUrl nullo → modello testo. Se la foto c'è ma il suo modello non è configurato,
// si ripiega sul testo (la chiamata parte comunque); se manca anche il testo → null.
export function technicianCallPlan({ textSid, photoSid, room, problem, mediaUrl }) {
  const base = {
    '1': oneLine(room, 60) || 'struttura',
    '2': oneLine(problem, 300) || 'Intervento di manutenzione',
  }
  if (mediaUrl && isContentSid(photoSid)) {
    return { kind: 'foto', contentSid: String(photoSid), variables: { ...base, '3': oneLine(mediaUrl, 600) } }
  }
  if (isContentSid(textSid)) return { kind: 'testo', contentSid: String(textSid), variables: base }
  return null
}

// Nome file per la foto nel bucket: estensione dal tipo dell'immagine. Null se non è un tipo ammesso.
export function photoFileName(mime, stamp) {
  const ext = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' }[String(mime || '').toLowerCase()] || null
  return ext ? `foto-${stamp}.${ext}` : null
}

// Data URL (come sta in randapp.issue_photos) → { mime, bytes }. Null se non è un'immagine valida.
export function parsePhotoDataUrl(dataUrl) {
  const m = /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=\s]+)$/.exec(String(dataUrl || ''))
  if (!m) return null
  try {
    const bin = atob(m[2].replace(/\s+/g, ''))
    const bytes = new Uint8Array(bin.length)
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
    return bytes.length ? { mime: m[1], bytes } : null
  } catch {
    return null
  }
}
