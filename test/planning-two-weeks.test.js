import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { rangeDaysIso, weekDaysIso } from '../src/lib/planning.js'

const work = readFileSync(new URL('../src/screens/PlanningWork.jsx', import.meta.url), 'utf8')
const form = readFileSync(new URL('../src/screens/PlanningWorkNew.jsx', import.meta.url), 'utf8')

test('lib: rangeDaysIso genera N giorni consecutivi, anche a cavallo di mese', () => {
  assert.deepEqual(rangeDaysIso('2026-12-28', 7), weekDaysIso('2026-12-28'))
  const two = rangeDaysIso('2026-12-28', 14)
  assert.equal(two.length, 14)
  assert.equal(two[0], '2026-12-28')
  assert.equal(two[13], '2027-01-10')
  assert.equal(new Set(two).size, 14)
})

test('app: la vista lavori ha il selettore 1/2 settimane e naviga con lo stesso passo', () => {
  assert.ok(work.includes('1 settimana'))
  assert.ok(work.includes('2 settimane'))
  assert.ok(work.includes('rangeDaysIso(start, weeks * 7)'))
  assert.ok(work.includes('step={weeks * 7}'))
  assert.ok(work.includes('to: days[days.length - 1]'), 'il caricamento copre tutto il periodo mostrato')
})

test('app: WeekNav senza passo esplicito resta a 7 giorni (modulo di creazione invariato)', () => {
  assert.ok(work.includes('step = 7'))
  assert.ok(form.includes('<WeekNav start={start} onChange={setStart} />'))
})
