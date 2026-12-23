import { useCallback, useState } from 'react'
import { deleteWork, getWork, listWorkDays, listWorkDaysOf, setWorkDayNote, setWorkDayStatus, setWorkDayStatusFollowing } from '../data/planning.js'
import { listStaff } from '../data/forms.js'
import { staffNames } from '../lib/forms.js'
import { useAsync, go } from '../lib/hooks.js'
import { usePlanningRealtime } from '../lib/planning-realtime.js'
import { can, PERM } from '../lib/permissions.js'
import {
  addDaysIso, dayLabel, dayStats, followingOpenDays, liveDays, rangeDaysIso, shortDate, todayIso, weekStartIso, workDayLabel, workDaysOn,
} from '../lib/planning.js'
import { Badge, Button, ErrorText, Spinner } from '../ui/kit.jsx'
import { PrepList } from './PlanningSale.jsx'

export function WeekNav({ start, onChange, step = 7 }) {
  const end = addDaysIso(start, step - 1)
  return (
    <div className="row weeknav">
      <button type="button" className="chip" onClick={() => onChange(addDaysIso(start, -step))} aria-label="Settimana precedente">←</button>
      <button type="button" className="chip" onClick={() => onChange(weekStartIso(todayIso()))}>
        {shortDate(start)} – {shortDate(end)}
      </button>
      <button type="button" className="chip" onClick={() => onChange(addDaysIso(start, step))} aria-label="Settimana successiva">→</button>
    </div>
  )
}

export function Stats({ stats }) {
  return (
    <div className="stats3">
      <div className="card"><span className="stat-num">{stats.today}</span><span className="muted">Oggi</span></div>
      <div className="card"><span className="stat-num warn">{stats.finish}</span><span className="muted">Da finire</span></div>
      <div className="card"><span className="stat-num ok">{stats.done}</span><span className="muted">Fatti oggi</span></div>
    </div>
  )
}

// «Sposta nel cestino»: eliminazione con conferma in due passi (migration 0058).
// La riga resta ripristinabile per 7 giorni da Impostazioni → Cestino (solo admin).
export function TrashCard({ text, onDelete, backHref }) {
  const [confirm, setConfirm] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const run = async () => {
    setBusy(true)
    setError('')
    try {
      await onDelete()
      go(backHref)
    } catch (e) { setError(e.message); setBusy(false) }
  }
  return (
    <div className="card stack">
      <h2>Cestino</h2>
      <div className="muted">{text}</div>
      {!confirm ? (
        <Button disabled={busy} onClick={() => setConfirm(true)}>Sposta nel cestino</Button>
      ) : (
        <div className="row">
          <Button disabled={busy} onClick={() => setConfirm(false)}>Annulla</Button>
          <Button variant="primary" disabled={busy} onClick={run}>{busy ? 'Sposto…' : 'Conferma: sposta nel cestino'}</Button>
        </div>
      )}
      <ErrorText>{error}</ErrorText>
    </div>
  )
}

const time = (iso) => new Date(iso).toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit' })

