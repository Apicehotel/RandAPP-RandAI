import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const sql = readFileSync(new URL('../supabase/migrations/0062_planning_realtime.sql', import.meta.url), 'utf8')
const rt = readFileSync(new URL('../src/lib/planning-realtime.js', import.meta.url), 'utf8')
const work = readFileSync(new URL('../src/screens/PlanningWork.jsx', import.meta.url), 'utf8')
const sale = readFileSync(new URL('../src/screens/PlanningSale.jsx', import.meta.url), 'utf8')
const hub = readFileSync(new URL('../src/screens/Planning.jsx', import.meta.url), 'utf8')

test('0062: le tre tabelle planning entrano nella pubblicazione realtime, con replica identity full', () => {
  for (const t of ['planning_works', 'planning_work_days', 'sale_bookings']) {
    assert.ok(sql.includes(`alter table randapp.${t} replica identity full`), t)
    assert.ok(sql.includes(`alter publication supabase_realtime add table randapp.${t}`), t)
  }
  assert.ok(sql.includes('pg_publication_tables'), 'aggiunta protetta: niente errore se la tabella è già dentro')
  assert.ok(!/^\s*(create policy|grant)\b/im.test(sql), 'nessuna policy o grant nuovo: valgono le regole di lettura esistenti')
  assert.ok(!/\bpublic\./.test(sql.replace(/from public, anon/g, '')), 'non deve toccare lo schema public')
})

test('client: sottoscrizione per struttura sulle tre tabelle, con chiusura pulita', () => {
  assert.ok(rt.includes("export const PLANNING_REALTIME_TABLES = ['planning_works', 'planning_work_days', 'sale_bookings']"))
  assert.ok(rt.includes("schema: 'randapp'"))
  assert.ok(rt.includes('filter: `hotel_id=eq.${hotelId}`'))
  assert.ok(rt.includes("channel.on('postgres_changes'"))
  assert.ok(rt.includes('supabase.removeChannel(channel)'))
  assert.ok(rt.includes('export function usePlanningRealtime'))
})

test('schermate: hub, lavori, dettaglio lavoro, sale e dettaglio sala si ricaricano col realtime', () => {
  assert.ok(hub.includes('usePlanningRealtime(ctx.hotelId, reload)'))
  assert.equal((work.match(/usePlanningRealtime\(ctx\.hotelId, /g) || []).length, 2, 'vista lavori + dettaglio')
  assert.equal((sale.match(/usePlanningRealtime\(ctx\.hotelId, reload\)/g) || []).length, 3, 'preparazione + calendario + dettaglio')
})
