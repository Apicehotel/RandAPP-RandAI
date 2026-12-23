import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const sql = readFileSync(new URL('../supabase/migrations/0055_tecnico_sollecito_15min.sql', import.meta.url), 'utf8')

test('0055 (4b.4): il tipo technician_no_reply si aggiunge senza perdere i tipi precedenti', () => {
  assert.ok(sql.includes("'technician_no_reply'"))
  for (const k of ['urgent_alert', 'issue_urgent', 'weather_alert', 'technician_refused', 'test']) assert.ok(sql.includes(`'${k}'`), k)
  assert.match(sql, /drop constraint notifications_kind_check/)
})

test('0055 (4b.4): la regola guarda l\'ultima chiamata, 15 minuti, nessuna risposta, una sola volta', () => {
  assert.ok(sql.includes("interval '15 minutes'"))
  assert.ok(sql.includes("n.kind = 'called' and n.created_at > ev.created_at"), 'le chiamate superate da una più recente non sollecitano')
  for (const kind of ['confirmed', 'refused', 'reply', 'arrival_set', 'started', 'note', 'completion_requested', 'opened', 'photo_sent']) {
    assert.ok(sql.includes(`'${kind}'`), `la risposta ${kind} deve spegnere il sollecito`)
  }
  assert.ok(sql.includes("'technudge:' || c.call_id"), 'la memoria una-tantum è per chiamata')
  assert.ok(sql.includes("'Tecnico non ha risposto'"))
  assert.ok(sql.includes("i.status <> 'completata'"), 'le segnalazioni chiuse non sollecitano')
})

test('0055 (4b.4): il sollecito entra nella scansione notify_run esistente, senza nuovi cron', () => {
  assert.ok(sql.includes("'technician_timeouts', randapp.notify_technician_timeouts()"))
  assert.ok(!/cron\.schedule/.test(sql), 'nessun nuovo job: randapp-notify-run chiama già notify_run ogni minuto')
  assert.match(sql, /revoke all on function randapp\.notify_technician_timeouts\(\) from public, anon, authenticated/)
  assert.ok(!/\bpublic\./.test(sql.replace(/from public, anon/g, '')), 'non deve toccare lo schema public')
})
