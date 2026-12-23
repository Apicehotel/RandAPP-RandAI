import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const sql = readFileSync(new URL('../supabase/migrations/0056_issue_delete_cestino.sql', import.meta.url), 'utf8')
const issues = readFileSync(new URL('../src/screens/Issues.jsx', import.meta.url), 'utf8')
const data = readFileSync(new URL('../src/data/issues.js', import.meta.url), 'utf8')

test('0056: issue_delete controlla issues.update e resta nello schema randapp', () => {
  assert.match(sql, /create or replace function randapp\.issue_delete\(p_hotel text, p_issue uuid\)/)
  assert.ok(sql.includes("has_permission(p_hotel, 'issues.update')"))
  assert.match(sql, /revoke all on function randapp\.issue_delete\(text, uuid\) from public, anon/)
  assert.match(sql, /grant execute on function randapp\.issue_delete\(text, uuid\) to authenticated/)
  assert.ok(!/\bpublic\./.test(sql.replace(/from public, anon/g, '')), 'non deve toccare lo schema public')
})

test('0056: prima della riga madre si sistemano i figli (eventi/link via, interventi scollegati, foto via)', () => {
  const order = [
    'delete from randapp.technician_events where issue_id = p_issue',
    'delete from randapp.technician_links where issue_id = p_issue',
    'update randapp.interventions set issue_id = null where issue_id = p_issue',
    'delete from randapp.issue_photos where issue_id = p_issue',
    'delete from randapp.issues where id = p_issue',
  ]
  let last = -1
  for (const step of order) {
    const i = sql.indexOf(step)
    assert.ok(i > last, `passo fuori ordine o mancante: ${step}`)
    last = i
  }
  // La DELETE sulla madre passa dal trigger del cestino (0036): niente svuotamenti diretti del cestino qui.
  assert.ok(!/delete from randapp\.cestino/.test(sql))
})

test('app: il dettaglio ha «Sposta nel cestino» con conferma, e dopo l\'eliminazione torna all\'elenco', () => {
  assert.ok(issues.includes('Sposta nel cestino'))
  assert.ok(issues.includes('Conferma: sposta nel cestino'))
  assert.ok(issues.includes("go('/issues')"))
  assert.ok(data.includes("supabase.rpc('issue_delete'"))
})
