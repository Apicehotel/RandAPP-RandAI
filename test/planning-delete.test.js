import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const sql = readFileSync(new URL('../supabase/migrations/0058_planning_cestino.sql', import.meta.url), 'utf8')
const work = readFileSync(new URL('../src/screens/PlanningWork.jsx', import.meta.url), 'utf8')
const sale = readFileSync(new URL('../src/screens/PlanningSale.jsx', import.meta.url), 'utf8')
const data = readFileSync(new URL('../src/data/planning.js', import.meta.url), 'utf8')

test('0058: le due RPC controllano il permesso update della struttura e restano nello schema randapp', () => {
  assert.match(sql, /create or replace function randapp\.planning_work_delete\(p_hotel text, p_work uuid\)/)
  assert.match(sql, /create or replace function randapp\.sale_booking_delete\(p_hotel text, p_booking uuid\)/)
  assert.ok(sql.includes("has_permission(p_hotel, 'planning_work.update')"))
  assert.ok(sql.includes("has_permission(p_hotel, 'planning_sale.update')"))
  assert.match(sql, /revoke all on function randapp\.planning_work_delete\(text, uuid\) from public, anon/)
  assert.match(sql, /grant execute on function randapp\.planning_work_delete\(text, uuid\) to authenticated/)
  assert.match(sql, /revoke all on function randapp\.sale_booking_delete\(text, uuid\) from public, anon/)
  assert.match(sql, /grant execute on function randapp\.sale_booking_delete\(text, uuid\) to authenticated/)
  assert.ok(!/\bpublic\./.test(sql.replace(/from public, anon/g, '')), 'non deve toccare lo schema public')
})

test('0058: il lavoro cancella prima i giorni, poi la riga madre (il cestino li archivia insieme)', () => {
  const iDays = sql.indexOf('delete from randapp.planning_work_days where work_id = p_work')
  const iWork = sql.indexOf('delete from randapp.planning_works where id = p_work')
  assert.ok(iDays > -1 && iWork > iDays, 'i giorni vanno cancellati prima del lavoro')
  assert.ok(sql.includes('delete from randapp.sale_bookings where id = p_booking'))
  // Le DELETE passano dai trigger del cestino (0036): niente svuotamenti diretti del cestino qui.
  assert.ok(!/delete from randapp\.cestino/.test(sql))
})

test('app: dettaglio lavoro e dettaglio prenotazione hanno «Sposta nel cestino» con conferma', () => {
  assert.ok(work.includes('Sposta nel cestino'))
  assert.ok(work.includes('Conferma: sposta nel cestino'))
  assert.ok(work.includes("supabase.rpc('planning_work_delete'") || data.includes("supabase.rpc('planning_work_delete'"))
  assert.ok(data.includes("supabase.rpc('planning_work_delete', { p_hotel: hotelId, p_work: id })"))
  assert.ok(data.includes("supabase.rpc('sale_booking_delete', { p_hotel: hotelId, p_booking: id })"))
  assert.ok(work.includes('backHref="/planning/work"'))
  assert.ok(sale.includes('backHref="/planning/sale"'))
  assert.ok(sale.includes('TrashCard'))
})
