import { onBecameVisible } from '../lib/visibility.js'
import { Component, Suspense, useEffect, useState } from 'react'
import { isConfigured, missingConfig } from '../lib/supabase.js'
import { canResumeOffline, hasActiveSession, loadContext, onSessionLost, verifySession } from '../lib/auth.js'
import { lazyWithRetry } from '../lib/lazy-retry.js'
import { useRoute } from '../lib/hooks.js'
import { can, PERM } from '../lib/permissions.js'
import { randaiEnabled, loadRandAI } from '../randai/index.js'
import Shell from '../ui/Shell.jsx'
import Login from '../screens/Login.jsx'
import Recover from '../screens/Recover.jsx'
const TechnicianPortal = lazyWithRetry(() => import('../screens/TechnicianPortal.jsx'))
import { LocalErrors } from '../screens/ErrorLog.jsx'
import { logError } from '../lib/errorlog.js'
import { Spinner } from '../ui/kit.jsx'

// Ogni schermata si scarica solo quando la apri.
const Phones = lazyWithRetry(() => import('../screens/Phones.jsx'))
const Settings = lazyWithRetry(() => import('../screens/Settings.jsx'))
const Home = lazyWithRetry(() => import('../screens/Home.jsx'))
const IssueList = lazyWithRetry(() => import('../screens/Issues.jsx').then((m) => ({ default: m.IssueList })))
const IssueDetail = lazyWithRetry(() => import('../screens/Issues.jsx').then((m) => ({ default: m.IssueDetail })))
const IssueNew = lazyWithRetry(() => import('../screens/IssueNew.jsx'))
const InterventionList = lazyWithRetry(() => import('../screens/Interventions.jsx').then((m) => ({ default: m.InterventionList })))
const InterventionDetail = lazyWithRetry(() => import('../screens/Interventions.jsx').then((m) => ({ default: m.InterventionDetail })))
const InterventionNew = lazyWithRetry(() => import('../screens/InterventionNew.jsx'))
const Planning = lazyWithRetry(() => import('../screens/Planning.jsx'))
const WorkList = lazyWithRetry(() => import('../screens/PlanningWork.jsx').then((m) => ({ default: m.WorkList })))
const WorkDetail = lazyWithRetry(() => import('../screens/PlanningWork.jsx').then((m) => ({ default: m.WorkDetail })))
const WorkNew = lazyWithRetry(() => import('../screens/PlanningWorkNew.jsx'))
const SaleList = lazyWithRetry(() => import('../screens/PlanningSale.jsx').then((m) => ({ default: m.SaleList })))
const SaleDetail = lazyWithRetry(() => import('../screens/PlanningSale.jsx').then((m) => ({ default: m.SaleDetail })))
const SaleConfig = lazyWithRetry(() => import('../screens/PlanningSaleConfig.jsx'))
const SaleNew = lazyWithRetry(() => import('../screens/PlanningSaleNew.jsx'))
const Notifications = lazyWithRetry(() => import('../screens/Notifications.jsx'))
const Chat = lazyWithRetry(() => import('../screens/Chat.jsx'))
const NotificationSettings = lazyWithRetry(() => import('../screens/Notifications.jsx').then((m) => ({ default: m.NotificationSettings })))
const Task = lazyWithRetry(() => import('../screens/Task.jsx'))
const AlertList = lazyWithRetry(() => import('../screens/TaskUrgent.jsx').then((m) => ({ default: m.AlertList })))
const AlertDetail = lazyWithRetry(() => import('../screens/TaskUrgent.jsx').then((m) => ({ default: m.AlertDetail })))
const AlertNew = lazyWithRetry(() => import('../screens/TaskUrgentNew.jsx'))
const ReminderList = lazyWithRetry(() => import('../screens/TaskReminders.jsx').then((m) => ({ default: m.ReminderList })))
const ReminderDetail = lazyWithRetry(() => import('../screens/TaskReminders.jsx').then((m) => ({ default: m.ReminderDetail })))
const ReminderNew = lazyWithRetry(() => import('../screens/TaskReminderNew.jsx'))
const ErrorLog = lazyWithRetry(() => import('../screens/ErrorLog.jsx'))
const Profile = lazyWithRetry(() => import('../screens/Profile.jsx'))
const Operations = lazyWithRetry(() => import('../screens/Operations.jsx'))
const ItemList = lazyWithRetry(() => import('../screens/Warehouse.jsx').then((m) => ({ default: m.ItemList })))
const ItemDetail = lazyWithRetry(() => import('../screens/Warehouse.jsx').then((m) => ({ default: m.ItemDetail })))
const WarehouseNew = lazyWithRetry(() => import('../screens/WarehouseNew.jsx'))
const Supplies = lazyWithRetry(() => import('../screens/Supplies.jsx'))
const SupplyNew = lazyWithRetry(() => import('../screens/SupplyNew.jsx'))
const SupplyProducts = lazyWithRetry(() => import('../screens/SupplyProducts.jsx'))
const Housekeeping = lazyWithRetry(() => import('../screens/Housekeeping.jsx'))
const Sensors = lazyWithRetry(() => import('../screens/Sensors.jsx'))
const SensorNew = lazyWithRetry(() => import('../screens/SensorNew.jsx'))
const Technicians = lazyWithRetry(() => import('../screens/Technicians.jsx'))
const RandAI = lazyWithRetry(loadRandAI)

