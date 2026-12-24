import { useCallback, useEffect, useRef, useState } from 'react'
import {
  listThreads, listColleagues, openDm, createGroup, listGroupMembers, addGroupMember, removeGroupMember,
  loadHistory, sendMessage, uploadChatMedia, chatMediaUrl, editMessage, deleteMessage, reactToMessage,
  searchMessages, listReadBy, getThreadState, markRead,
} from '../data/chat.js'
import { useAsync, go } from '../lib/hooks.js'
import { roleLabel } from '../lib/permissions.js'
import {
  threadTitle, previewOf, threadTime, mergeMessages, withDaySeparators, messageTime,
  CHAT_EMOJIS, filterThreads, quoteText, receiptLabel, formatSeconds,
} from '../lib/chat.js'
import { useChatRealtime, listenTyping, sendTyping, closeTyping } from '../lib/chat-realtime.js'
import { Badge, Button, ErrorText, Icon, Spinner } from '../ui/kit.jsx'
import './chat.css'

const PAGE = 50

// Rotte chat: /chat (elenco) · /chat/new (scegli il collega) · /chat/gruppo (crea
// un gruppo) · /chat/<id> (conversazione) · /chat/<id>/membri (membri del gruppo).
// Nessun permesso: la chat è di chi è iscritto alla struttura (lo impongono le RPC).
export default function ChatScreen({ ctx, route }) {
  const parts = route.split('/').filter(Boolean)
  if (parts[1] === 'new') return <ChatNew ctx={ctx} />
  if (parts[1] === 'gruppo') return <ChatGroupNew ctx={ctx} />
  if (parts[1] && parts[2] === 'membri') return <ChatGroupMembers ctx={ctx} id={parts[1]} />
  if (parts[1]) return <ChatThread ctx={ctx} id={parts[1]} />
  return <ChatList ctx={ctx} />
}

function UnreadBadge({ n }) {
  return n > 0 ? <span className="chat-badge">{n > 99 ? '99+' : n}</span> : null
}

export function ChatList({ ctx }) {
  const { data, error, loading, reload } = useAsync(() => listThreads(ctx.hotelId), [ctx.hotelId])
  useChatRealtime(ctx.hotelId, reload)
  const [query, setQuery] = useState('')
  const threads = filterThreads(data || [], query)

  return (
    <div className="page">
      <div className="row">
        <h1>Chat</h1>
        <Button variant="primary" onClick={() => go('/chat/new')}>+ Nuovo messaggio</Button>
      </div>
      <p className="muted">Il canale è di tutta la struttura; i gruppi li crea chi vuole con i colleghi che sceglie; i messaggi diretti sono solo tra te e il collega.</p>

      <label className="field"><span>Cerca</span>
        <input type="search" value={query} placeholder="Nome del collega o del gruppo" onChange={(e) => setQuery(e.target.value)} />
      </label>

      {loading && !data && <Spinner />}
      <ErrorText>{error}</ErrorText>
      {error && <Button onClick={reload}>Riprova</Button>}

      <div className="list">
        {threads.map((t) => (
          <a key={t.thread_id} className="card issue" href={`#/chat/${t.thread_id}`}>
            <div className="row">
              <span className="title">{threadTitle(t)}</span>
              <span className="muted chat-when">{threadTime(t.last_at)}</span>
              <UnreadBadge n={t.unread} />
            </div>
            <div className="muted chat-preview">{previewOf(t, ctx.userId)}</div>
          </a>
        ))}
        {data && threads.length === 0 && <div className="card muted">{query ? 'Nessuna conversazione con questo nome.' : 'Nessuna conversazione.'}</div>}
      </div>
    </div>
  )
}

