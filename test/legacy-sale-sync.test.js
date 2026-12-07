import test from 'node:test'
import assert from 'node:assert/strict'
import { syncBookings } from '../supabase/functions/legacy-sync/ops.ts'

const slotError = (constraint_name = 'sale_bookings_active_slot_uidx') =>
  Object.assign(new Error('slot occupato'), { code: '23505', constraint_name })

const booking = (id, data) => ({ id, data, sala: 'Sala demo', turno: 'mattina', cliente: 'Evento demo' })

test('quattro conflitti storici non bloccano venti prenotazioni successive, senza modificare gli occupanti', async () => {
  const historical = Array.from({ length: 4 }, (_, i) => booking('old-' + i, '2026-11-0' + (i + 1)))
  const incoming = Array.from({ length: 20 }, (_, i) => booking('new-' + i, '2026-12-' + String(i + 7).padStart(2, '0')))
  const occupied = new Map(historical.map(({ data }, i) => [data, 'existing-' + i]))
  const existing = new Map(occupied)
  const legacy = async () => [...historical, ...incoming]
  const local = async (_sql, json) => {
    const rows = JSON.parse(json)
    if (rows.some((row) => occupied.has(row.day) && occupied.get(row.day) !== row.legacy_id)) throw slotError()
    let inserted = 0
    for (const row of rows) {
      if (!occupied.has(row.day)) { occupied.set(row.day, row.legacy_id); inserted++ }
    }
    return [{ inserted, updated: 0 }]
  }
  assert.deepEqual(await syncBookings(legacy, local), { read: 24, inserted: 20, updated: 0, conflicts: 4 })
  for (const [day, id] of existing) assert.equal(occupied.get(day), id)
  for (const { id, data } of incoming) assert.equal(occupied.get(data), id)
  assert.deepEqual(await syncBookings(legacy, local), { read: 24, inserted: 0, updated: 0, conflicts: 4 })
})

test('gli errori di un altro indice non sono mascherati da conflitti di calendario', async () => {
  const legacy = async () => [booking('x', '2026-12-07')]
  const error = slotError('sale_bookings_pkey')
  await assert.rejects(syncBookings(legacy, async () => { throw error }), (err) => err === error)
})

test('la copia senza conflitti usa una sola istruzione e conserva i conteggi', async () => {
  const legacy = async () => [booking('x', '2026-12-07')]
  let calls = 0
  const local = async () => { calls++; return [{ inserted: 0, updated: 1 }] }
  assert.deepEqual(await syncBookings(legacy, local), { read: 1, inserted: 0, updated: 1, conflicts: 0 })
  assert.equal(calls, 1)
})
