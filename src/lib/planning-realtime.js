import { useEffect } from 'react'
import { supabase } from './supabase.js'

// Planning in tempo reale (migrazione 0062): quando un collega modifica un lavoro
// o una prenotazione della stessa struttura, le schermate Planning aperte si
// ricaricano da sole. Il server consegna solo le righe che l'utente può leggere
// (policy di vista per struttura); qui si filtra comunque per hotel_id.
export const PLANNING_REALTIME_TABLES = ['planning_works', 'planning_work_days', 'sale_bookings']

let seq = 0

// Sottoscrive le modifiche del planning di UNA struttura e richiama onChange a
// ogni cambiamento (con una breve attesa, per raggruppare gli eventi ravvicinati).
// Restituisce la funzione per chiudere la sottoscrizione.
export function subscribePlanning(hotelId, onChange) {
  if (!supabase || !hotelId) return () => {}
  let timer = null
  const fire = () => {
    clearTimeout(timer)
    timer = setTimeout(() => onChange(), 250)
  }
  const channel = supabase.channel(`planning:${hotelId}:${++seq}`)
  for (const table of PLANNING_REALTIME_TABLES) {
    channel.on('postgres_changes', { event: '*', schema: 'randapp', table, filter: `hotel_id=eq.${hotelId}` }, fire)
  }
  channel.subscribe()
  return () => {
    clearTimeout(timer)
    supabase.removeChannel(channel)
  }
}

// Hook: ricarica la schermata quando il planning della struttura cambia altrove.
export function usePlanningRealtime(hotelId, reload) {
  useEffect(() => subscribePlanning(hotelId, reload), [hotelId, reload])
}
