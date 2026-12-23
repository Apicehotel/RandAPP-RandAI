import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { markedDaysRemoved, workDaysDiff } from '../src/lib/planning.js'

const sql = readFileSync(new URL('../supabase/migrations/0059_planning_work_update.sql', import.meta.url), 'utf8')
const form = readFileSync(new URL('../src/screens/PlanningWorkNew.jsx', import.meta.url), 'utf8')
const detail = readFileSync(new URL('../src/screens/PlanningWork.jsx', import.meta.url), 'utf8')
const app = readFileSync(new URL('../src/app/App.jsx', import.meta.url), 'utf8')
const data = readFileSync(new URL('../src/data/planning.js', import.meta.url), 'utf8')

test('0059: planning_work_update controlla planning_work.update e resta nello schema randapp', () => {
  assert.match(sql, /create or replace function randapp\.planning_work_update\(/)
  assert.ok(sql.includes("has_permission(p_hotel, 'planning_work.update')"))
  assert.match(sql, /revoke all on function randapp\.planning_work_update\(text, uuid, text, text, uuid\[\], date\[\]\) from public, anon/)
  assert.match(sql, /grant execute on function randapp\.planning_work_update\(text, uuid, text, text, uuid\[\], date\[\]\) to authenticated/)
  assert.ok(!/\bpublic\./.test(sql.replace(/from public, anon/g, '')), 'non deve toccare lo schema public')
})

test('0059: sincronizza i giorni (tolti cancellati, nuovi inseriti) e ricalcola lo stato del lavoro', () => {
  assert.ok(sql.includes('delete from randapp.planning_work_days where work_id = p_work and not (day = any (v_days))'))
  assert.ok(sql.includes('insert into randapp.planning_work_days (hotel_id, work_id, day)'))
  assert.ok(sql.includes('on conflict do nothing'))
  assert.ok(sql.includes("status in ('da_fare','da_finire')"))
})

test('diff dei giorni: aggiunti e tolti, senza duplicati', () => {
  assert.deepEqual(workDaysDiff(['2026-12-23', '2026-12-24'], ['2026-12-24', '2026-12-25']),
    { add: ['2026-12-25'], remove: ['2026-12-23'] })
  assert.deepEqual(workDaysDiff([], ['2026-12-23']), { add: ['2026-12-23'], remove: [] })
  assert.deepEqual(workDaysDiff(['2026-12-23'], ['2026-12-23']), { add: [], remove: [] })
})

test('giorni segnati tolti: fatto e da finire contano, da fare e annullato no', () => {
  const rows = [
    { day: '2026-12-23', status: 'fatto' },
    { day: '2026-12-24', status: 'da_finire' },
    { day: '2026-12-25', status: 'da_fare' },
    { day: '2026-12-26', status: 'annullato' },
    { day: '2026-12-27', status: 'fatto' },
  ]
  const removed = markedDaysRemoved(rows, ['2026-12-25', '2026-12-27'])
  assert.deepEqual(removed.map((r) => r.day), ['2026-12-23', '2026-12-24'])
})

test('app: rotta di modifica, link nel dettaglio e conferma se si tolgono giorni segnati', () => {
  assert.ok(app.includes("third === 'edit'"))
  assert.ok(app.includes('editId={parts[3]}'))
  assert.ok(detail.includes('#/planning/work/edit/'))
  assert.ok(form.includes('Modifica lavoro'))
  assert.ok(form.includes('Conferma e salva'))
  assert.ok(form.includes('markedDaysRemoved'))
  assert.ok(data.includes("supabase.rpc('planning_work_update'"))
})
