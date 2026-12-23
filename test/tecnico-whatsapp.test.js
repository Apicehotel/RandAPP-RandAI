import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { issueTimeline } from '../src/lib/issue-timeline.js'

const sql53 = readFileSync(new URL('../supabase/migrations/0053_tecnico_whatsapp_attesa.sql', import.meta.url), 'utf8')
const SID_TESTO = 'HX249ebaffeda5b49350200faaad0d5000'
const SID_FOTO = 'HXbce83325fd366afcb418875796064686'

test('0053 (4b.1): i SID dei modelli tecnico stanno nella configurazione del canale (D2), non tra i segreti', () => {
  assert.ok(sql53.includes(`technician_text_sid  = '${SID_TESTO}'`))
  assert.ok(sql53.includes(`technician_photo_sid = '${SID_FOTO}'`))
  assert.match(sql53, /add column technician_text_sid\s+text check \(technician_text_sid is null or technician_text_sid ~ '\^HX\[0-9a-f\]\{32\}\$'\)/)
  assert.match(sql53, /add column technician_photo_sid text check \(technician_photo_sid is null or technician_photo_sid ~ '\^HX\[0-9a-f\]\{32\}\$'\)/)
  // I SID non devono comparire in nessuna funzione né nel frontend: la casa è solo la riga del canale.
  const walk = (dir) => readdirSync(dir).flatMap((f) => {
    const p = join(dir, f)
    return statSync(p).isDirectory() ? walk(p) : [p]
  })
  for (const base of ['../supabase/functions', '../src']) {
    for (const f of walk(new URL(base, import.meta.url).pathname)) {
      const src = readFileSync(f, 'utf8')
      assert.ok(!src.includes(SID_TESTO) && !src.includes(SID_FOTO), `SID tecnico fuori posto in ${f}`)
    }
  }
})

test('0053 (4b.1): lo stato di attesa è derivato dagli eventi — nuovi tipi e riferimenti sul tecnico', () => {
  for (const kind of ['called', 'confirmed', 'refused', 'reply', 'photo_sent']) assert.ok(sql53.includes(`'${kind}'`), kind)
  // I tipi storici restano tutti (il vincolo si sostituisce, non si restringe).
  for (const kind of ['opened', 'arrival', 'arrival_set', 'started', 'note', 'completion_requested']) assert.ok(sql53.includes(`'${kind}'`), kind)
  assert.match(sql53, /add column technician_id uuid references randapp\.external_technicians \(id\)/)
  assert.match(sql53, /add column message_sid\s+text/)
  assert.match(sql53, /add column media_url\s+text/)
  assert.ok(!/\bpublic\./.test(sql53.replace(/to public/g, '')), 'non deve toccare lo schema public')
})

test('0053 (4b.1): bucket pubblico dedicato foto-tecnici (D3), lettura pubblica e nient\'altro', () => {
  assert.match(sql53, /insert into storage\.buckets \(id, name, public\)\s*\nvalues \('foto-tecnici', 'foto-tecnici', true\)/)
  assert.match(sql53, /create policy foto_tecnici_public_read on storage\.objects\s*\n\s+for select to public using \(bucket_id = 'foto-tecnici'\)/)
  assert.ok(!/for (insert|update|delete)/.test(sql53), 'nessuna scrittura pubblica sul bucket')
})

test('cronologia: gli eventi WhatsApp del tecnico si leggono con la loro etichetta e il testo della risposta', () => {
  const ev = issueTimeline({ id: 1, created_at: 'x' }, [
    { id: 1, kind: 'called', created_at: 'a' },
    { id: 2, kind: 'confirmed', note: 'Ok, arrivo alle 15:30', created_at: 'b' },
    { id: 3, kind: 'refused', note: 'Non posso', created_at: 'c' },
    { id: 4, kind: 'reply', note: 'Passo domani', created_at: 'd' },
    { id: 5, kind: 'photo_sent', created_at: 'e' },
  ])
  const texts = ev.map((e) => e.text)
  assert.ok(texts.includes('Tecnico chiamato su WhatsApp'))
  assert.ok(texts.includes('Il tecnico ha confermato su WhatsApp: Ok, arrivo alle 15:30'))
  assert.ok(texts.includes('Il tecnico ha rifiutato su WhatsApp: Non posso'))
  assert.ok(texts.includes('Risposta del tecnico su WhatsApp: Passo domani'))
  assert.ok(texts.includes('Foto inviata al tecnico su WhatsApp'))
})
