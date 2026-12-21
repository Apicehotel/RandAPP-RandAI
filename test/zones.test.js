import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import * as F from '../src/lib/forms.js'

// Catalogo di prova: stessa forma di randapp.hotel_locations (data/forms.js).
const LOCS = [
  { kind: 'room', name: '101', group_name: 'Wine P1', sort_order: 1, active: true },
  { kind: 'room', name: '102', group_name: 'Wine P1', sort_order: 2, active: true },
  { kind: 'zone', name: 'Hall Jazz', aliases: ['ingresso jazz', 'hall'], sort_order: 10, active: true },
  { kind: 'zone', name: 'Office 1 Jazz', aliases: ['1 jazz', 'primo jazz'], sort_order: 11, active: true },
  { kind: 'zone', name: '1 jazz', aliases: [], sort_order: 12, active: true },
  { kind: 'zone', name: 'Cucina', aliases: [], sort_order: 13, active: false },
]

test('resolveLocation: camera per numero e zona per nome ufficiale', () => {
  assert.deepEqual(F.resolveLocation(LOCS, '101'), { ok: true, value: '101', kind: 'room' })
  assert.deepEqual(F.resolveLocation(LOCS, ' hall jazz '), { ok: true, value: 'Hall Jazz', kind: 'zone' })
})

test('resolveLocation: un sinonimo salva il nome ufficiale', () => {
  assert.deepEqual(F.resolveLocation(LOCS, 'Ingresso Jazz'), { ok: true, value: 'Hall Jazz', kind: 'zone' })
  assert.deepEqual(F.resolveLocation(LOCS, 'hall'), { ok: true, value: 'Hall Jazz', kind: 'zone' })
})

test('resolveLocation: il nome ufficiale vince su un sinonimo uguale di un altro luogo', () => {
  // «1 jazz» è sia nome ufficiale di una zona sia sinonimo di Office 1 Jazz: vince il nome.
  assert.deepEqual(F.resolveLocation(LOCS, '1 jazz'), { ok: true, value: '1 jazz', kind: 'zone' })
  assert.deepEqual(F.resolveLocation(LOCS, 'primo jazz'), { ok: true, value: 'Office 1 Jazz', kind: 'zone' })
})

test('resolveLocation: numero fuori elenco rifiutato (camere = elenco chiuso)', () => {
  assert.deepEqual(F.resolveLocation(LOCS, '999'), { ok: false })
  assert.deepEqual(F.resolveLocation(LOCS, '9999'), { ok: false })
})

test('resolveLocation: testo libero con lettere = zona nuova, pulita e con maiuscola', () => {
  assert.deepEqual(F.resolveLocation(LOCS, '  terrazza   sul tetto '), { ok: true, value: 'Terrazza sul tetto', kind: 'nuova' })
  assert.deepEqual(F.resolveLocation(LOCS, 'cucina'), { ok: true, value: 'Cucina', kind: 'nuova' }) // in catalogo ma disattivata
})

test('resolveLocation: vuoto non valido; senza catalogo testo libero come prima', () => {
  assert.deepEqual(F.resolveLocation(LOCS, ''), { ok: false })
  assert.deepEqual(F.resolveLocation(LOCS, '   '), { ok: false })
  assert.deepEqual(F.resolveLocation([], 'qualsiasi 123'), { ok: true, value: 'qualsiasi 123', kind: 'libero' })
})

test('locationOk resta coerente con resolveLocation', () => {
  assert.equal(F.locationOk(LOCS, '101'), true)
  assert.equal(F.locationOk(LOCS, '999'), false)
  assert.equal(F.locationOk(LOCS, 'terrazza sul tetto'), true)
  assert.equal(F.locationOk([], 'qualsiasi'), true)
  assert.equal(F.locationOk(LOCS, ''), false)
})

const sql = readFileSync(new URL('../supabase/migrations/0046_zone_da_verificare.sql', import.meta.url), 'utf8')

test('0046: tabella per struttura, chiusa all\'app, solo schema randapp', () => {
  assert.match(sql, /create table randapp\.zone_da_verificare/)
  assert.match(sql, /primary key \(hotel_id, chiave\)/)
  assert.match(sql, /alter table randapp\.zone_da_verificare enable row level security/)
  assert.match(sql, /revoke all on randapp\.zone_da_verificare from anon, authenticated/)
  assert.ok(!/\bpublic\./.test(sql.replace(/from public, anon/g, '')), 'non deve toccare lo schema public')
})

test('0046: elenco e rimozione chiedono admin.access, la registrazione chiede l\'appartenenza', () => {
  const fns = [...sql.matchAll(/create or replace function (randapp\.\w+)/g)].map((m) => m[1])
  // Nomi come in HotelGio: elenco è «zone_da_verificare_elenco», le altre due «zona_da_verificare_*».
  assert.deepEqual(new Set(fns), new Set(['randapp.zone_da_verificare_elenco', 'randapp.zona_da_verificare_elimina', 'randapp.zona_da_verificare_registra']))
  assert.equal((sql.match(/has_permission\(p_hotel, 'admin\.access'\)/g) || []).length, 2) // elenco, elimina
  assert.ok(sql.includes('is_hotel_member(p_hotel)')) // registra
  assert.ok(/grant execute on function randapp\.zona_da_verificare_registra[\s\S]*to authenticated/.test(sql))
})

test('schermata: Zone da verificare in Impostazioni, con copia elenco e rimozione con conferma', () => {
  const settings = readFileSync(new URL('../src/screens/Settings.jsx', import.meta.url), 'utf8')
  assert.ok(settings.includes("{ id: 'zones', label: 'Zone da verificare' }"))
  for (const t of ['Copia elenco', 'Già sistemata, togli', 'Nessuna zona da verificare.']) assert.ok(settings.includes(t), t)
})

test('livello dati: le tre chiamate RPC della migrazione 0046', () => {
  const data = readFileSync(new URL('../src/data/zones.js', import.meta.url), 'utf8')
  for (const rpc of ['zone_da_verificare_elenco', 'zona_da_verificare_elimina', 'zona_da_verificare_registra']) assert.ok(data.includes(rpc), rpc)
})
