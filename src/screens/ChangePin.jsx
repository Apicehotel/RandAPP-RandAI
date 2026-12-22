import { useState } from 'react'
import { changePin } from '../lib/auth.js'
import { isValidPin } from '../lib/admin.js'
import { apiceLogo } from '../lib/hotels.js'
import { Button, ErrorText, Field } from '../ui/kit.jsx'

// Primo accesso con PIN base: il cambio è obbligato e non si può saltare (nessun link di uscita,
// l'app mostra questa schermata finché il contesto ha mustChangePin). Il server verifica il PIN
// attuale e spegne must_change_pin: al successo si entra nell'app col contesto aggiornato.
export default function ChangePin({ ctx, onDone }) {
  const [current, setCurrent] = useState('')
  const [pin, setPin] = useState('')
  const [pin2, setPin2] = useState('')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')

  const submit = async (e) => {
    e.preventDefault()
    if (!isValidPin(current)) return setErr('Inserisci il PIN attuale (4 cifre)')
    if (!isValidPin(pin)) return setErr('Il nuovo PIN deve avere 4 cifre')
    if (pin === current) return setErr('Il nuovo PIN deve essere diverso da quello attuale')
    if (pin !== pin2) return setErr('I due PIN non sono uguali')
    setBusy(true); setErr('')
    try {
      await changePin({ currentPin: current, newPin: pin })
      onDone({ ...ctx, mustChangePin: false })
    } catch (er) { setErr(er.message) } finally { setBusy(false) }
  }
  const digits = (set) => (e) => { set(e.target.value.replace(/\D/g, '').slice(0, 4)); setErr('') }

  return (
    <div className="center">
      <div className="auth-box login">
        <div className="login-brand">
          <img className="brand-logo" src={apiceLogo} alt="ApiceHotel" width="132" height="132" />
          <h1>RandApp</h1>
          <strong>Cambia il tuo PIN</strong>
        </div>
        <div className="card stack login-card">
          <form className="stack" onSubmit={submit}>
            <p className="muted">Ciao {ctx?.name || ''}, hai fatto il primo accesso con un PIN provvisorio. Per continuare scegli un PIN personale di 4 cifre: senza, l'app non si può usare.</p>
            <Field label="PIN attuale" id="chg-current">
              <input id="chg-current" className="input pin-input" type="password" inputMode="numeric" autoComplete="current-password" maxLength={4}
                value={current} onChange={digits(setCurrent)} placeholder="••••" data-testid="change-current" />
            </Field>
            <Field label="Nuovo PIN" id="chg-pin">
              <input id="chg-pin" className="input pin-input" type="password" inputMode="numeric" autoComplete="new-password" maxLength={4}
                value={pin} onChange={digits(setPin)} placeholder="••••" data-testid="change-pin" />
            </Field>
            <Field label="Ripeti il PIN" id="chg-pin2">
              <input id="chg-pin2" className="input pin-input" type="password" inputMode="numeric" autoComplete="new-password" maxLength={4}
                value={pin2} onChange={digits(setPin2)} placeholder="••••" data-testid="change-pin2" />
            </Field>
            <ErrorText>{err}</ErrorText>
            <Button variant="primary" type="submit" block disabled={busy}>{busy ? 'SALVO…' : 'SALVA PIN →'}</Button>
          </form>
        </div>
      </div>
    </div>
  )
}