class ScreenBoundary extends Component {
  state = { failed: false }
  static getDerivedStateFromError() { return { failed: true } }
  componentDidCatch(error, info) { logError('disegno', error, info?.componentStack) }
  render() {
    if (!this.state.failed) return this.props.children
    return <div className="page"><p>Impossibile aprire questa schermata.</p><button className="btn" onClick={() => this.setState({ failed: false })}>Riprova</button><a href="#/home">Torna alla Home</a></div>
  }
}

const HOTEL_KEY = 'randapp.hotel'
const readHotel = () => {
  try { return localStorage.getItem(HOTEL_KEY) } catch { return null }
}
const writeHotel = (id) => {
  try { id ? localStorage.setItem(HOTEL_KEY, id) : localStorage.removeItem(HOTEL_KEY) } catch { /* ignora */ }
}

function SetupNeeded() {
  return (
    <div className="center">
      <div className="auth-box">
        <h1>Configurazione mancante</h1>
        <p className="muted">Imposta queste variabili d'ambiente e rifai il build:</p>
        <div className="card stack">
          {missingConfig.map((name) => <code key={name}>{name}</code>)}
        </div>
        <LocalErrors />
      </div>
    </div>
  )
}

const NoAccess = ({ text }) => <div className="page"><p className="muted">{text}</p></div>

