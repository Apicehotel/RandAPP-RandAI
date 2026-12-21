import test from 'node:test'
import assert from 'node:assert/strict'
import {
  filterInterventions, sortInterventions, summarizeInterventions, localInputToIso, interventionStatusLabel,
  roomsProgress, interventionPeople, groupInterventionsByDay,
} from '../src/lib/interventions.js'

const mk = (id, status, scheduled_at, created_at = '2026-10-01T10:00:00Z') => ({ id, status, scheduled_at, created_at })

test('il filtro predefinito mostra solo gli aperti', () => {
  const items = [mk('a', 'da_fare'), mk('b', 'in_corso'), mk('c', 'fatto')]
  assert.deepEqual(filterInterventions(items, 'aperti').map((i) => i.id), ['a', 'b'])
  assert.deepEqual(filterInterventions(items, 'fatti').map((i) => i.id), ['c'])
  assert.equal(filterInterventions(items, 'tutti').length, 3)
})

test('ordine: prima in corso, poi programmati più vicini, poi senza data', () => {
  const items = [
    mk('senza', 'da_fare', null, '2026-10-01T10:00:00Z'),
    mk('tardi', 'da_fare', '2026-11-10T08:00:00Z'),
    mk('presto', 'da_fare', '2026-11-02T08:00:00Z'),
    mk('corso', 'in_corso', '2026-12-01T08:00:00Z'),
  ]
  assert.deepEqual(sortInterventions(items).map((i) => i.id), ['corso', 'presto', 'tardi', 'senza'])
})

test('riepilogo e etichette', () => {
  const items = [mk('a', 'da_fare'), mk('b', 'in_corso'), mk('c', 'fatto')]
  assert.deepEqual(summarizeInterventions(items), { open: 2, running: 1 })
  assert.equal(interventionStatusLabel('in_corso'), 'In corso')
})

test('data del modulo -> ISO, vuoto o non valido -> null', () => {
  assert.equal(localInputToIso(''), null)
  assert.equal(localInputToIso('boh'), null)
  assert.match(localInputToIso('2026-11-02T09:30'), /^2026-11-02T\d\d:\d\d:00\.000Z$/)
})

test('roomsProgress segue l ordine di rooms e conta le fatte', () => {
  const item = { rooms: ['101', '102', '103'], rooms_done: { '102': { at: '2026-11-02T09:00:00.000Z', by: 'Luca' } } }
  const p = roomsProgress(item)
  assert.equal(p.total, 3)
  assert.equal(p.done, 1)
  assert.deepEqual(p.rooms.map((r) => r.room), ['101', '102', '103'])
  assert.deepEqual(p.rooms[1], { room: '102', done: true, at: '2026-11-02T09:00:00.000Z', by: 'Luca' })
  assert.equal(p.rooms[0].done, false)
})

test('roomsProgress: rooms_done assente, null o vuoto -> 0 fatte', () => {
  for (const rooms_done of [undefined, null, {}]) {
    const p = roomsProgress({ rooms: ['101', '102'], rooms_done })
    assert.equal(p.total, 2)
    assert.equal(p.done, 0)
  }
})

test('roomsProgress: senza camere -> total 0 e nessuna riga', () => {
  for (const rooms of [undefined, null, []]) {
    assert.deepEqual(roomsProgress({ rooms, rooms_done: { '101': { at: null, by: null } } }), { total: 0, done: 0, rooms: [] })
  }
})

test('roomsProgress: una camera fuori da rooms viene ignorata', () => {
  const p = roomsProgress({ rooms: ['101'], rooms_done: { '999': { at: null, by: null } } })
  assert.equal(p.done, 0)
  assert.equal(p.rooms.length, 1)
})

test('roomsProgress: at e by nulli -> fatta senza data né nome', () => {
  const p = roomsProgress({ rooms: ['101'], rooms_done: { '101': { at: null, by: null } } })
  assert.deepEqual(p.rooms[0], { room: '101', done: true, at: null, by: null })
})

test('interventionPeople: created_by_name, poi il profilo, altrimenti null', () => {
  const staff = [{ user_id: 'u1', display_name: 'Anna' }]
  assert.equal(interventionPeople({ created_by_name: '  Marco ', created_by: 'u1' }, staff).createdBy, 'Marco')
  assert.equal(interventionPeople({ created_by_name: null, created_by: 'u1' }, staff).createdBy, 'Anna')
  assert.equal(interventionPeople({ created_by_name: null, created_by: 'zz' }, staff).createdBy, null)
  assert.equal(interventionPeople({ created_by_name: null, created_by: null }, undefined).createdBy, null)
})

test('interventionPeople: completedBy solo se fatto e con nome', () => {
  assert.equal(interventionPeople({ status: 'fatto', completed_by_name: 'Luca' }, []).completedBy, 'Luca')
  assert.equal(interventionPeople({ status: 'in_corso', completed_by_name: 'Luca' }, []).completedBy, null)
  assert.equal(interventionPeople({ status: 'fatto', completed_by_name: null }, []).completedBy, null)
})

import { floorOfRoom, groupRoomsByFloor, roomsPercent, lastRoomDone, interventionTimeline } from '../src/lib/interventions.js'

test('piano di una camera', () => {
  assert.equal(floorOfRoom('201'), 'Piano 2')
  assert.equal(floorOfRoom('1204'), 'Piano 12')
  assert.equal(floorOfRoom('7'), 'Piano 0')
  assert.equal(floorOfRoom('Hall'), 'Altre')
})

