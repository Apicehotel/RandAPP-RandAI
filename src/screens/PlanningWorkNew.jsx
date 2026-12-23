import { autoFocusOnDesktop } from '../lib/autofocus.js'
import { useRef, useState, useEffect } from 'react'
import { createWork, getWork, listWorkDaysOf, updateWork } from '../data/planning.js'
import { listStaff } from '../data/forms.js'
import { assignable, categoryOptions, clearDraft, loadDraft, saveDraft } from '../lib/forms.js'
import { go, useAsync } from '../lib/hooks.js'
import { dayLabel, markedDaysRemoved, todayIso, weekDaysIso, weekStartIso } from '../lib/planning.js'
import { CATEGORIES } from '../lib/queue.js'
import { Button, ErrorText, Field, Spinner } from '../ui/kit.jsx'
import { ChipPick, StaffPicker } from '../ui/forms.jsx'
import { WeekNav } from './PlanningWork.jsx'

const CATS = categoryOptions(CATEGORIES)

// editId: se presente il modulo modifica un lavoro esistente (niente bozza).
export default function PlanningWorkNew({ ctx, editId = null }) {
  const draft = useRef(editId ? null : loadDraft('work', ctx.hotelId, ctx.userId))
  const [form, setForm] = useState({ description: '', category: '', selected: [], assignees: [], ...(draft.current || {}) })
  const [start, setStart] = useState(() => weekStartIso(todayIso()))
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [confirmRisk, setConfirmRisk] = useState(false)
  const [hydrated, setHydrated] = useState(null)
  const { data: staff } = useAsync(() => listStaff(ctx.hotelId), [ctx.hotelId])
  const { data: current } = useAsync(() => (editId ? getWork(ctx.hotelId, editId) : null), [ctx.hotelId, editId])
  const { data: dayRows } = useAsync(() => (editId ? listWorkDaysOf(ctx.hotelId, editId) : null), [ctx.hotelId, editId])

  // In modifica i valori si caricano una volta sola dal lavoro esistente.
  useEffect(() => {
    if (editId && current?.id === editId && hydrated !== editId) {
      const days = [...(current.days || [])].sort()
      setForm({ description: current.description, category: current.category || '', selected: days, assignees: current.assignee_ids || [] })
      if (days.length) setStart(weekStartIso(days[0]))
      setHydrated(editId)
    }
  }, [current, editId, hydrated])

  useEffect(() => {
    if (editId) return undefined
    const t = setTimeout(() => saveDraft('work', ctx.hotelId, ctx.userId, form), 300)
    return () => clearTimeout(t)
  }, [form, ctx.hotelId, ctx.userId, editId])

  const pick = (key) => (value) => setForm((f) => ({ ...f, [key]: value }))
  const toggle = (iso) => {
    setConfirmRisk(false)
    setForm((f) => ({ ...f, selected: f.selected.includes(iso) ? f.selected.filter((d) => d !== iso) : [...f.selected, iso] }))
  }

  const removedMarked = editId ? markedDaysRemoved(dayRows || [], form.selected) : []

  const submit = async (e) => {
    e.preventDefault()
    if (!form.description.trim()) return setError('Scrivi quale lavoro')
    if (form.selected.length === 0) return setError('Scegli almeno un giorno')
    // Togliere giorni già segnati fa perdere il loro stato: prima si avvisa, poi si conferma.
    if (editId && removedMarked.length && !confirmRisk) return setConfirmRisk(true)
    setBusy(true)
    setError('')
    try {
      if (editId) {
        await updateWork(ctx.hotelId, editId, {
          description: form.description, days: form.selected, category: form.category, assignee_ids: form.assignees,
        })
        go(`/planning/work/${editId}`)
        return
      }
      const work = await createWork(ctx.hotelId, ctx.userId, {
        description: form.description, days: form.selected, category: form.category, assignee_ids: form.assignees,
      })
      clearDraft('work', ctx.hotelId, ctx.userId)
      go(`/planning/work/${work.id}`)
    } catch (err) {
      setError(editId ? `${err.message}. Riprova.` : `${err.message}. La bozza resta sul telefono: riprova.`)
      setBusy(false)
    }
  }

  if (editId && hydrated !== editId) {
    return (
      <div className="page">
        <a href={`#/planning/work/${editId}`}>← Lavoro</a>
        <h1>Modifica lavoro</h1>
        <Spinner />
      </div>
    )
  }

  return (
    <form className="page" onSubmit={submit}>
      <a href={editId ? `#/planning/work/${editId}` : '#/planning/work'}>← {editId ? 'Lavoro' : 'Planning Lavori'}</a>
      <h1>{editId ? 'Modifica lavoro' : 'Nuovo lavoro'}</h1>
      <div className="card stack">
        <Field label="Quale lavoro" id="description">
          <input id="description" name="description" autoComplete="off" className="input" value={form.description} onChange={(e) => pick('description')(e.target.value)} maxLength={200} autoFocus={autoFocusOnDesktop} />
        </Field>
        <div className="stack">
          <span className="field-label">Categoria (facoltativo)</span>
          <ChipPick label="Categoria" options={CATS} value={form.category} onChange={(v) => pick('category')(form.category === v ? '' : v)} />
        </div>
        <div className="stack">
          <span className="field-label">Giorni (anche di settimane diverse)</span>
          <WeekNav start={start} onChange={setStart} />
          <div className="chips wrap" role="group" aria-label="Giorni">
            {weekDaysIso(start).map((d) => (
              <button type="button" key={d} className="chip" aria-pressed={form.selected.includes(d)} onClick={() => toggle(d)}>
                {dayLabel(d)}
              </button>
            ))}
          </div>
          {form.selected.length > 0 && <p className="muted">Scelti: {[...form.selected].sort().map(dayLabel).join(' · ')}</p>}
        </div>
        <div className="stack">
          <span className="field-label">Chi lo esegue (facoltativo){form.assignees.length ? ` · ${form.assignees.length}` : ''}</span>
          <StaffPicker staff={assignable(staff)} selected={form.assignees} onChange={pick('assignees')} />
        </div>
        {confirmRisk && (
          <p className="error" role="alert">
            Togliendo {removedMarked.length === 1 ? 'un giorno già segnato' : `${removedMarked.length} giorni già segnati`} perdi il loro stato (fatto / da finire): i giorni tolti finiscono nel cestino. Premi «Conferma e salva» per continuare.
          </p>
        )}
        <ErrorText>{error}</ErrorText>
        <Button variant="primary" type="submit" block disabled={busy}>
          {busy ? 'Salvo…' : confirmRisk ? 'Conferma e salva' : editId ? 'Salva modifiche' : 'Aggiungi al planning'}
        </Button>
      </div>
    </form>
  )
}
