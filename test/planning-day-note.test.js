import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const sql = readFileSync(new URL('../supabase/migrations/0060_planning_work_day_note.sql', import.meta.url), 'utf8')
const work = readFileSync(new URL('../src/screens/PlanningWork.jsx', import.meta.url), 'utf8')
const data = readFileSync(new URL('../src/data/planning.js', import.meta.url), 'utf8')

test('0060: colonna note con limite e funzione dedicata con planning_work.update', () => {
  assert.match(sql, /alter table randapp\.planning_work_days\s+add column note text/)
  assert.ok(sql.includes('char_length(note) <= 500'))
  assert.match(sql, /create or replace function randapp\.planning_work_day_note\(p_day uuid, p_note text\)/)
  assert.ok(sql.includes("has_permission(v_row.hotel_id, 'planning_work.update')"))
  assert.match(sql, /revoke all on function randapp\.planning_work_day_note\(uuid, text\) from public, anon/)
  assert.match(sql, /grant execute on function randapp\.planning_work_day_note\(uuid, text\) to authenticated/)
  assert.ok(!/\bpublic\./.test(sql.replace(/from public, anon/g, '')), 'non deve toccare lo schema public')
})

test('0060: la nota si svuota con testo vuoto e planning_work_day_set resta invariata', () => {
  assert.ok(sql.includes("set note = nullif(trim(coalesce(p_note, '')), '')"))
  assert.ok(!/create or replace function randapp\.planning_work_day_set/.test(sql), 'la funzione degli stati non va ridefinita')
})

test('app: la riga del giorno mostra la nota e la modifica in linea', () => {
  assert.ok(data.includes("supabase.rpc('planning_work_day_note', { p_day: dayId, p_note: note })"))
  assert.ok(data.includes('note,planning_works'))
  assert.ok(work.includes('Nota: {row.note}'))
  assert.ok(work.includes('Aggiungi nota'))
  assert.ok(work.includes('Modifica nota'))
  assert.ok(work.includes('Salva nota'))
  assert.ok(work.includes('setWorkDayNote'))
})
