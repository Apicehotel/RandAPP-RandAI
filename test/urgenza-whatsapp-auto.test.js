import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const sql = readFileSync(new URL('../supabase/migrations/0063_urgenza_whatsapp_automatico.sql', import.meta.url), 'utf8')

test('0063: la regola invia solo avvisi aperti, canale WhatsApp acceso, manutentore presente con numero', () => {
  assert.ok(sql.includes("al.status = 'aperto'"), 'solo gli avvisi ancora aperti')
  assert.ok(sql.includes("ch.channel = 'whatsapp' and ch.enabled"), 'il canale notifiche WhatsApp deve essere acceso')
  assert.ok(sql.includes("pr.role = 'manutentore'"), 'destinatari: manutentori, come la funzione')
  assert.ok(sql.includes("interval '7 hours 20 minutes'"), 'presenza non scaduta, stessa regola della funzione')
  assert.ok(sql.includes("d.platform = 'whatsapp' and d.active"), 'numero dal dispositivo WhatsApp registrato')
  assert.ok(sql.includes('p.phone is not null'), 'oppure dal telefono del profilo')
})

test('0063: una sola invocazione per avviso, memoria separata dai solleciti in-app', () => {
  assert.ok(sql.includes("'urgenza_wa:' || a.id"), 'la memoria una-tantum è per avviso')
  assert.ok(sql.includes('continue when st is not null'), 'se già invocato, non si ripete')
  assert.ok(!sql.includes("'alert:' ||"), 'non deve riusare la chiave dei solleciti urgent_reminder')
  assert.ok(sql.includes('net.http_post'), "l'invio passa da pg_net, come gli altri worker")
  assert.ok(sql.includes('/functions/v1/send-urgenza-whatsapp'), 'chiama la funzione urgenze esistente')
  assert.ok(sql.includes("'alert_id', a.id"), 'la funzione ritrova nota e creatore dall\u2019avviso')
})

test('0063: il segreto si estrae nel database e non compare mai in chiaro', () => {
  assert.ok(sql.includes("from cron.job where jobname = 'randapp-notify-dispatch'"), 'estrazione dalla command del job dispatch')
  assert.ok(sql.includes("'x-sync-secret', v_secret"), "l'intestazione usa la variabile, mai un valore")
  assert.ok(!/'x-sync-secret',\s*'[^']{8,}'/.test(sql), 'nessun segreto scritto nella migrazione')
})

test('0063: entra nella scansione notify_run esistente, senza nuovi cron', () => {
  assert.ok(sql.includes("'urgent_whatsapp', randapp.notify_urgent_whatsapp()"))
  assert.ok(!/cron\.schedule/.test(sql), 'nessun nuovo job: randapp-notify-run chiama già notify_run ogni minuto')
  assert.match(sql, /revoke all on function randapp\.notify_urgent_whatsapp\(\) from public, anon, authenticated/)
  assert.ok(!/\bpublic\./.test(sql.replace(/public\.edge_function_secrets/g, '').replace(/from public, anon/g, '')), 'non deve toccare lo schema public (sola lettura della tabella di riserva)')
})
