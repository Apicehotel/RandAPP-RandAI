import { useEffect } from 'react'
import { supabase } from './supabase.js'

// Chat in tempo reale (migrazioni 0064 e 0067): quando un collega scrive nella
// stessa struttura, o mette/toglie una reazione, le schermate Chat aperte si
// ricaricano da sole. Stesso disegno del planning (0062): il server consegna
// solo le righe che l'utente può leggere (policy di lettura per
// conversazione); qui si filtra comunque per hotel_id.
export const CHAT_REALTIME_TABLES = ['chat_messages', 'chat_reactions']

let seq = 0

// Sottoscrive i messaggi della struttura e richiama onChange a ogni novità
// (con una breve attesa, per raggruppare gli eventi ravvicinati).
// Restituisce la funzione per chiudere la sottoscrizione.
export function subscribeChat(hotelId, onChange) {
  if (!supabase || !hotelId) return () => {}
  let timer = null
  const fire = () => {
    clearTimeout(timer)
    timer = setTimeout(() => onChange(), 250)
  }
  const channel = supabase.channel(`chat:${hotelId}:${++seq}`)
  channel.on('postgres_changes', { event: 'INSERT', schema: 'randapp', table: 'chat_messages', filter: `hotel_id=eq.${hotelId}` }, fire)
  channel.on('postgres_changes', { event: '*', schema: 'randapp', table: 'chat_reactions', filter: `hotel_id=eq.${hotelId}` }, fire)
  channel.subscribe()
  return () => {
    clearTimeout(timer)
    supabase.removeChannel(channel)
  }
}

// Hook: ricarica la schermata quando arriva un messaggio nella struttura.
export function useChatRealtime(hotelId, reload) {
  useEffect(() => subscribeChat(hotelId, reload), [hotelId, reload])
}

// ------------------------------------------------------------ «sta scrivendo…»
// Broadcast effimero sul canale della conversazione (0067): nessun dato su
// database, solo un ping con nome e id di chi scrive. L'argomento del canale
// contiene solo l'uuid della conversazione, che conoscono solo i membri.
const typingChannels = new Map()

function typingChannel(threadId, onPayload) {
  let entry = typingChannels.get(threadId)
  if (!entry) {
    const handlers = new Set()
    const channel = supabase.channel(`chat-typing-${threadId}`, { config: { broadcast: { self: false } } })
    channel.on('broadcast', { event: 'typing' }, ({ payload }) => {
      for (const h of handlers) h(payload)
    })
    channel.subscribe()
    entry = { channel, handlers }
    typingChannels.set(threadId, entry)
  }
  if (onPayload) entry.handlers.add(onPayload)
  return entry
}

// Avvisa i membri della conversazione che sto scrivendo.
export function sendTyping(threadId, userId, name) {
  if (!supabase || !threadId) return
  const { channel } = typingChannel(threadId)
  channel.send({ type: 'broadcast', event: 'typing', payload: { user_id: userId, name } })
}

// Ascolta i «sta scrivendo» della conversazione; la chiusura stacca solo
// l'ascoltatore, il canale si chiude con closeTyping (a schermata chiusa).
export function listenTyping(threadId, onPayload) {
  if (!supabase || !threadId) return () => {}
  const entry = typingChannel(threadId, onPayload)
  return () => { entry.handlers.delete(onPayload) }
}

export function closeTyping(threadId) {
  const entry = typingChannels.get(threadId)
  if (!entry) return
  typingChannels.delete(threadId)
  supabase.removeChannel(entry.channel)
}
