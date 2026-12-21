import { autoFocusOnDesktop } from '../lib/autofocus.js'
import { useState } from 'react'
import { createAlert } from '../data/task.js'
import { listPresence } from '../data/presence.js'
import { presentNow, timeLabel } from '../lib/home.js'
import { can, roleLabel, PERM } from '../lib/permissions.js'
import { go, useAsync } from '../lib/hooks.js'
import { Button, ErrorText, Field } from '../ui/kit.jsx'

export default function TaskUrgentNew({ ctx }) {
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  // Anteprima «in struttura ora» come in HotelGio: chi è presente adesso è chi può ricevere
  // e prendere in carico l'avviso. Presenza solo a pulsante (RPC set_presence), niente GPS.
  // Se la lettura fallisce o manca il permesso, il modulo resta usabile e la scheda non compare.
  const canSeePresence = can(ctx.permissions, PERM.PRESENCE_VIEW)
  const presence = useAsync(
    () => (canSeePresence ? listPresence(ctx.hotelId) : Promise.resolve(null)),
    [ctx.hotelId, canSeePresence],
  )
  const here = presence.data ? presentNow(presence.data) : null

  const submit = async (e) => {
    e.preventDefault()
    if (!note.trim()) return setError("Scrivi cosa è successo")
    setBusy(true)
    setError('')
    try {
      const alert = await createAlert(ctx.hotelId, ctx.userId, note)
      go(`/task/urgent/${alert.id}`)
    } catch (err) {
      setError(err.message)
      setBusy(false)
    }
  }

  return (
    <form className="page" onSubmit={submit}>
      <a href="#/task/urgent">← Avvisi Urgenti</a>
      <h1>Nuovo avviso urgente</h1>
      <div className="card stack">
        <Field label="Cosa è successo e dove" id="note">
          <textarea id="note" className="textarea" value={note} onChange={(e) => setNote(e.target.value)}
            maxLength={300} placeholder="es. Perdita d'acqua in cucina, vicino al lavello" autoFocus={autoFocusOnDesktop} />
        </Field>
        <p className="muted">{note.length}/300</p>
        <ErrorText>{error}</ErrorText>
        <Button variant="primary" type="submit" block disabled={busy}>
          {busy ? 'Invio…' : 'Invia avviso'}
        </Button>
      </div>
      {here && (
        <div className="card stack">
          <h2>In struttura ora</h2>
          {here.length === 0 ? (
            <p className="muted">Nessuno risulta presente in questo momento.</p>
          ) : (
            <ul className="people">
              {here.map((p) => (
                <li key={p.user_id}>
                  <span className="who">{p.display_name}{p.user_id === ctx.userId ? ' (tu)' : ''}</span>
                  <span className="muted">{roleLabel(p.role)} · dalle {timeLabel(p.since)}</span>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </form>
  )
}
