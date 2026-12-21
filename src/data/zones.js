import { supabase } from '../lib/supabase.js'

// Zone da verificare (migrazione 0046): zone scritte a mano e non presenti nel catalogo
// della struttura (randapp.hotel_locations, l'unica fonte camere/zone).
// Elenco e rimozione passano dalle funzioni del server, che chiedono admin.access.

export async function listZonesToVerify(hotelId) {
  const { data, error } = await supabase.rpc('zone_da_verificare_elenco', { p_hotel: hotelId })
  if (error) throw new Error('Impossibile leggere le zone da verificare')
  return data || []
}

export async function deleteZoneToVerify(hotelId, chiave) {
  const { error } = await supabase.rpc('zona_da_verificare_elimina', { p_hotel: hotelId, p_chiave: chiave })
  if (error) throw new Error('Impossibile togliere la zona dall\'elenco')
}

// Registra una zona nuova (come registraZonaNuova di HotelGio): non blocca mai il
// salvataggio della segnalazione/intervento — gli errori si ignorano, al massimo si annotano.
export function registerNewZone(hotelId, testo, utente) {
  supabase
    .rpc('zona_da_verificare_registra', { p_hotel: hotelId, p_testo: testo, p_utente: utente || null, p_fonte: 'app' })
    .then(({ error }) => { if (error) console.error('zona da verificare:', error) })
    .catch((e) => console.error('zona da verificare:', e))
}