// Planning: hub + Planning Lavori + Planning Sale, ognuno col suo permesso.
function PlanningScreen({ route, ctx }) {
  const has = (perm) => can(ctx.permissions, perm)
  const parts = route.split('/').filter(Boolean) // ['planning', 'work'|'sale', 'new'|<id>]
  const [, section, third] = parts

  if (section === 'work') {
    if (!has(PERM.PLANNING_WORK_VIEW)) return <NoAccess text="Non hai i permessi per il Planning Lavori." />
    if (third === 'new') {
      return has(PERM.PLANNING_WORK_CREATE) ? <WorkNew ctx={ctx} /> : <NoAccess text="Non puoi aggiungere lavori." />
    }
    if (third === 'edit') {
      return has(PERM.PLANNING_WORK_UPDATE) ? <WorkNew ctx={ctx} editId={parts[3]} /> : <NoAccess text="Non puoi modificare i lavori." />
    }
    return third ? <WorkDetail ctx={ctx} id={third} /> : <WorkList ctx={ctx} />
  }
  if (section === 'sale') {
    if (!has(PERM.PLANNING_SALE_VIEW)) return <NoAccess text="Non hai i permessi per il Planning Sale." />
    if (third === 'new') {
      return has(PERM.PLANNING_SALE_CREATE) ? <SaleNew ctx={ctx} /> : <NoAccess text="Non puoi prenotare le sale." />
    }
    if (third === 'edit') {
      return has(PERM.PLANNING_SALE_UPDATE) ? <SaleNew ctx={ctx} editId={parts[3]} /> : <NoAccess text="Non puoi modificare le prenotazioni." />
    }
    if (third === 'config') {
      return has(PERM.PLANNING_SALE_MANAGE) ? <SaleConfig ctx={ctx} /> : <NoAccess text="Non puoi configurare le sale." />
    }
    return third ? <SaleDetail ctx={ctx} id={third} /> : <SaleList ctx={ctx} />
  }
  if (!has(PERM.PLANNING_WORK_VIEW) && !has(PERM.PLANNING_SALE_VIEW)) {
    return <NoAccess text="Non hai i permessi per vedere il Planning." />
  }
  return <Planning ctx={ctx} />
}

// Task: hub + Avvisi Urgenti + Promemoria, ognuno col suo permesso.
function TaskScreen({ route, ctx }) {
  const has = (perm) => can(ctx.permissions, perm)
  const [, section, third] = route.split('/').filter(Boolean) // ['task', 'urgent'|'reminders', 'new'|<id>]

  if (section === 'urgent') {
    if (!has(PERM.URGENT_VIEW)) return <NoAccess text="Non hai i permessi per gli Avvisi Urgenti." />
    if (third === 'new') {
      return has(PERM.URGENT_CREATE) ? <AlertNew ctx={ctx} /> : <NoAccess text="Non puoi inviare avvisi." />
    }
    return third ? <AlertDetail ctx={ctx} id={third} /> : <AlertList ctx={ctx} />
  }
  if (section === 'reminders') {
    if (!has(PERM.REMINDERS_VIEW)) return <NoAccess text="Non hai i permessi per i Promemoria." />
    if (third === 'new') {
      return has(PERM.REMINDERS_CREATE) ? <ReminderNew ctx={ctx} /> : <NoAccess text="Non puoi creare promemoria." />
    }
    return third ? <ReminderDetail ctx={ctx} id={third} /> : <ReminderList ctx={ctx} />
  }
  if (!has(PERM.URGENT_VIEW) && !has(PERM.REMINDERS_VIEW)) {
    return <NoAccess text="Non hai i permessi per vedere i Task." />
  }
  return <Task ctx={ctx} />
}

// Moduli di gestione: Magazzino, Rifornimento, Housekeeping, Sensori. Ognuno col suo permesso.
function ManagementScreen({ route, ctx }) {
  const has = (perm) => can(ctx.permissions, perm)
  const [module, a] = route.split('/').filter(Boolean)

  if (module === 'warehouse') {
    if (!has(PERM.WAREHOUSE_VIEW)) return <NoAccess text="Non hai i permessi per il Magazzino." />
    if (a === 'new') return has(PERM.WAREHOUSE_CREATE) ? <WarehouseNew ctx={ctx} /> : <NoAccess text="Non puoi aggiungere articoli." />
    return a ? <ItemDetail ctx={ctx} id={a} /> : <ItemList ctx={ctx} />
  }
  if (module === 'supplies') {
    if (!has(PERM.SUPPLIES_VIEW)) return <NoAccess text="Non hai i permessi per il Rifornimento." />
    if (a === 'new') return has(PERM.SUPPLIES_CREATE) ? <SupplyNew ctx={ctx} /> : <NoAccess text="Non puoi fare richieste." />
    if (a === 'products') return has(PERM.SUPPLIES_MANAGE) ? <SupplyProducts ctx={ctx} /> : <NoAccess text="Non puoi gestire il catalogo." />
    return <Supplies ctx={ctx} />
  }
  if (module === 'housekeeping') {
    return has(PERM.HOUSEKEEPING_VIEW) ? <Housekeeping ctx={ctx} /> : <NoAccess text="Non hai i permessi per l'Housekeeping." />
  }
  if (module === 'technicians') {
    return has(PERM.TECHNICIANS_VIEW) ? <Technicians ctx={ctx} /> : <NoAccess text="Non hai i permessi per i Tecnici." />
  }
  if (module === 'sensors') {
    if (!has(PERM.SENSORS_VIEW)) return <NoAccess text="Non hai i permessi per i Sensori." />
    if (a === 'new') return has(PERM.SENSORS_MANAGE) ? <SensorNew ctx={ctx} /> : <NoAccess text="Non puoi aggiungere sensori." />
    return <Sensors ctx={ctx} />
  }
  return null
}

