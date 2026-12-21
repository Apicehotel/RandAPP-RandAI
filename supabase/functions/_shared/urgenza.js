// Logica pura dell'invio WhatsApp delle urgenze (testabile in Node): variabili del modello, nota, telefoni.
// Il modello è «richiesta_urgente_manutenzione_v2» (categoria Utility, approvato da Meta): funziona anche
// fuori dalla finestra di 24 ore. Variabili: {{1}} mittente, {{2}} «(ora di creazione) nota».
// NON passare alla v3: Meta l'ha riclassificata Marketing e Twilio blocca la consegna (errore 63049).
// Storia: PR HotelGio #49 e funzione send-urgenza-whatsapp v7 su HotelGio.
import { romeTime } from './notify.js'

export const URGENZA_TEMPLATE_SID_DEFAULT = 'HXea170a7750d810c2ff91c2a48689ce4f'

export const isContentSid = (v) => /^HX[0-9a-f]{32}$/i.test(String(v || ''))

// Nota come la compone HotelGio: per i solleciti il testo è preceduto da «PROMEMORIA n/3 - »;
// il totale è tagliato a 255 caratteri. Gli a capo diventano spazi: WhatsApp non li accetta nelle variabili.
export function urgenzaNote(nota, promemoria = 0) {
  const n = Math.max(0, Math.floor(Number(promemoria) || 0))
  const prefix = n > 0 ? `PROMEMORIA ${n}/3 - ` : ''
  return (prefix + String(nota ?? '')).replace(/\s+/g, ' ').trim().slice(0, 255)
}

// Variabili del modello v2. L'ora è quella di CREAZIONE dell'urgenza (Europe/Rome), anche nei promemoria:
// chi riceve deve capire da quanto tempo la richiesta è aperta, non quando è partito il sollecito.
export function urgenzaVariables({ mittente, nota, promemoria = 0, createdAt } = {}) {
  const from = String(mittente || '').replace(/\s+/g, ' ').trim().slice(0, 60)
  return {
    '1': from || 'Reception',
    '2': `(${romeTime(createdAt || new Date().toISOString())}) ${urgenzaNote(nota, promemoria)}`,
  }
}

// Nei risultati dell'invio il numero si mostra mascherato: la risposta della funzione gira nei log
// e nei sistemi che la chiamano (DB/cron), non deve spargere numeri completi.
export const maskPhone = (phone) => {
  const d = String(phone || '').replace(/\D/g, '')
  return d ? `***${d.slice(-3)}` : ''
}
