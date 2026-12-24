import { supabase } from '../lib/supabase.js'

// Chat interna (migrazione 0064): tutto passa dalle RPC del server, che
// controllano iscrizione alla struttura e partecipazione alla conversazione.
// Il browser non scrive mai direttamente sulle tabelle chat.

export async function listThreads(hotelId) {
  const { data, error } = await supabase.rpc('chat_threads_list', { p_hotel: hotelId })
  if (error) throw new Error('Impossibile caricare le conversazioni')
  return data || []
}

export async function listColleagues(hotelId) {
  const { data, error } = await supabase.rpc('chat_colleagues', { p_hotel: hotelId })
  if (error) throw new Error('Impossibile caricare i colleghi')
  return data || []
}

// Apre la DM con un collega (o la crea): restituisce l'id della conversazione.
export async function openDm(hotelId, otherUserId) {
  const { data, error } = await supabase.rpc('chat_open_dm', { p_hotel: hotelId, p_other: otherUserId })
  if (error) throw new Error('Impossibile aprire la conversazione')
  return data
}

// Crea un gruppo nella struttura (nome + colleghi scelti): restituisce l'id.
export async function createGroup(hotelId, title, memberIds) {
  const { data, error } = await supabase.rpc('chat_create_group', { p_hotel: hotelId, p_title: title, p_members: memberIds })
  if (error) throw new Error('Impossibile creare il gruppo')
  return data
}

// Membri del gruppo (con ruolo e segno del creatore).
export async function listGroupMembers(threadId) {
  const { data, error } = await supabase.rpc('chat_group_members', { p_thread: threadId })
  if (error) throw new Error('Impossibile caricare i membri del gruppo')
  return data || []
}

// Aggiunge un collega al gruppo (solo chi l'ha creato, lo impone la RPC).
export async function addGroupMember(threadId, userId) {
  const { error } = await supabase.rpc('chat_group_add', { p_thread: threadId, p_user: userId })
  if (error) throw new Error('Impossibile aggiungere il membro')
}

// Toglie un membro dal gruppo (solo chi l'ha creato, lo impone la RPC).
export async function removeGroupMember(threadId, userId) {
  const { error } = await supabase.rpc('chat_group_remove', { p_thread: threadId, p_user: userId })
  if (error) throw new Error('Impossibile togliere il membro')
}

// Storico in ordine discendente (il più recente prima); `before` carica i più vecchi.
export async function loadHistory(threadId, before = null, limit = 50) {
  const { data, error } = await supabase.rpc('chat_history', { p_thread: threadId, p_before: before, p_limit: limit })
  if (error) throw new Error('Impossibile caricare i messaggi')
  return data || []
}

// Invia un messaggio: testo, oppure foto/vocale già caricati nel bucket
// (kind + mediaPath), con eventuale citazione (replyTo).
export async function sendMessage(threadId, { body = '', kind = 'text', mediaPath = null, mediaSeconds = null, replyTo = null } = {}) {
  const { data, error } = await supabase.rpc('chat_send_message', {
    p_thread: threadId, p_body: body, p_kind: kind,
    p_media_path: mediaPath, p_media_seconds: mediaSeconds, p_reply_to: replyTo,
  })
  if (error) throw new Error('Impossibile inviare il messaggio')
  return data?.[0] || null
}

// Carica un media nel bucket privato, sotto la cartella della conversazione:
// il percorso è quello che la RPC di invio si aspetta.
export async function uploadChatMedia(threadId, blob, ext, contentType) {
  const path = `${threadId}/${crypto.randomUUID()}.${ext}`
  const { error } = await supabase.storage.from('chat-media').upload(path, blob, { contentType: contentType || undefined })
  if (error) throw new Error('Impossibile caricare il file')
  return path
}

// URL firmato di breve durata per vedere un media: la firma la ottiene solo
// chi può leggere la conversazione (policy del bucket).
export async function chatMediaUrl(path) {
  const { data, error } = await supabase.storage.from('chat-media').createSignedUrl(path, 3600)
  if (error || !data?.signedUrl) throw new Error('Impossibile aprire il media')
  return data.signedUrl
}

// Modifica un mio messaggio di testo.
export async function editMessage(messageId, body) {
  const { error } = await supabase.rpc('chat_edit_message', { p_message: messageId, p_body: body })
  if (error) throw new Error('Impossibile modificare il messaggio')
}

// Elimina un mio messaggio per tutti (cancellazione logica lato server).
export async function deleteMessage(messageId) {
  const { error } = await supabase.rpc('chat_delete_message', { p_message: messageId })
  if (error) throw new Error('Impossibile eliminare il messaggio')
}

// Reazione a interruttore: se c'è già la toglie, altrimenti la mette.
export async function reactToMessage(messageId, emoji) {
  const { error } = await supabase.rpc('chat_react', { p_message: messageId, p_emoji: emoji })
  if (error) throw new Error('Impossibile mettere la reazione')
}

// Ricerca nei messaggi di testo della conversazione (lato server).
export async function searchMessages(threadId, query) {
  const { data, error } = await supabase.rpc('chat_search', { p_thread: threadId, p_query: query })
  if (error) throw new Error('Impossibile cercare nei messaggi')
  return data || []
}

// Chi ha letto fino a un certo messaggio (canale e gruppi).
export async function listReadBy(threadId, at) {
  const { data, error } = await supabase.rpc('chat_read_by', { p_thread: threadId, p_at: at })
  if (error) throw new Error('Impossibile caricare le letture')
  return data || []
}

// Ultima lettura degli altri partecipanti (ricevuta «Letto» nelle DM).
export async function getThreadState(threadId) {
  const { data, error } = await supabase.rpc('chat_thread_state', { p_thread: threadId })
  if (error) throw new Error('Impossibile caricare lo stato della conversazione')
  return data || null
}

export async function markRead(threadId) {
  const { error } = await supabase.rpc('chat_mark_read', { p_thread: threadId })
  if (error) throw new Error('Impossibile segnare come letto')
}

export async function countChatUnread(hotelId) {
  const { data, error } = await supabase.rpc('chat_unread_total', { p_hotel: hotelId })
  if (error) throw new Error('Impossibile contare i messaggi non letti')
  return data || 0
}