const MANAGEMENT_PREFIXES = ['/warehouse', '/supplies', '/housekeeping', '/sensors', '/technicians']

function Screen({ route, ctx, onLogout, onSwitchHotel }) {
  const canView = can(ctx.permissions, PERM.ISSUES_VIEW)

  if (route.startsWith('/errors')) return <ErrorLog ctx={ctx} />
  if (route.startsWith('/settings')) return can(ctx.permissions, PERM.ADMIN) ? <Settings ctx={ctx} /> : <NoAccess text="Solo gli admin vedono le impostazioni." />
  if (route.startsWith('/phones')) return can(ctx.permissions, PERM.ADMIN) ? <Phones ctx={ctx} /> : <NoAccess text="Solo gli admin vedono i numeri." />
  if (route.startsWith('/profile')) return <Profile ctx={ctx} onLogout={onLogout} onSwitchHotel={onSwitchHotel} />
  if (route === '/notifications/settings') return <NotificationSettings ctx={ctx} />
  if (route.startsWith('/notifications')) return <Notifications ctx={ctx} />
  if (route.startsWith('/chat')) return <Chat ctx={ctx} route={route} />
  if (route.startsWith('/randai')) return can(ctx.permissions, PERM.RANDAI_USE) ? <RandAI live={randaiEnabled} ctx={ctx} /> : <NoAccess text="Non hai i permessi per usare RandAI." />
  if (MANAGEMENT_PREFIXES.some((p) => route === p || route.startsWith(`${p}/`))) return <ManagementScreen route={route} ctx={ctx} />
  if (route.startsWith('/planning')) return <PlanningScreen route={route} ctx={ctx} />
  if (route.startsWith('/task')) return <TaskScreen route={route} ctx={ctx} />
  if (route.startsWith('/interventions')) {
    if (!can(ctx.permissions, PERM.INTERVENTIONS_VIEW)) return <NoAccess text="Non hai i permessi per vedere gli interventi." />
    // /interventions/new oppure /interventions/new/<id segnalazione>
    if (route === '/interventions/new' || route.startsWith('/interventions/new/')) {
      return can(ctx.permissions, PERM.INTERVENTIONS_CREATE)
        ? <InterventionNew ctx={ctx} issueId={route.split('/')[3] || null} />
        : <NoAccess text="Non puoi creare interventi." />
    }
    if (route.startsWith('/interventions/')) return <InterventionDetail ctx={ctx} id={route.split('/')[2]} />
    return <InterventionList ctx={ctx} />
  }
  if (route.startsWith('/issues')) {
    if (!canView) return <NoAccess text="Non hai i permessi per vedere le segnalazioni." />
    if (route === '/issues/new') {
      return can(ctx.permissions, PERM.ISSUES_CREATE)
        ? <IssueNew ctx={ctx} />
        : <NoAccess text="Non puoi creare segnalazioni." />
    }
    if (route.startsWith('/issues/')) return <IssueDetail ctx={ctx} id={route.split('/')[2]} />
    return <IssueList ctx={ctx} />
  }
  if (route.startsWith('/operations')) {
    if (!canView && !can(ctx.permissions, PERM.INTERVENTIONS_VIEW)) return <NoAccess text="Non hai i permessi per vedere l'Operatività." />
    return <Operations ctx={ctx} />
  }
  return <Home ctx={ctx} />
}