export function ChatNew({ ctx }) {
  const { data, error, loading, reload } = useAsync(() => listColleagues(ctx.hotelId), [ctx.hotelId])
  const [busyId, setBusyId] = useState(null)
  const [openError, setOpenError] = useState('')

  const open = async (c) => {
    setBusyId(c.auth_user_id)
    setOpenError('')
    try {
      const threadId = await openDm(ctx.hotelId, c.auth_user_id)
      go(`/chat/${threadId}`)
    } catch (e) {
      setOpenError(e.message)
      setBusyId(null)
    }
  }

  return (
    <div className="page">
      <a href="#/chat">← Chat</a>
      <h1>Nuovo messaggio</h1>
      <p className="muted">Scegli un collega della struttura: la conversazione è solo tra voi due.</p>

      <div className="list">
        <a className="card issue" href="#/chat/gruppo">
          <div className="row">
            <span className="title">Nuovo gruppo</span>
            <Badge>più colleghi</Badge>
          </div>
          <div className="muted">Crea un gruppo con il nome e i colleghi che vuoi.</div>
        </a>
      </div>

      {loading && !data && <Spinner />}
      <ErrorText>{error || openError}</ErrorText>
      {error && <Button onClick={reload}>Riprova</Button>}

      <div className="list">
        {(data || []).map((c) => (
          <button key={c.auth_user_id} type="button" className="card issue chat-person" disabled={busyId === c.auth_user_id} onClick={() => open(c)}>
            <span className="row">
              <span className="title">{c.display_name}</span>
              <Badge>{roleLabel(c.role)}</Badge>
            </span>
          </button>
        ))}
        {data && data.length === 0 && <div className="card muted">Nessun collega in questa struttura.</div>}
      </div>
    </div>
  )
}

export function ChatGroupNew({ ctx }) {
  const { data, error, loading, reload } = useAsync(() => listColleagues(ctx.hotelId), [ctx.hotelId])
  const [name, setName] = useState('')
  const [picked, setPicked] = useState(() => new Set())
  const [busy, setBusy] = useState(false)
  const [createError, setCreateError] = useState('')

  const toggle = (userId) => {
    setPicked((cur) => {
      const next = new Set(cur)
      if (next.has(userId)) next.delete(userId)
      else next.add(userId)
      return next
    })
  }

  const create = async () => {
    if (!name.trim() || picked.size === 0 || busy) return
    setBusy(true)
    setCreateError('')
    try {
      const threadId = await createGroup(ctx.hotelId, name.trim(), [...picked])
      go(`/chat/${threadId}`)
    } catch (e) {
      setCreateError(e.message)
      setBusy(false)
    }
  }

  return (
    <div className="page">
      <a href="#/chat">← Chat</a>
      <h1>Nuovo gruppo</h1>
      <p className="muted">Dai un nome al gruppo e scegli i colleghi della struttura. I membri li gestisci tu, che l'hai creato.</p>

      <label className="field"><span>Nome del gruppo</span>
        <input type="text" value={name} maxLength={80} placeholder="Es. Turno mattina" onChange={(e) => setName(e.target.value)} />
      </label>

      {loading && !data && <Spinner />}
      <ErrorText>{error || createError}</ErrorText>
      {error && <Button onClick={reload}>Riprova</Button>}

      <div className="list">
        {(data || []).map((c) => (
          <label key={c.auth_user_id} className="card issue">
            <span className="row">
              <span className="title">{c.display_name}</span>
              <Badge>{roleLabel(c.role)}</Badge>
              <input type="checkbox" checked={picked.has(c.auth_user_id)} onChange={() => toggle(c.auth_user_id)} />
            </span>
          </label>
        ))}
        {data && data.length === 0 && <div className="card muted">Nessun collega in questa struttura.</div>}
      </div>

      <Button variant="primary" disabled={busy || !name.trim() || picked.size === 0} onClick={create}>
        Crea il gruppo{picked.size > 0 ? ` (${picked.size} ${picked.size === 1 ? 'collega' : 'colleghi'})` : ''}
      </Button>
    </div>
  )
}

