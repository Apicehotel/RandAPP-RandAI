import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { threadTitle, previewOf, totalUnread, mergeMessages, withDaySeparators, dayLabel, threadTime, CHAT_EMOJIS, filterThreads, quoteText, receiptLabel, formatSeconds } from '../src/lib/chat.js'

const ME = 'user-me'
const OTHER = 'user-other'

test('chat: anteprime media ed eliminati, filtro elenco, citazioni, ricevute, durate (0067)', () => {
  assert.equal(previewOf({ last_at: 'x', last_kind: 'photo', last_body: '', last_sender_id: OTHER }, ME), 'Foto')
  assert.equal(previewOf({ last_at: 'x', last_kind: 'photo', last_body: 'Guarda qui', last_sender_id: ME }, ME), 'Tu: Guarda qui')
  assert.equal(previewOf({ last_at: 'x', last_kind: 'voice', last_body: '', last_sender_id: OTHER }, ME), 'Messaggio vocale')
  assert.equal(previewOf({ last_at: 'x', last_kind: null, last_body: null, last_sender_id: OTHER }, ME), 'Messaggio eliminato')

  const threads = [
    { kind: 'channel', title: 'Choco Hotel' },
    { kind: 'dm', title: 'Patricio' },
    { kind: 'gruppo', title: 'Turno mattina' },
  ]
  assert.deepEqual(filterThreads(threads, '').map((t) => t.title), ['Choco Hotel', 'Patricio', 'Turno mattina'])
  assert.deepEqual(filterThreads(threads, 'turno').map((t) => t.title), ['Turno mattina'])
  assert.deepEqual(filterThreads(threads, 'PATRICIO').map((t) => t.title), ['Patricio'])
  assert.deepEqual(filterThreads(threads, 'canale').map((t) => t.title), ['Choco Hotel'])

  assert.equal(quoteText({ kind: 'text', body: 'Ciao' }), 'Ciao')
  assert.equal(quoteText({ kind: 'photo', body: '' }), 'Foto')
  assert.equal(quoteText({ kind: 'photo', body: 'Guarda' }), 'Foto: Guarda')
  assert.equal(quoteText({ kind: 'voice', body: '' }), 'Messaggio vocale')
  assert.equal(quoteText({ kind: 'text', body: 'x', deleted_at: 'y' }), 'Messaggio eliminato')
  assert.equal(quoteText({ kind: 'text', body: 'x', q_deleted: true }), 'Messaggio eliminato')

  assert.equal(receiptLabel({ created_at: '2026-12-24T10:00:00Z' }, '2026-12-24T10:01:00Z'), 'Letto')
  assert.equal(receiptLabel({ created_at: '2026-12-24T10:02:00Z' }, '2026-12-24T10:01:00Z'), 'Inviato')
  assert.equal(receiptLabel({ created_at: '2026-12-24T10:02:00Z' }, null), 'Inviato')

  assert.equal(formatSeconds(0), '0:00')
  assert.equal(formatSeconds(32), '0:32')
  assert.equal(formatSeconds(75), '1:15')
  assert.deepEqual(CHAT_EMOJIS, ['👍', '❤️', '😂', '😮', '😢', '🙏'])
})

test('chat: titolo conversazione, canale e DM', () => {
  assert.equal(threadTitle({ kind: 'channel', title: 'Choco Hotel' }), 'Canale · Choco Hotel')
  assert.equal(threadTitle({ kind: 'dm', title: 'Patricio' }), 'Patricio')
  assert.equal(threadTitle({ kind: 'dm', title: null }), 'Collega')
})

test('chat: titolo e anteprima dei gruppi (nome del gruppo, prefisso con il nome di chi scrive)', () => {
  assert.equal(threadTitle({ kind: 'gruppo', title: 'Turno mattina' }), 'Turno mattina')
  assert.equal(threadTitle({ kind: 'gruppo', title: null }), 'Gruppo')
  assert.equal(
    previewOf({ kind: 'gruppo', last_at: 'x', last_kind: 'text', last_body: 'Ciao', last_sender_id: OTHER, last_sender_name: 'Patricio' }, ME),
    'Patricio: Ciao')
  assert.equal(
    previewOf({ kind: 'gruppo', last_at: 'x', last_kind: 'text', last_body: 'Ciao', last_sender_id: ME, last_sender_name: 'Io' }, ME),
    'Tu: Ciao')
  assert.equal(
    previewOf({ kind: 'channel', last_at: 'x', last_kind: 'text', last_body: 'Ciao', last_sender_id: OTHER, last_sender_name: 'Aly' }, ME),
    'Aly: Ciao')
  // Nelle DM il nome non si ripete: il titolo è già il collega.
  assert.equal(
    previewOf({ kind: 'dm', last_at: 'x', last_kind: 'text', last_body: 'Ciao', last_sender_id: OTHER, last_sender_name: 'Patricio' }, ME),
    'Ciao')
})