export default function App() {
  const route = useRoute()
  const [ctx, setCtx] = useState(null)
  const [booting, setBooting] = useState(isConfigured)
  const [expired, setExpired] = useState(false)

  // All'avvio riprende la sessione salvata (se c'è) senza chiedere di nuovo il PIN.
  useEffect(() => {
    if (!isConfigured) return
    let cancelled = false
    ;(async () => {
      try {
        const hotelId = readHotel()
        if (hotelId && ((await hasActiveSession()) || canResumeOffline())) {
          const restored = await loadContext(hotelId)
          if (!cancelled && restored) setCtx(restored)
        }
      } catch {
        /* nessuna sessione valida: si passa al login */
      } finally {
        if (!cancelled) setBooting(false)
      }
    })()
    return () => { cancelled = true }
  }, [])

  // Se la sessione finisce (altro dispositivo, rinnovo fallito) si torna al login con un avviso, senza richieste 401 ogni minuto.
  useEffect(() => {
    if (!isConfigured || !ctx) return undefined
    const lost = () => { setCtx(null); setExpired(true) }
    const stop = onSessionLost(lost)
    const stopVisible = onBecameVisible(() => { verifySession().then((ok) => { if (!ok) lost() }).catch(() => {}) })
    return () => { stop(); stopVisible() }
  }, [ctx])

  // Cambio struttura senza rifare il PIN: stessa sessione, nuova iscrizione (ruolo e permessi si rileggono).
  const changeHotel = async (hotelId) => {
    const next = await loadContext(hotelId)
    if (!next) throw new Error('Non hai accesso a questa struttura')
    writeHotel(hotelId)
    setCtx(next)
    window.location.hash = '/home'
  }

  if (!isConfigured) return <SetupNeeded />
  // Pagina del tecnico: pubblica, prima del controllo sessione (il tecnico non ha un account).
  if (route.startsWith('/t/')) return <Suspense fallback={<div className="center"><Spinner /></div>}><TechnicianPortal route={route} /></Suspense>
  if (booting) return <div className="center"><Spinner /></div>
  if (route.startsWith('/recover')) return <Recover route={route} />

  if (!ctx) {
    return (
      <>
      {expired && <div className="banner" role="status">Sessione scaduta: hai fatto l'accesso su un altro dispositivo oppure è passato troppo tempo. Rientra con il PIN.</div>}
      <Login
        initialHotel={readHotel()}
        onLoggedIn={(c) => {
          writeHotel(c.hotelId); setCtx(c)
          let admin = false
          try { admin = sessionStorage.getItem('randapp.adminIntent') === '1'; sessionStorage.removeItem('randapp.adminIntent') } catch { /* nessun problema */ }
          window.location.hash = admin && can(c.permissions, PERM.ADMIN) ? '/settings' : '/home'
          setExpired(false)
        }}
      />
      </>
    )
  }

  return (
    <Shell
      route={route}
      ctx={ctx}
      onLogout={() => setCtx(null)}
      onSwitchHotel={() => { writeHotel(null); setCtx(null) }}
      onChangeHotel={changeHotel}
    >
      <ScreenBoundary key={JSON.stringify([ctx.userId, ctx.hotelId, route])}>
      <Suspense fallback={<Spinner />}>
        <Screen
          route={route}
          ctx={ctx}
          onLogout={() => setCtx(null)}
          onSwitchHotel={() => { writeHotel(null); setCtx(null) }}
        />
      </Suspense>
      </ScreenBoundary>
    </Shell>
  )
}