test('camere per piano: ordine dei piani e delle camere, conteggi', () => {
  const p = roomsProgress({ rooms: ['310', '201', 'Hall', '202', '301'], rooms_done: { 201: { at: '2026-11-16T10:00:00Z', by: 'Anna' } } })
  const g = groupRoomsByFloor(p)
  assert.deepEqual(g.map((x) => x.name), ['Piano 2', 'Piano 3', 'Altre'])
  assert.deepEqual(g[0].rooms.map((r) => r.room), ['201', '202'])
  assert.deepEqual([g[0].done, g[0].total, g[1].done, g[1].total], [1, 2, 0, 2])
  assert.equal(roomsPercent(p), 20)
  assert.equal(roomsPercent({ total: 0, done: 0, rooms: [] }), 0)
})

test('ultima camera e cronologia', () => {
  const p = roomsProgress({ rooms: ['201', '202'], rooms_done: { 201: { at: '2026-11-16T10:00:00Z', by: 'Anna' }, 202: { at: '2026-11-16T11:00:00Z', by: 'Luca' } } })
  assert.equal(lastRoomDone(p).room, '202')
  const item = { created_at: '2026-11-15T08:00:00Z', scheduled_at: '2026-11-16T08:00:00Z', scheduled_until: '2026-11-20T08:00:00Z', status: 'fatto', completed_at: '2026-11-16T12:00:00Z' }
  const t = interventionTimeline(item, p, { createdBy: 'Domenico', completedBy: 'Luca' })
  assert.deepEqual(t.map((x) => x.key), ['created', 'scheduled', 'rooms', 'done'])
  assert.equal(t[2].by, 'Luca')
  assert.equal(t[2].detail, 'ultima 202')
  assert.equal(interventionTimeline({ status: 'da_fare', created_at: '2026-11-15T08:00:00Z' }, roomsProgress({}), {}).length, 1)
})

import { interventionWhere } from '../src/lib/interventions.js'

test('luogo leggibile dell\'intervento', () => {
  const many = (rs) => ({ location: '201 +93', rooms: rs })
  const floor = (f, n) => Array.from({ length: n }, (_, i) => `${f}${String(i + 1).padStart(2, '0')}`)
  assert.equal(interventionWhere(many([...floor(2, 32), ...floor(3, 32), ...floor(4, 30)])), '94 camere · piani 2-4')
  assert.equal(interventionWhere(many([...floor(2, 3), ...floor(4, 2)])), '5 camere · piani 2, 4')
  assert.equal(interventionWhere(many(floor(3, 6))), '6 camere · piano 3')
  assert.equal(interventionWhere({ location: 'Hall', rooms: [] }), 'Hall')
  assert.equal(interventionWhere({ location: 'Camera 204', rooms: ['204'] }), 'Camera 204')
  assert.equal(interventionWhere({ rooms: ['204'] }), '204')
  assert.equal(interventionWhere({}), '')
})

test('groupInterventionsByDay: gruppi per giorno di completamento, Oggi/Ieri/data, più recenti prima', () => {
  const now = new Date(2026, 11, 21, 12, 0)
  const at = (d, h) => new Date(2026, 11, d, h, 0).toISOString()
  const items = [
    { id: 'vecchio', status: 'fatto', completed_at: at(18, 9), created_at: at(17, 9) },
    { id: 'oggi-presto', status: 'fatto', completed_at: at(21, 8), created_at: at(20, 9) },
    { id: 'ieri', status: 'fatto', completed_at: at(20, 18), created_at: at(19, 9) },
    { id: 'oggi-tardi', status: 'fatto', completed_at: at(21, 11), created_at: at(20, 10) },
  ]
  const g = groupInterventionsByDay(items, now)
  assert.deepEqual(g.map((x) => x.label), ['Oggi', 'Ieri', '18 dicembre'])
  assert.deepEqual(g[0].items.map((x) => x.id), ['oggi-tardi', 'oggi-presto'])
  assert.deepEqual(g[1].items.map((x) => x.id), ['ieri'])
})

test('groupInterventionsByDay: anno in etichetta se diverso; senza completed_at usa created_at; vuoto -> []', () => {
  const now = new Date(2026, 11, 21, 12, 0)
  const g = groupInterventionsByDay([
    { id: 'anno-scorso', status: 'fatto', completed_at: new Date(2025, 11, 31, 10, 0).toISOString(), created_at: new Date(2025, 11, 30, 9, 0).toISOString() },
    { id: 'senza-data', status: 'fatto', completed_at: null, created_at: new Date(2026, 11, 21, 7, 0).toISOString() },
  ], now)
  assert.deepEqual(g.map((x) => x.label), ['Oggi', '31 dicembre 2025'])
  assert.deepEqual(g[0].items.map((x) => x.id), ['senza-data'])
  assert.deepEqual(groupInterventionsByDay([], now), [])
  assert.deepEqual(groupInterventionsByDay(null, now), [])
})

test('groupInterventionsByDay: non modifica l\u2019array originale', () => {
  const items = [
    { id: 'a', status: 'fatto', completed_at: '2026-12-20T10:00:00.000Z', created_at: '2026-12-19T10:00:00.000Z' },
    { id: 'b', status: 'fatto', completed_at: '2026-12-21T10:00:00.000Z', created_at: '2026-12-19T11:00:00.000Z' },
  ]
  groupInterventionsByDay(items, new Date(2026, 11, 21, 12, 0))
  assert.deepEqual(items.map((i) => i.id), ['a', 'b'])
})