test('chat: anteprima ultimo messaggio, prefisso Tu e taglio', () => {
  assert.equal(previewOf({ last_at: null }, ME), 'Nessun messaggio ancora')
  assert.equal(previewOf({ last_at: 'x', last_kind: 'text', last_body: 'Ciao', last_sender_id: OTHER }, ME), 'Ciao')
  assert.equal(previewOf({ last_at: 'x', last_kind: 'text', last_body: 'Ciao', last_sender_id: ME }, ME), 'Tu: Ciao')
  const long = previewOf({ last_at: 'x', last_kind: 'text', last_body: 'a'.repeat(120), last_sender_id: OTHER }, ME)
  assert.equal(long.length, 91)
  assert.ok(long.endsWith('…'))
  assert.equal(previewOf({ last_at: 'x', last_kind: 'text', last_body: '  due\n parole  ', last_sender_id: OTHER }, ME), 'due parole')
})

test('chat: totale non letti', () => {
  assert.equal(totalUnread([{ unread: 2 }, { unread: 0 }, { unread: 3 }, {}]), 5)
  assert.equal(totalUnread([]), 0)
  assert.equal(totalUnread(null), 0)
})

test('chat: unione messaggi senza doppioni, in ordine crescente', () => {
  const a = { id: 'a', created_at: '2026-12-24T08:00:00Z', body: 'uno' }
  const b = { id: 'b', created_at: '2026-12-24T08:01:00Z', body: 'due' }
  const c = { id: 'c', created_at: '2026-12-24T08:02:00Z', body: 'tre' }
  // Lo storico arriva discendente (c, b / b, a): l'unione deve essere crescente e senza doppioni.
  assert.deepEqual(mergeMessages([b, a], [c, b]).map((m) => m.id), ['a', 'b', 'c'])
  assert.deepEqual(mergeMessages([], [b, a]).map((m) => m.id), ['a', 'b'])
  assert.deepEqual(mergeMessages([a], []).map((m) => m.id), ['a'])
})

test('chat: separatori di giorno e etichette', () => {
  const now = new Date('2026-12-24T12:00:00')
  const msgs = [
    { id: '1', created_at: '2026-12-23T09:00:00' },
    { id: '2', created_at: '2026-12-23T10:00:00' },
    { id: '3', created_at: '2026-12-24T09:00:00' },
  ]
  const items = withDaySeparators(msgs, now)
  assert.deepEqual(items.map((i) => i.type), ['day', 'msg', 'msg', 'day', 'msg'])
  assert.equal(items[0].label, 'Ieri')
  assert.equal(items[3].label, 'Oggi')
  assert.equal(dayLabel('2026-12-20T09:00:00', now).includes('20'), true)
  assert.equal(threadTime('2026-12-24T09:05:00', now), '09:05')
  assert.equal(threadTime('2026-12-20T09:05:00', now), '20/12')
  assert.equal(threadTime(null, now), '')
})

test('chat realtime: sottoscrizione sui messaggi della struttura, con chiusura pulita', () => {
  const rt = readFileSync(new URL('../src/lib/chat-realtime.js', import.meta.url), 'utf8')
  assert.ok(rt.includes("export const CHAT_REALTIME_TABLES = ['chat_messages', 'chat_reactions']"))
  assert.ok(rt.includes("schema: 'randapp'"))
  assert.ok(rt.includes("event: 'INSERT'"))
  assert.ok(rt.includes('filter: `hotel_id=eq.${hotelId}`'))
  assert.ok(rt.includes('supabase.removeChannel(channel)'))
  assert.ok(rt.includes('export function useChatRealtime'))
})
