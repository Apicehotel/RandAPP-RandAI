import { Fragment, useEffect, useRef, useState } from 'react'
import { askRandAIDetailed, prepareRandAIAction, executeRandAIAction, rejectRandAIAction } from './client.js'
import {
  actionTargetsFromReply, planCardView, formatExecuteResult, isPlanExpired,
  GATEWAY_ACTIONS, URGENCY_CHOICES,
} from '../lib/randai.js'
import { urgencyLabel } from '../lib/queue.js'
import { hotelById } from '../lib/hotels.js'
import { Icon } from '../ui/kit.jsx'

// Chat con RandAI. Finché `live` è falso il campo di scrittura resta spento.
// Le risposte possono portare dei bersagli azione (segnalazioni citate o nel contesto):
// da lì parte il flusso del gateway — prepare → scheda di conferma → execute/rifiuta.
// RandAI propone, l'utente conferma: senza conferma non si scrive nulla.
export default function RandAI({ live = false, ctx = {} }) {
  const [messages, setMessages] = useState([])
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const [flows, setFlows] = useState({})
  const end = useRef(null)

  useEffect(() => { end.current?.scrollIntoView?.({ block: 'end' }) }, [messages, busy, flows])

  const hotelLabel = hotelById(ctx.hotelId)?.name || ctx.hotelId || ''
  const setFlow = (key, flow) => setFlows((prev) => ({ ...prev, [key]: flow }))

  async function send(e) {
    e.preventDefault()
    const q = text.trim()
    if (!q || busy || !live) return
    const next = [...messages, { role: 'user', text: q }]
    setMessages(next)
    setText('')
    setBusy(true)
    try {
      const { text: reply, payload } = await askRandAIDetailed({ hotelId: ctx.hotelId, messages: next })
      setMessages([...next, { role: 'ai', text: String(reply), targets: actionTargetsFromReply(payload) }])
    } catch (err) {
      setMessages([...next, { role: 'ai', text: err.message, error: true }])
    } finally {
      setBusy(false)
    }
  }

  async function doPrepare(key, target, actionType, input) {
    setFlow(key, { phase: 'preparing', actionType })
    try {
      const plan = await prepareRandAIAction({ hotelId: ctx.hotelId, actionType, issueId: target.issueId, input })
      setFlow(key, { phase: 'pending', actionType, plan })
    } catch (err) {
      setFlow(key, { phase: 'error', actionType, note: err.message })
    }
  }

  function chooseAction(key, target, def) {
    if (def.needsInput) setFlow(key, { phase: 'input', actionType: def.type, inputValue: def.needsInput === 'priority' ? 'alta' : '' })
    else void doPrepare(key, target, def.type, {})
  }

  async function doApprove(key, flow) {
    if (isPlanExpired(flow.plan)) { setFlow(key, { ...flow, phase: 'expired' }); return }
    setFlow(key, { ...flow, phase: 'executing' })
    try {
      const payload = await executeRandAIAction({ hotelId: ctx.hotelId, approvalId: flow.plan.approval_id })
      setFlow(key, { ...flow, phase: 'done', note: formatExecuteResult(payload) })
    } catch (err) {
      if (err.code === 'approval_expired') setFlow(key, { ...flow, phase: 'expired' })
      else setFlow(key, { ...flow, phase: 'error', note: err.message })
    }
  }

  async function doReject(key, flow) {
    setFlow(key, { ...flow, phase: 'rejecting' })
    try {
      await rejectRandAIAction({ hotelId: ctx.hotelId, approvalId: flow.plan.approval_id })
      setFlow(key, { ...flow, phase: 'rejected' })
    } catch (err) {
      setFlow(key, { ...flow, phase: 'error', note: err.message })
    }
  }

  function renderTarget(msgIndex, target) {
    const key = `${msgIndex}:${target.issueId}`
    const flow = flows[key] || { phase: 'idle' }
    const reset = () => setFlow(key, { phase: 'idle' })
    return (
      <div className="randai-actions" key={target.issueId}>
        <div className="randai-actions-head">
          <Icon name="wrench" size={14} /> Segnalazione{target.room ? ` — ${target.room}` : ''}
        </div>
        {flow.phase === 'idle' && (
          <div className="randai-actions-btns">
            {GATEWAY_ACTIONS.map((def) => (
              <button key={def.type} type="button" className="btn" onClick={() => chooseAction(key, target, def)}>{def.label}</button>
            ))}
          </div>
        )}
        {flow.phase === 'input' && (
          <form
            className="randai-actions-form"
            onSubmit={(e) => {
              e.preventDefault()
              const def = GATEWAY_ACTIONS.find((a) => a.type === flow.actionType)
              const input = def?.needsInput === 'priority' ? { priority: flow.inputValue } : { partName: flow.inputValue }
              void doPrepare(key, target, flow.actionType, input)
            }}
          >
            {GATEWAY_ACTIONS.find((a) => a.type === flow.actionType)?.needsInput === 'priority' ? (
              <select value={flow.inputValue} onChange={(e) => setFlow(key, { ...flow, inputValue: e.target.value })} aria-label="Nuova urgenza">
                {URGENCY_CHOICES.map((u) => <option key={u} value={u}>{urgencyLabel(u)}</option>)}
              </select>
            ) : (
              <input
                value={flow.inputValue}
                onChange={(e) => setFlow(key, { ...flow, inputValue: e.target.value })}
                placeholder="Nome del pezzo atteso"
                aria-label="Nome del pezzo atteso"
                maxLength={180}
              />
            )}
            <button type="submit" className="btn primary" disabled={!String(flow.inputValue || '').trim()}>Prepara anteprima</button>
            <button type="button" className="btn" onClick={reset}>Annulla</button>
          </form>
        )}
        {flow.phase === 'preparing' && <span className="muted">Preparo l&rsquo;anteprima…</span>}
        {(flow.phase === 'pending' || flow.phase === 'executing' || flow.phase === 'rejecting') && flow.plan && (() => {
          const view = planCardView(flow.plan, { hotelLabel })
          return (
            <div className="randai-card">
              <strong>{view.title}</strong>
              {view.room && <span>Camera/zona: {view.room}</span>}
              {view.hotelLabel && <span>Struttura: {view.hotelLabel}</span>}
              {view.lines.map((line, i) => <span key={i}>{line}</span>)}
              {view.expiresText && <span className="muted">{view.expiresText} — senza la tua conferma non cambia nulla.</span>}
              <div className="randai-actions-btns">
                <button type="button" className="btn primary" disabled={flow.phase !== 'pending'} onClick={() => void doApprove(key, flow)}>
                  {flow.phase === 'executing' ? 'Applico…' : 'Approva ed esegui'}
                </button>
                <button type="button" className="btn" disabled={flow.phase !== 'pending'} onClick={() => void doReject(key, flow)}>
                  {flow.phase === 'rejecting' ? 'Annullo…' : 'Rifiuta'}
                </button>
              </div>
            </div>
          )
        })()}
        {flow.phase === 'expired' && (
          <div className="randai-card">
            <span>Approvazione scaduta: il piano non è più valido.</span>
            <div className="randai-actions-btns">
              <button type="button" className="btn" onClick={reset}>Prepara di nuovo</button>
            </div>
          </div>
        )}
        {flow.phase === 'done' && <span className="randai-done"><Icon name="check" size={14} /> {flow.note}</span>}
        {flow.phase === 'rejected' && <span className="muted">Azione annullata: non è cambiato nulla.</span>}
        {flow.phase === 'error' && (
          <div className="randai-card">
            <span>{flow.note}</span>
            <div className="randai-actions-btns">
              <button type="button" className="btn" onClick={reset}>Riprova</button>
            </div>
          </div>
        )}
      </div>
    )
  }

  return (
    <div className="chat">
      <div className="chat-log" role="log" aria-live="polite">
        <div className="bubble ai">
          <strong>RandAI</strong>
          <span>{live ? 'Ciao! Chiedimi qualcosa su segnalazioni, interventi, planning o sensori.' : 'La chat è pronta ma RandAI è in pausa: verrà attivato dopo il lancio dell\u2019app.'}</span>
        </div>
        {messages.map((m, i) => (
          <Fragment key={i}>
            <div className={`bubble ${m.role}${m.error ? ' error' : ''}`}>{m.text}</div>
            {m.role === 'ai' && live && (m.targets || []).map((t) => renderTarget(i, t))}
          </Fragment>
        ))}
        {busy && <div className="bubble ai muted">Sto pensando…</div>}
        <div ref={end} />
      </div>
      <form className="chat-compose" onSubmit={send}>
        <input
          name="message" autoComplete="off"
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder={live ? 'Scrivi a RandAI…' : 'RandAI è in pausa'}
          disabled={!live}
          maxLength={1000}
          aria-label="Messaggio per RandAI"
        />
        <button type="submit" className="btn primary" disabled={!live || busy || !text.trim()} aria-label="Invia">
          <Icon name="send" size={18} />
        </button>
      </form>
    </div>
  )
}
