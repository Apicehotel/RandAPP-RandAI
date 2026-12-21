import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import {
  URGENZA_TEMPLATE_SID_DEFAULT, isContentSid, maskPhone, urgenzaNote, urgenzaVariables,
} from '../supabase/functions/_shared/urgenza.js'

test('modello: il predefinito è la v2 Utility di HotelGio (la v3 è Marketing, consegna bloccata 63049)', () => {
  assert.equal(URGENZA_TEMPLATE_SID_DEFAULT, 'HXea170a7750d810c2ff91c2a48689ce4f')
  assert.ok(isContentSid(URGENZA_TEMPLATE_SID_DEFAULT))
  assert.ok(!isContentSid('HX'))
  assert.ok(!isContentSid(''))
  assert.ok(!isContentSid(null))
})

test('nota: prefisso promemoria solo per i solleciti, taglio a 255, niente a capo', () => {
  assert.equal(urgenzaNote('Perde il rubinetto', 0), 'Perde il rubinetto')
  assert.equal(urgenzaNote('Perde il rubinetto', 2), 'PROMEMORIA 2/3 - Perde il rubinetto')
  assert.equal(urgenzaNote('riga uno\nriga\tdue', 0), 'riga uno riga due')
  assert.equal(urgenzaNote('x'.repeat(300), 1).length, 255)
  assert.equal(urgenzaNote('', 0), '')
})

test('variabili: {{1}} mittente e {{2}} «(ora di creazione) nota» in ora di Roma', () => {
  const v = urgenzaVariables({ mittente: 'Reception', nota: 'Allagamento in hall', createdAt: '2026-12-21T07:05:00.000Z' })
  assert.deepEqual(v, { '1': 'Reception', '2': '(08:05) Allagamento in hall' })
  const sollecito = urgenzaVariables({ mittente: '', nota: 'Allagamento in hall', promemoria: 3, createdAt: '2026-12-21T07:05:00.000Z' })
  assert.equal(sollecito['1'], 'Reception') // riserva, come su HotelGio
  assert.equal(sollecito['2'], '(08:05) PROMEMORIA 3/3 - Allagamento in hall') // ora di creazione, non del sollecito
})

test('telefoni nei risultati: mascherati, mai completi', () => {
  assert.equal(maskPhone('+393331234567'), '***567')
  assert.equal(maskPhone(''), '')
  assert.equal(maskPhone(null), '')
})

test('funzione: segreto obbligatorio, nessun numero mittente scritto nel codice, destinatari da presenza', () => {
  const src = readFileSync(new URL('../supabase/functions/send-urgenza-whatsapp/index.ts', import.meta.url), 'utf8')
  assert.match(src, /x-sync-secret/)
  assert.match(src, /authorized\(req\)/)
  assert.ok(src.indexOf('authorized(req)') < src.indexOf('from randapp.urgent_alerts'), 'il segreto si controlla prima di leggere il database')
  assert.doesNotMatch(src, /whatsapp:\+\d/) // nessun numero WhatsApp cablato (su HotelGio era una costante)
  assert.doesNotMatch(src, /TWILIO_AUTH_TOKEN\s*=\s*["'][^"']+["']/)
  assert.match(src, /randapp\.presence/)
  assert.match(src, /7 hours 20 minutes/)
  assert.match(src, /URGENZA_TEMPLATE_SID_DEFAULT/)
})

test('config: la funzione è dichiarata con verify_jwt=false (controlli nel codice, come gli altri worker)', () => {
  const toml = readFileSync(new URL('../supabase/config.toml', import.meta.url), 'utf8')
  assert.match(toml, /\[functions\.send-urgenza-whatsapp\]\nverify_jwt = false/)
})
