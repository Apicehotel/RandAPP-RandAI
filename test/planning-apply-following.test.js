import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { followingOpenDays } from '../src/lib/planning.js'

const sql = readFileSync(new URL('../supabase/migrations/0061_planning_work_day_set_following.sql', import.meta.url), 'utf8')
const work = readFileSync(new URL('../src/screens/PlanningWork.jsx', import.meta.url), 'utf8')
const data = readFileSync(new URL('../src/data/planning.js', import.meta.url), 'utf8')

test('0061: funzione dedicata con planning_work.update, solo schema randapp', () => {
  assert.match(sql, /create or replace function randapp\.planning_work_day_set_following\(p_day uuid, p_status text\)/)
  assert.ok(sql.includes("has_permission(v_anchor.hotel_id, 'planning_work.update')"))
  assert.match(sql, /revoke all on function randapp\.planning_work_day_set_following\(uuid, text\) from public, anon/)
  assert.match(sql, /grant execute on function randapp\.planning_work_day_set_following\(uuid, text\) to authenticated/)
  assert.ok(!/\bpublic\./.test(sql.replace(/from public, anon/g, '')), 'non deve toccare lo schema public')
  assert.ok(!/create or replace function randapp\.planning_work_day_set\(/.test(sql), 'planning_work_day_set resta invariata')
})

test('0061: si applica solo Da finire/Fatto e solo ai giorni successivi ancora aperti', () => {
  assert.ok(sql.includes("if p_status not in ('da_finire','fatto') then"))
  assert.ok(sql.includes('and day > v_anchor.day'))
  assert.ok(sql.includes("and status in ('da_fare','da_finire')"), 'i giorni già fatto non si riaprono')
  assert.ok(sql.includes('and status <> p_status'), 'chi è già nello stato richiesto resta com’è')
  assert.ok(sql.includes('get diagnostics v_count = row_count'))
  assert.ok(sql.includes("status in ('da_fare','da_finire')"), 'lo stato del lavoro si ricalcola come in planning_work_day_set')
})

test('lib: followingOpenDays conta solo i successivi aperti dello stesso lavoro', () => {
  const rows = [
    { work_id: 'w1', day: '2026-12-23', status: 'da_fare' },
    { work_id: 'w1', day: '2026-12-24', status: 'da_fare' },
    { work_id: 'w1', day: '2026-12-25', status: 'fatto' },
    { work_id: 'w1', day: '2026-12-26', status: 'da_finire' },
    { work_id: 'w1', day: '2026-12-27', status: 'annullato' },
    { work_id: 'w2', day: '2026-12-28', status: 'da_fare' },
  ]
  assert.deepEqual(followingOpenDays(rows, rows[0]).map((r) => r.day), ['2026-12-24', '2026-12-26'])
  assert.equal(followingOpenDays(rows, rows[3]).length, 0)
  assert.equal(followingOpenDays([], rows[0]).length, 0)
})

test('app: la riga del giorno propone l’applicazione ai successivi dopo Fatto/Da finire', () => {
  assert.ok(data.includes("supabase.rpc('planning_work_day_set_following', { p_day: dayId, p_status: status })"))
  assert.ok(work.includes('setWorkDayStatusFollowing'))
  assert.ok(work.includes('Applica anche ai successivi'))
  assert.ok(work.includes('followingOpenDays(rows, r).length'))
  assert.ok(work.includes("status === 'fatto' || status === 'da_finire'"))
})
