import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { arrivalIsoFor, classifyTechnicianReply, replyTime } from '../supabase/functions/_shared/tecnico-reply.js'

test('classificazione (D1): conferme, con e senza orario', () => {
  assert.deepEqual(classifyTechnicianReply('Ok, arrivo alle 15:30'), { outcome: 'confirmed', time: '15:30' })
  assert.deepEqual(classifyTechnicianReply('Va bene, passo domani mattina'), { outcome: 'confirmed', time: null })
  assert.deepEqual(classifyTechnicianReply('Confermo'), { outcome: 'confirmed', time: null })
  assert.deepEqual(classifyTechnicianReply('Sarò lì alle 9'), { outcome: 'confirmed', time: '09:00' })
  assert.deepEqual(classifyTechnicianReply('15:30'), { outcome: 'confirmed', time: '15:30' })
  assert.deepEqual(classifyTechnicianReply('Ci sono, arrivo ora'), { outcome: 'confirmed', time: null })
})

test('classificazione (D1): rifiuti — anche con un orario dentro, se non c\'è una conferma', () => {
  assert.deepEqual(classifyTechnicianReply('Non posso, mi dispiace'), { outcome: 'refused', time: null })
  assert.deepEqual(classifyTechnicianReply('Non riesco a venire'), { outcome: 'refused', time: null })
  assert.deepEqual(classifyTechnicianReply('Non posso alle 15, sono fuori zona'), { outcome: 'refused', time: null })
  assert.deepEqual(classifyTechnicianReply('No'), { outcome: 'refused', time: null })
  assert.deepEqual(classifyTechnicianReply('Sono in ferie questa settimana'), { outcome: 'refused', time: null })
})

test('classificazione (D1): i casi misti e quelli da far leggere al personale', () => {
  // Rifiuto parziale + conferma con orario: vince la conferma (è un arrivo rimandato).
  assert.deepEqual(classifyTechnicianReply('Non posso prima delle 15, arrivo alle 15:30'), { outcome: 'confirmed', time: '15:30' })
  // Né conferma né rifiuto: 'reply', il testo resta nella nota dell'evento.
  assert.deepEqual(classifyTechnicianReply('Grazie, richiamo dopo'), { outcome: 'reply', time: null })
  assert.deepEqual(classifyTechnicianReply('Non lo so, devo controllare in magazzino'), { outcome: 'reply', time: null })
  assert.deepEqual(classifyTechnicianReply(''), { outcome: 'reply', time: null })
  assert.deepEqual(classifyTechnicianReply('Serve anche la scala per arrivare al quadro'), { outcome: 'reply', time: null })
})

test('orario: formati riconosciuti e normalizzazione', () => {
  assert.equal(replyTime('arrivo alle 15:30'), '15:30')
  assert.equal(replyTime('passo alle 9.05'), '09:05')
  assert.equal(replyTime('ci sono alle 15'), '15:00')
  assert.equal(replyTime('ore 18 in struttura'), '18:00')
  assert.equal(replyTime('domani mattina'), null)
  assert.equal(replyTime('tra 20 minuti'), null)
})

test('arrivalIsoFor: oggi a Roma, con l\'ora legale giusta (CET d\'inverno, CEST d\'estate)', () => {
  // 23 dicembre 2026, 06:00 UTC = 07:00 a Roma (CET, UTC+1): le 15:30 di Roma sono le 14:30 UTC.
  assert.equal(arrivalIsoFor('15:30', new Date('2026-12-23T06:00:00Z')), '2026-12-23T14:30:00.000Z')
  // 15 luglio 2026, 06:00 UTC = 08:00 a Roma (CEST, UTC+2): le 15:30 di Roma sono le 13:30 UTC.
  assert.equal(arrivalIsoFor('15:30', new Date('2026-07-15T06:00:00Z')), '2026-07-15T13:30:00.000Z')
  assert.equal(arrivalIsoFor('non-un-orario'), null)
})

test('0054 (4b.3): registro in entrata e notifiche guadagnano i tipi del ramo tecnico', () => {
  const sql = readFileSync(new URL('../supabase/migrations/0054_tecnico_whatsapp_risposte.sql', import.meta.url), 'utf8')
  assert.ok(sql.includes("'technician_reply'"))
  assert.ok(sql.includes("'technician_refused'"))
  // Gli elenchi si allargano, non si restringono: i valori storici restano tutti.
  for (const s of ['created', 'needs_info', 'rate_limited', 'error']) assert.ok(sql.includes(`'${s}'`), s)
  for (const k of ['urgent_alert', 'issue_urgent', 'weather_alert', 'test']) assert.ok(sql.includes(`'${k}'`), k)
  assert.ok(!/\bpublic\./.test(sql.replace(/from public/g, '')), 'non deve toccare lo schema public')
})

test('inbound: il ramo tecnico sta prima della creazione generica e registra senza creare segnalazioni', () => {
  const fn = readFileSync(new URL('../supabase/functions/randapp-whatsapp-inbound/index.ts', import.meta.url), 'utf8')
  const branch = fn.indexOf('technicianBranch(hotel, from, to, body, numMedia, params)')
  assert.ok(branch > 0)
  assert.ok(branch < fn.indexOf('insert into randapp.issues'), 'il ramo tecnico precede la creazione della segnalazione')
  assert.ok(branch < fn.indexOf('if (!body)'), 'il ramo tecnico precede anche la risposta «scrivi il problema» (risposte di sola foto)')
  assert.ok(fn.includes("'technician_reply', ${techReply.issueId}"))
  assert.ok(fn.includes("'technician_refused', 'Il tecnico ha rifiutato'"))
  assert.ok(fn.includes("kind = 'prima'"), 'la foto al tecnico (F4) è quella della segnalazione')
  assert.ok(fn.includes("'photo_sent', ${url}"))
  // Il ramo si attiva solo con canale acceso: il controllo enabled resta nel flusso principale, prima.
  assert.ok(fn.indexOf('!channel.enabled') < branch, 'il controllo del canale spento precede il ramo tecnico')
})
