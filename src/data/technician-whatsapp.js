import { supabase, functionsUrl } from '../lib/supabase.js'
import { publicKey } from '../lib/supabase.js'

// Chiamata WhatsApp automatica al tecnico (Fase 4-bis, F1): la funzione
// `randapp-technician-whatsapp` invia il modello approvato (testo o foto) e registra
// l'attesa di risposta. Qui vive solo la rete, con la sessione vera dell'app
// (stesso schema del client RandAI).
export async function callTechnicianWhatsApp(hotelId, issueId, technicianId) {
  if (!functionsUrl) throw new Error('App non configurata: manca l\'indirizzo del server')
  const { data } = await supabase.auth.getSession()
  const token = data?.session?.access_token
  if (!token) throw new Error('Sessione scaduta: rientra con il PIN')
  let res
  try {
    res = await fetch(`${functionsUrl}/randapp-technician-whatsapp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', apikey: publicKey, Authorization: `Bearer ${token}` },
      body: JSON.stringify({ hotel_id: hotelId, issue_id: issueId, technician_id: technicianId }),
    })
  } catch {
    throw new Error('Connessione assente. Riprova.')
  }
  const payload = await res.json().catch(() => null)
  if (!res.ok || !payload?.ok) throw new Error(payload?.error || 'Chiamata WhatsApp non riuscita')
  return payload
}
