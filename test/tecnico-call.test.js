import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { parsePhotoDataUrl, photoFileName, technicianCallPlan } from '../supabase/functions/_shared/tecnico-call.js'

const TESTO = 'HX' + '1'.repeat(32)
const FOTO = 'HX' + '2'.repeat(32)

test('piano chiamata: senza foto parte il modello testo (variabili camera e problema)', () => {
  const p = technicianCallPlan({ textSid: TESTO, photoSid: FOTO, room: '204', problem: 'Perde il rubinetto', mediaUrl: null })
  assert.equal(p.kind, 'testo')
  assert.equal(p.contentSid, TESTO)
  assert.deepEqual(p.variables, { '1': '204', '2': 'Perde il rubinetto' })
})

test('piano chiamata: con la foto parte il modello foto e la terza variabile è l\'indirizzo pubblico', () => {
  const p = technicianCallPlan({ textSid: TESTO, photoSid: FOTO, room: '204', problem: 'Perde', mediaUrl: 'https://x.supabase.co/storage/v1/object/public/foto-tecnici/hotelgio/foto-1.jpg' })
  assert.equal(p.kind, 'foto')
  assert.equal(p.contentSid, FOTO)
  assert.equal(p.variables['3'], 'https://x.supabase.co/storage/v1/object/public/foto-tecnici/hotelgio/foto-1.jpg')
})

test('piano chiamata: foto presente ma modello foto non configurato → ripiega sul testo; nessun modello → null', () => {
  const p = technicianCallPlan({ textSid: TESTO, photoSid: '', room: '204', problem: 'Perde', mediaUrl: 'https://x/f.jpg' })
  assert.equal(p.kind, 'testo')
  assert.equal(technicianCallPlan({ textSid: '', photoSid: '', room: '204', problem: 'Perde', mediaUrl: null }), null)
  assert.equal(technicianCallPlan({ textSid: 'non-un-sid', photoSid: null, room: '204', problem: 'Perde', mediaUrl: null }), null)
})

test('piano chiamata: le variabili sono su una riga, tagliate, mai vuote', () => {
  const p = technicianCallPlan({ textSid: TESTO, photoSid: FOTO, room: '  ', problem: 'Riga uno\nRiga\tdue  con   spazi', mediaUrl: null })
  assert.equal(p.variables['1'], 'struttura')
  assert.equal(p.variables['2'], 'Riga uno Riga due con spazi')
  const long = technicianCallPlan({ textSid: TESTO, photoSid: FOTO, room: '204', problem: 'x'.repeat(500), mediaUrl: null })
  assert.equal(long.variables['2'].length, 300)
})

test('foto: data URL valida → tipo e byte; altro → null; nome file dall\'estensione', () => {
  const b64 = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]).toString('base64')
  const parsed = parsePhotoDataUrl(`data:image/jpeg;base64,${b64}`)
  assert.equal(parsed.mime, 'image/jpeg')
  assert.equal(parsed.bytes.length, 7)
  assert.equal(parsePhotoDataUrl('data:text/html;base64,PGI+'), null)
  assert.equal(parsePhotoDataUrl('non-una-data-url'), null)
  assert.equal(parsePhotoDataUrl('data:image/jpeg;base64,'), null)
  assert.equal(photoFileName('image/jpeg', 'abc-1'), 'foto-abc-1.jpg')
  assert.equal(photoFileName('image/png', 'abc-1'), 'foto-abc-1.png')
  assert.equal(photoFileName('image/gif', 'abc-1'), null)
})

test('funzione randapp-technician-whatsapp: permessi, evento di attesa, prova a secco senza invio', () => {
  const fn = readFileSync(new URL('../supabase/functions/randapp-technician-whatsapp/index.ts', import.meta.url), 'utf8')
  // La stessa coppia di permessi di create_technician_link.
  assert.ok(fn.includes("'issues.update', 'technicians.view'"))
  // L'attesa nasce dall'evento 'called' con il SID del messaggio.
  assert.ok(fn.includes("'called', ${sent.sid}"))
  // La prova a secco torna PRIMA di caricare la foto e di inviare.
  assert.ok(fn.indexOf('if (dryRun)') < fn.indexOf('mediaUrl = await uploadPhoto('), 'dry_run deve precedere il caricamento foto')
  assert.ok(fn.indexOf('if (dryRun)') < fn.indexOf('sendWhatsApp({'), 'dry_run deve precedere l\'invio')
  assert.ok(fn.indexOf("insert into randapp.technician_events") > fn.indexOf('sendWhatsApp({'), 'l\'evento si registra solo dopo l\'invio riuscito')
  // Nessun SID di modello scritto nel codice (decisione D2): si leggono dal canale.
  assert.ok(fn.includes('technician_text_sid') && fn.includes('technician_photo_sid'))
  assert.ok(!/HX[0-9a-f]{32}/.test(fn), 'nessun SID nel codice della funzione')
  // Il mittente è il numero della struttura (canale), con riserva il segreto.
  assert.ok(fn.includes('channel?.inbound_number'))
  assert.match(readFileSync(new URL('../supabase/config.toml', import.meta.url), 'utf8'), /\[functions\.randapp-technician-whatsapp\]\nverify_jwt = true/)
})

test('app: il pulsante di chiamata automatica sta nella scheda Tecnico, accanto al percorso manuale', () => {
  const issues = readFileSync(new URL('../src/screens/Issues.jsx', import.meta.url), 'utf8')
  assert.ok(issues.includes('Invia chiamata WhatsApp'))
  assert.ok(issues.includes('callTechnicianWhatsApp(ctx.hotelId, issue.id, current.id)'))
  assert.ok(issues.includes('Apri WhatsApp'), 'il percorso manuale wa.me resta')
})