export function ChatGroupMembers({ ctx, id }) {
  const { data: threads } = useAsync(() => listThreads(ctx.hotelId), [ctx.hotelId])
  const thread = (threads || []).find((t) => t.thread_id === id) || null
  const isCreator = !!thread && thread.created_by === ctx.userId
  const { data, error, loading, reload } = useAsync(() => listGroupMembers(id), [id])
  const { data: colleagues } = useAsync(() => (isCreator ? listColleagues(ctx.hotelId) : Promise.resolve([])), [ctx.hotelId, isCreator])
  const [actionError, setActionError] = useState('')
  const [busyId, setBusyId] = useState(null)

  const memberIds = new Set((data || []).map((m) => m.auth_user_id))
  const addable = (colleagues || []).filter((c) => !memberIds.has(c.auth_user_id))

  const act = async (userId, fn) => {
    setBusyId(userId)
    setActionError('')
    try {
      await fn()
      reload()
    } catch (e) {
      setActionError(e.message)
    } finally {
      setBusyId(null)
    }
  }

  return (
    <div className="page">
      <a href={`#/chat/${id}`}>← Conversazione</a>
      <h1>{thread ? threadTitle(thread) : 'Gruppo'}</h1>
      <p className="muted">
        {isCreator
          ? 'Hai creato tu questo gruppo: puoi aggiungere o togliere membri.'
          : 'Solo chi ha creato il gruppo può aggiungere o togliere membri.'}
      </p>

      {loading && !data && <Spinner />}
      <ErrorText>{error || actionError}</ErrorText>
      {error && <Button onClick={reload}>Riprova</Button>}

      <div className="list">
        {(data || []).map((m) => (
          <div key={m.auth_user_id} className="card issue">
            <div className="row">
              <span className="title">{m.display_name}</span>
              {m.is_creator && <Badge>creatore</Badge>}
              <Badge>{roleLabel(m.role)}</Badge>
              {isCreator && !m.is_creator && (
                <Button disabled={busyId === m.auth_user_id} onClick={() => act(m.auth_user_id, () => removeGroupMember(id, m.auth_user_id))}>
                  Togli
                </Button>
              )}
            </div>
          </div>
        ))}
      </div>

      {isCreator && addable.length > 0 && (
        <>
          <h2>Aggiungi colleghi</h2>
          <div className="list">
            {addable.map((c) => (
              <div key={c.auth_user_id} className="card issue">
                <div className="row">
                  <span className="title">{c.display_name}</span>
                  <Badge>{roleLabel(c.role)}</Badge>
                  <Button disabled={busyId === c.auth_user_id} onClick={() => act(c.auth_user_id, () => addGroupMember(id, c.auth_user_id))}>
                    Aggiungi
                  </Button>
                </div>
              </div>
            ))}
          </div>
        </>
      )}
    </div>
  )
}

// Media di un messaggio: foto o vocale, con URL firmato (solo membri).
function ChatMedia({ path, kind, seconds }) {
  const [url, setUrl] = useState('')
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    let live = true
    chatMediaUrl(path).then((u) => { if (live) setUrl(u) }).catch(() => { if (live) setFailed(true) })
    return () => { live = false }
  }, [path])
  if (failed) return <span className="muted">Media non disponibile</span>
  if (!url) return <span className="muted">Caricamento…</span>
  if (kind === 'photo') return <img className="chat-img" src={url} alt="Foto" />
  return (
    <span className="chat-voice">
      <audio controls src={url} preload="metadata" />
      {seconds != null && <span className="chat-time">{formatSeconds(seconds)}</span>}
    </span>
  )
}