// Una riga = un giorno di un lavoro, con le sue azioni (✓ Fatto · Da finire · Annulla giorno).
// `following` = quanti giorni successivi ancora aperti ha lo stesso lavoro: dopo aver
// segnato Fatto/Da finire la riga propone di applicare lo stesso stato anche a loro (0061).
export function WorkDayRow({ row, canUpdate, onChanged, showDay = false, following = 0 }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [editingNote, setEditingNote] = useState(false)
  const [noteText, setNoteText] = useState('')
  const [offer, setOffer] = useState(null)
  const [appliedMsg, setAppliedMsg] = useState('')
  const done = row.status === 'fatto'
  const finish = row.status === 'da_finire'

  const act = async (status) => {
    setBusy(true)
    setError('')
    setAppliedMsg('')
    try {
      await setWorkDayStatus(row.id, status)
      setOffer((status === 'fatto' || status === 'da_finire') && following > 0 ? status : null)
      await onChanged?.()
    } catch (e) {
      setError(e.message)
    } finally {
      setBusy(false)
    }
  }

  const applyFollowing = async () => {
    setBusy(true)
    setError('')
    try {
      const count = await setWorkDayStatusFollowing(row.id, offer)
      setOffer(null)
      setAppliedMsg(count > 0
        ? `Applicato anche a ${count} giorn${count === 1 ? 'o' : 'i'} successiv${count === 1 ? 'o' : 'i'}`
        : 'Nessun altro giorno da aggiornare')
      await onChanged?.()
    } catch (e) {
      setError(e.message)
    } finally {
      setBusy(false)
    }
  }

  const saveNote = async () => {
    setBusy(true)
    setError('')
    try {
      await setWorkDayNote(row.id, noteText)
      setEditingNote(false)
      await onChanged?.()
    } catch (e) {
      setError(e.message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <article className="card dayrow" data-status={row.status}>
      <div className="dayrow-main">
        {canUpdate ? (
          <button type="button" className="tick" disabled={busy} aria-label={done ? 'Riapri' : 'Segna fatto'}
            data-on={done || undefined} onClick={() => act(done ? 'da_fare' : 'fatto')}>{done ? '✓' : '·'}</button>
        ) : <span className="tick" data-on={done || undefined}>{done ? '✓' : '·'}</span>}
        <div>
          <a className="title" href={`#/planning/work/${row.work_id}`} style={{ textDecoration: done ? 'line-through' : 'none' }}>{row.description}</a>
          {showDay && <small className="muted"> · {dayLabel(row.day)}</small>}
          {row.category && <small className="muted"> · {row.category}</small>}
          {done && row.status_by_name && <small className="ok-text">Fatto da {row.status_by_name}{row.status_at ? ` · ${time(row.status_at)}` : ''}</small>}
          {finish && <small className="warn-text">Da finire{row.status_by_name ? ` · ${row.status_by_name}` : ''}</small>}
          {row.note && <small className="muted">Nota: {row.note}</small>}
        </div>
      </div>
      {canUpdate && !done && (
        <div className="row dayrow-actions">
          <Button disabled={busy} onClick={() => act('annullato')}>Annulla giorno</Button>
          <Button disabled={busy} onClick={() => act(finish ? 'da_fare' : 'da_finire')}>{finish ? 'Da fare' : 'Da finire'}</Button>
          <Button variant="primary" disabled={busy} onClick={() => act('fatto')}>✓ Fatto</Button>
        </div>
      )}
      {canUpdate && offer && (
        <div className="row dayrow-actions">
          <span className="muted">Applicare «{workDayLabel(offer)}» anche ai {following} giorn{following === 1 ? 'o' : 'i'} successiv{following === 1 ? 'o' : 'i'}?</span>
          <Button disabled={busy} onClick={() => setOffer(null)}>No</Button>
          <Button variant="primary" disabled={busy} onClick={applyFollowing}>Applica anche ai successivi</Button>
        </div>
      )}
      {appliedMsg && <small className="ok-text">{appliedMsg}</small>}
      {canUpdate && !editingNote && (
        <div className="row">
          <Button disabled={busy} onClick={() => { setNoteText(row.note || ''); setEditingNote(true) }}>{row.note ? 'Modifica nota' : 'Aggiungi nota'}</Button>
        </div>
      )}
      {canUpdate && editingNote && (
        <div className="stack">
          <textarea className="textarea" value={noteText} maxLength={500} onChange={(e) => setNoteText(e.target.value)} aria-label="Nota del giorno" placeholder="Es. rimandato al pomeriggio" />
          <div className="row">
            <Button disabled={busy} onClick={() => setEditingNote(false)}>Annulla</Button>
            <Button variant="primary" disabled={busy} onClick={saveNote}>Salva nota</Button>
          </div>
        </div>
      )}
      <ErrorText>{error}</ErrorText>
    </article>
  )
}

function WorkWeek({ ctx }) {
  const [start, setStart] = useState(() => weekStartIso(todayIso()))
  const [weeks, setWeeks] = useState(1)
  const days = rangeDaysIso(start, weeks * 7)
  const today = todayIso()
  const canUpdate = can(ctx.permissions, PERM.PLANNING_WORK_UPDATE)
  const { data, error, loading, reload } = useAsync(
    () => listWorkDays(ctx.hotelId, { from: start, to: days[days.length - 1] }),
    [ctx.hotelId, start, weeks],
  )
  usePlanningRealtime(ctx.hotelId, reload)
  const rows = data || []

  return (
    <div className="stack">
      <Stats stats={dayStats(rows, today)} />
      <div className="two" role="group" aria-label="Ampiezza della vista">
        <button type="button" className="chip" aria-pressed={weeks === 1} onClick={() => setWeeks(1)}>1 settimana</button>
        <button type="button" className="chip" aria-pressed={weeks === 2} onClick={() => setWeeks(2)}>2 settimane</button>
      </div>
      <WeekNav start={start} onChange={setStart} step={weeks * 7} />

      {loading && !data && <Spinner />}
      <ErrorText>{error}</ErrorText>
      {error && <Button onClick={reload}>Riprova</Button>}

      {days.map((d) => (
        <section key={d} className="stack" data-today={d === today || undefined}>
          <h2>{dayLabel(d)}{d === today ? ' · oggi' : ''}</h2>
          {workDaysOn(rows, d).length ? (
            <div className="list">
              {workDaysOn(rows, d).map((r) => <WorkDayRow key={r.id} row={r} canUpdate={canUpdate} onChanged={reload} following={followingOpenDays(rows, r).length} />)}
            </div>
          ) : <p className="muted">Nessun lavoro.</p>}
        </section>
      ))}
    </div>
  )
}

// Planning Lavori: due sezioni — i lavori organizzati e le sale da preparare.
export function WorkList({ ctx }) {
  const showPrep = can(ctx.permissions, PERM.PLANNING_SALE_VIEW)
  const [tab, setTab] = useState('lavori')
  return (
    <div className="page">
      <a href="#/planning">← Planning</a>
      <div className="row">
        <h1>Planning Lavori</h1>
        {tab === 'lavori' && can(ctx.permissions, PERM.PLANNING_WORK_CREATE) && (
          <Button variant="primary" onClick={() => go('/planning/work/new')}>+ Nuovo</Button>
        )}
      </div>
      {showPrep && (
        <div className="two" role="group" aria-label="Sezione">
          <button type="button" className="chip" aria-pressed={tab === 'lavori'} onClick={() => setTab('lavori')}>Lavori</button>
          <button type="button" className="chip" aria-pressed={tab === 'sale'} onClick={() => setTab('sale')}>Sale da preparare</button>
        </div>
      )}
      {tab === 'lavori' || !showPrep ? <WorkWeek ctx={ctx} /> : <PrepList ctx={ctx} />}
    </div>
  )
}

export function WorkDetail({ ctx, id }) {
  const { data: item, error, loading, reload: reloadItem } = useAsync(() => getWork(ctx.hotelId, id), [ctx.hotelId, id])
  const { data: daysData, reload } = useAsync(() => listWorkDaysOf(ctx.hotelId, id), [ctx.hotelId, id])
  const reloadAll = useCallback(() => { reloadItem(); reload() }, [reloadItem, reload])
  usePlanningRealtime(ctx.hotelId, reloadAll)
  const { data: staff } = useAsync(() => listStaff(ctx.hotelId), [ctx.hotelId])
  const canUpdate = can(ctx.permissions, PERM.PLANNING_WORK_UPDATE)

  if (loading && !item) return <Spinner />
  if (error) return <div className="page"><ErrorText>{error}</ErrorText></div>
  if (!item) return <div className="page"><p className="muted">Lavoro non trovato.</p></div>
  const rows = liveDays(daysData)

  return (
    <div className="page">
      <a href="#/planning/work">← Planning Lavori</a>
      <div className="card stack">
        <div className="row">
          <h1>{item.description}</h1>
          {canUpdate && <a href={`#/planning/work/edit/${item.id}`}>Modifica</a>}
        </div>
        {item.category && <div><Badge>{item.category}</Badge></div>}
        {item.assignee_ids?.length > 0 && <div className="muted">Assegnato a: {staffNames(staff, item.assignee_ids).join(', ') || `${item.assignee_ids.length} persone`}</div>}
        <div className="muted">{rows.length} giorn{rows.length === 1 ? 'o' : 'i'}: {rows.map((r) => `${shortDate(r.day)} (${workDayLabel(r.status).toLowerCase()})`).join(' · ')}</div>
      </div>
      <h2>Giorni</h2>
      <div className="list">
        {rows.map((r) => <WorkDayRow key={r.id} row={r} canUpdate={canUpdate} onChanged={reload} showDay following={followingOpenDays(rows, r).length} />)}
      </div>
      {canUpdate && (
        <TrashCard
          text="Sposta il lavoro nel cestino: per 7 giorni un amministratore può ripristinarlo da Impostazioni → Cestino, poi si elimina per sempre. Vanno nel cestino anche i giorni del lavoro, con i loro stati."
          onDelete={() => deleteWork(ctx.hotelId, item.id)}
          backHref="/planning/work"
        />
      )}
    </div>
  )
}