export function ChatThread({ ctx, id }) {
  const { data: threads } = useAsync(() => listThreads(ctx.hotelId), [ctx.hotelId])
  const thread = (threads || []).find((t) => t.thread_id === id) || null
  const [messages, setMessages] = useState(null)
  const [error, setError] = useState('')
  const [hasMore, setHasMore] = useState(false)
  const [draft, setDraft] = useState('')
  const [sending, setSending] = useState(false)
  const [sendError, setSendError] = useState('')
  const [otherReadAt, setOtherReadAt] = useState(null)
  const [selectedId, setSelectedId] = useState(null)
  const [replyTo, setReplyTo] = useState(null)
  const [editing, setEditing] = useState(null)
  const [photo, setPhoto] = useState(null) // { file, url }
  const [voice, setVoice] = useState(null) // { blob, url, seconds, ext }
  const [recording, setRecording] = useState(null) // { seconds } mentre registra
  const [typingName, setTypingName] = useState('')
  const [searchOpen, setSearchOpen] = useState(false)
  const [searchQuery, setSearchQuery] = useState('')
  const [searchResults, setSearchResults] = useState(null)
  const [readByFor, setReadByFor] = useState(null)
  const [readBy, setReadBy] = useState(null)
  const endRef = useRef(null)
  const loadedOnce = useRef(false)
  const fileRef = useRef(null)
  const recorderRef = useRef(null)
  const recTimer = useRef(null)
  const typingTimer = useRef(null)
  const lastTypingSent = useRef(0)

  const loadLatest = useCallback(async () => {
    const rows = await loadHistory(id, null, PAGE)
    setMessages((cur) => mergeMessages(cur || [], rows))
    setHasMore(rows.length >= PAGE)
    markRead(id).catch(() => {})
    getThreadState(id).then(setOtherReadAt).catch(() => {})
  }, [id])

  useEffect(() => {
    let cancelled = false
    loadLatest().catch((e) => { if (!cancelled) setError(e.message || 'Errore') })
    return () => { cancelled = true }
  }, [loadLatest])

  useChatRealtime(ctx.hotelId, loadLatest)

  // «Sta scrivendo…»: ascolto broadcast sulla conversazione.
  useEffect(() => {
    const off = listenTyping(id, (p) => {
      if (!p || p.user_id === ctx.userId) return
      setTypingName(p.name || 'Un collega')
      clearTimeout(typingTimer.current)
      typingTimer.current = setTimeout(() => setTypingName(''), 4000)
    })
    return () => { off(); closeTyping(id) }
  }, [id, ctx.userId])

  // Alla prima apertura e ai miei invii si va in fondo; ai caricamenti dei vecchi no.
  useEffect(() => {
    if (!messages?.length) return
    const last = messages[messages.length - 1]
    if (!loadedOnce.current || last.sender_id === ctx.userId) {
      loadedOnce.current = true
      endRef.current?.scrollIntoView({ block: 'end' })
    }
  }, [messages, ctx.userId])

  const loadOlder = async () => {
    if (!messages?.length) return
    try {
      const rows = await loadHistory(id, messages[0].created_at, PAGE)
      setMessages((cur) => mergeMessages(cur || [], rows))
      setHasMore(rows.length >= PAGE)
    } catch (e) {
      setSendError(e.message)
    }
  }

  const pingTyping = () => {
    const now = Date.now()
    if (now - lastTypingSent.current < 2500) return
    lastTypingSent.current = now
    sendTyping(id, ctx.userId, ctx.name)
  }

  const clearComposer = () => {
    setDraft('')
    setReplyTo(null)
    setEditing(null)
    if (photo) URL.revokeObjectURL(photo.url)
    setPhoto(null)
    if (voice) URL.revokeObjectURL(voice.url)
    setVoice(null)
  }

  const pickPhoto = (e) => {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return
    if (photo) URL.revokeObjectURL(photo.url)
    setPhoto({ file, url: URL.createObjectURL(file) })
  }

  const photoExt = (file) => {
    const fromName = (file.name || '').split('.').pop()?.toLowerCase()
    if (['jpg', 'jpeg', 'png', 'webp', 'gif'].includes(fromName)) return fromName === 'jpeg' ? 'jpg' : fromName
    return file.type === 'image/png' ? 'png' : 'jpg'
  }

  const startRecording = async () => {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true })
      const rec = new MediaRecorder(stream)
      const chunks = []
      rec.ondataavailable = (ev) => { if (ev.data?.size) chunks.push(ev.data) }
      rec.onstop = () => {
        stream.getTracks().forEach((t) => t.stop())
        clearInterval(recTimer.current)
        const seconds = Math.max(1, Math.round((Date.now() - rec._startedAt) / 1000))
        const blob = new Blob(chunks, { type: rec.mimeType || 'audio/webm' })
        setVoice({ blob, url: URL.createObjectURL(blob), seconds, ext: (rec.mimeType || '').includes('mp4') ? 'm4a' : 'webm' })
        setRecording(null)
      }
      rec._startedAt = Date.now()
      rec.start()
      recorderRef.current = rec
      setRecording({ seconds: 0 })
      recTimer.current = setInterval(() => {
        setRecording((r) => (r ? { seconds: Math.round((Date.now() - rec._startedAt) / 1000) } : r))
      }, 500)
    } catch {
      setSendError('Microfono non disponibile: controlla i permessi del browser.')
    }
  }

  const stopRecording = () => { recorderRef.current?.stop() }

  const send = async () => {
    if (sending) return
    setSending(true)
    setSendError('')
    try {
      if (editing) {
        const body = draft.trim()
        if (!body) throw new Error('Il messaggio non può essere vuoto')
        await editMessage(editing.id, body)
      } else if (photo) {
        const path = await uploadChatMedia(id, photo.file, photoExt(photo.file), photo.file.type)
        await sendMessage(id, { body: draft.trim(), kind: 'photo', mediaPath: path, replyTo: replyTo?.id || null })
      } else if (voice) {
        const path = await uploadChatMedia(id, voice.blob, voice.ext, voice.blob.type)
        await sendMessage(id, { body: '', kind: 'voice', mediaPath: path, mediaSeconds: voice.seconds, replyTo: replyTo?.id || null })
      } else {
        const body = draft.trim()
        if (!body) { setSending(false); return }
        await sendMessage(id, { body, kind: 'text', replyTo: replyTo?.id || null })
      }
      clearComposer()
      setSelectedId(null)
      await loadLatest()
    } catch (e) {
      setSendError(e.message)
    } finally {
      setSending(false)
    }
  }

  const actOn = async (fn) => {
    setSendError('')
    try {
      await fn()
      await loadLatest()
    } catch (e) {
      setSendError(e.message)
    }
  }

  const startEdit = (msg) => {
    setEditing(msg)
    setDraft(msg.body || '')
    setReplyTo(null)
    setSelectedId(null)
  }

  const openReadBy = async (msg) => {
    setReadByFor(msg)
    setReadBy(null)
    setSelectedId(null)
    try {
      setReadBy(await listReadBy(id, msg.created_at))
    } catch (e) {
      setSendError(e.message)
    }
  }

  const runSearch = async () => {
    if (searchQuery.trim().length < 2) return
    try {
      setSearchResults(await searchMessages(id, searchQuery.trim()))
    } catch (e) {
      setSendError(e.message)
    }
  }

  const jumpTo = (result) => {
    setMessages((cur) => {
      const list = cur || []
      return list.some((m) => m.id === result.id) ? list : mergeMessages(list, [{ ...result, reactions: [] }])
    })
    setSearchResults(null)
    setSearchOpen(false)
    setTimeout(() => document.getElementById(`chat-msg-${result.id}`)?.scrollIntoView({ block: 'center' }), 80)
  }

  const selected = (messages || []).find((m) => m.id === selectedId) || null
  const items = withDaySeparators(messages || [])
  const canSend = !sending && (!!editing || !!photo || !!voice || !!draft.trim())

  return (
    <div className="page chat-page">
      <a href="#/chat">← Chat</a>
      <div className="row">
        <h1>{thread ? threadTitle(thread) : 'Conversazione'}</h1>
        <Button onClick={() => { setSearchOpen((o) => !o); setSearchResults(null) }}>Cerca</Button>
      </div>
      {thread?.kind === 'gruppo' && (
        <p className="muted">
          <a href={`#/chat/${id}/membri`}>Membri del gruppo{thread.members ? ` (${thread.members})` : ''}</a>
          {' · i messaggi li vedono solo i membri.'}
        </p>
      )}

      {searchOpen && (
        <div className="chat-search">
          <label className="field"><span>Cerca nei messaggi</span>
            <input type="search" value={searchQuery} placeholder="Almeno 2 caratteri" onChange={(e) => setSearchQuery(e.target.value)} />
          </label>
          <Button variant="primary" onClick={runSearch}>Cerca</Button>
          {searchResults && (
            <div className="list">
              {searchResults.map((r) => (
                <button key={r.id} type="button" className="card issue chat-person" onClick={() => jumpTo(r)}>
                  <span className="row">
                    <span className="title">{r.sender_name || 'Collega'}</span>
                    <span className="muted chat-when">{messageTime(r.created_at)}</span>
                  </span>
                  <span className="muted chat-preview">{quoteText(r)}</span>
                </button>
              ))}
              {searchResults.length === 0 && <div className="card muted">Nessun messaggio trovato.</div>}
            </div>
          )}
        </div>
      )}

      {error && <ErrorText>{error}</ErrorText>}
      {!messages && !error && <Spinner />}

      {hasMore && (
        <Button onClick={loadOlder}>Carica i messaggi precedenti</Button>
      )}

      <div className="chat-msgs">
        {items.map((it) => it.type === 'day'
          ? <div key={`d-${it.key}`} className="muted chat-day">{it.label}</div>
          : (
            <div key={it.msg.id} id={`chat-msg-${it.msg.id}`} className={`chat-row${it.msg.sender_id === ctx.userId ? ' mine' : ''}`}>
              <div>
                <div
                  className={`chat-bubble${selectedId === it.msg.id ? ' chat-selected' : ''}`}
                  onClick={() => { if (!it.msg.deleted_at) setSelectedId((cur) => (cur === it.msg.id ? null : it.msg.id)) }}
                >
                  {(thread?.kind === 'channel' || thread?.kind === 'gruppo') && it.msg.sender_id !== ctx.userId && !it.msg.deleted_at && (
                    <span className="chat-who">{it.msg.sender_name || 'Collega'}</span>
                  )}
                  {it.msg.deleted_at ? (
                    <span className="chat-deleted">Messaggio eliminato</span>
                  ) : (
                    <>
                      {it.msg.reply_to && (
                        <span className="chat-quote">
                          <span className="chat-quote-name">{it.msg.q_sender_name || 'Collega'}</span>
                          <span>{quoteText({ body: it.msg.q_body, kind: it.msg.q_kind, q_deleted: it.msg.q_deleted })}</span>
                        </span>
                      )}
                      {it.msg.kind !== 'text' && it.msg.media_path && (
                        <ChatMedia path={it.msg.media_path} kind={it.msg.kind} seconds={it.msg.media_seconds} />
                      )}
                      {it.msg.body && <span className="chat-body">{it.msg.body}</span>}
                    </>
                  )}
                  <span className="chat-time">
                    {messageTime(it.msg.created_at)}
                    {it.msg.edited_at && !it.msg.deleted_at ? ' · modificato' : ''}
                    {thread?.kind === 'dm' && it.msg.sender_id === ctx.userId && !it.msg.deleted_at
                      ? ` · ${receiptLabel(it.msg, otherReadAt)}` : ''}
                  </span>
                </div>
                {!it.msg.deleted_at && (it.msg.reactions || []).length > 0 && (
                  <div className="chat-reactions">
                    {(it.msg.reactions || []).map((r) => (
                      <button
                        key={r.emoji}
                        type="button"
                        className={`chat-chip${r.mine ? ' mine' : ''}`}
                        onClick={() => actOn(() => reactToMessage(it.msg.id, r.emoji))}
                      >
                        {r.emoji} {r.n}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            </div>
          ))}
        <div ref={endRef} />
      </div>

      {selected && (
        <div className="chat-actionbar">
          <Button onClick={() => { setReplyTo(selected); setEditing(null); setSelectedId(null) }}>Rispondi</Button>
          {CHAT_EMOJIS.map((emoji) => (
            <button key={emoji} type="button" className="chat-chip" onClick={() => actOn(() => reactToMessage(selected.id, emoji))}>{emoji}</button>
          ))}
          {selected.sender_id === ctx.userId && selected.kind === 'text' && (
            <Button onClick={() => startEdit(selected)}>Modifica</Button>
          )}
          {selected.sender_id === ctx.userId && thread?.kind !== 'dm' && (
            <Button onClick={() => openReadBy(selected)}>Letto da</Button>
          )}
          {selected.sender_id === ctx.userId && (
            <Button onClick={() => actOn(async () => { await deleteMessage(selected.id); setSelectedId(null) })}>Elimina per tutti</Button>
          )}
          <Button onClick={() => setSelectedId(null)}>Chiudi</Button>
        </div>
      )}

      {readByFor && (
        <div className="card">
          <div className="row">
            <span className="title">Letto da</span>
            <Button onClick={() => { setReadByFor(null); setReadBy(null) }}>Chiudi</Button>
          </div>
          {!readBy && <Spinner />}
          {(readBy || []).map((r) => (
            <div key={r.auth_user_id} className="row">
              <span>{r.display_name}</span>
              <span className="muted">{new Date(r.last_read_at).toLocaleString('it-IT', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })}</span>
            </div>
          ))}
          {readBy && readBy.length === 0 && <p className="muted">Ancora nessuno, a parte te.</p>}
        </div>
      )}

      {typingName && <p className="muted chat-typing">{typingName} sta scrivendo…</p>}

      {editing && (
        <div className="chat-banner">
          <span>Modifica del messaggio</span>
          <Button onClick={() => { setEditing(null); setDraft('') }}>Annulla</Button>
        </div>
      )}
      {!editing && replyTo && (
        <div className="chat-banner">
          <span className="chat-preview">Rispondi a {replyTo.sender_name || 'Collega'}: {quoteText(replyTo)}</span>
          <Button onClick={() => setReplyTo(null)}>Annulla</Button>
        </div>
      )}
      {photo && (
        <div className="chat-banner">
          <img className="chat-preview-media" src={photo.url} alt="Anteprima foto" />
          <Button onClick={() => { URL.revokeObjectURL(photo.url); setPhoto(null) }}>Rimuovi</Button>
        </div>
      )}
      {voice && !recording && (
        <div className="chat-banner">
          <audio controls src={voice.url} />
          <span className="muted">{formatSeconds(voice.seconds)}</span>
          <Button onClick={() => { URL.revokeObjectURL(voice.url); setVoice(null) }}>Rimuovi</Button>
        </div>
      )}
      {recording && (
        <div className="chat-banner">
          <span className="chat-rec-dot" />
          <span>Registrazione… {formatSeconds(recording.seconds)}</span>
          <Button variant="primary" onClick={stopRecording}>Ferma e usa</Button>
        </div>
      )}

      <ErrorText>{sendError}</ErrorText>
      <form
        className="chat-form"
        onSubmit={(e) => { e.preventDefault(); send() }}
      >
        <input ref={fileRef} type="file" accept="image/*" hidden onChange={pickPhoto} />
        <Button type="button" aria-label="Allega una foto" onClick={() => fileRef.current?.click()}>
          <Icon name="camera" size={20} />
        </Button>
        <Button type="button" aria-label="Registra un messaggio vocale" disabled={!!recording} onClick={startRecording}>
          <span className="chat-rec-dot" />
        </Button>
        <textarea
          aria-label="Scrivi un messaggio"
          placeholder={photo ? 'Didascalia (facoltativa)…' : 'Scrivi un messaggio…'}
          value={draft}
          rows={2}
          maxLength={2000}
          onChange={(e) => { setDraft(e.target.value); pingTyping() }}
          onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send() } }}
        />
        <Button type="submit" variant="primary" disabled={!canSend} aria-label="Invia">
          <Icon name="send" size={20} />
        </Button>
      </form>
    </div>
  )
}
