import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const sql = readFileSync(new URL('../supabase/migrations/0064_chat_interna.sql', import.meta.url), 'utf8')
const sql65 = readFileSync(new URL('../supabase/migrations/0065_chat_gruppi.sql', import.meta.url), 'utf8')

test('0064: tabelle chat con vincoli di forma e indici unici (un canale per struttura, una DM per coppia)', () => {
  for (const t of ['chat_threads', 'chat_participants', 'chat_messages', 'chat_reads']) {
    assert.ok(sql.includes(`create table randapp.${t}`), t)
    assert.ok(sql.includes(`alter table randapp.${t} enable row level security`), t)
  }
  assert.ok(sql.includes("check (kind in ('channel','dm'))"))
  assert.ok(sql.includes("create unique index chat_threads_channel_key on randapp.chat_threads (hotel_id) where kind = 'channel'"))
  assert.ok(sql.includes("create unique index chat_threads_dm_key on randapp.chat_threads (dm_key) where kind = 'dm'"))
  assert.ok(sql.includes("check (char_length(body) between 1 and 2000)"))
})

test('0064: RLS di sola lettura per chi può vedere la conversazione; partecipanti e letture solo via RPC', () => {
  assert.ok(sql.includes('create policy chat_threads_select on randapp.chat_threads'))
  assert.ok(sql.includes('create policy chat_messages_select on randapp.chat_messages'))
  assert.ok(sql.includes('randapp.chat_can_read(thread_id)'))
  assert.ok(sql.includes('grant select on randapp.chat_threads to authenticated'))
  assert.ok(sql.includes('grant select on randapp.chat_messages to authenticated'))
  assert.ok(!/grant (insert|update|delete)/.test(sql), 'nessuna scrittura diretta dal browser')
  assert.ok(!/create policy chat_(participants|reads)/.test(sql), 'partecipanti e segni di lettura senza policy: li toccano solo le RPC')
})

test('0064: RPC con controllo iscrizione/partecipazione e grant solo a authenticated', () => {
  for (const fn of ['chat_threads_list(text)', 'chat_colleagues(text)', 'chat_open_dm(text, uuid)',
    'chat_history(uuid, timestamptz, integer)', 'chat_send_message(uuid, text)', 'chat_mark_read(uuid)', 'chat_unread_total(text)']) {
    assert.ok(sql.includes(`grant execute on function randapp.${fn} to authenticated`), fn)
    assert.ok(sql.includes(`revoke all on function randapp.${fn} from public, anon`), fn)
  }
  assert.ok(sql.includes('randapp.is_hotel_member(p_hotel)'), 'controllo iscrizione')
  assert.ok(sql.includes("errcode = '42501'"), 'rifiuto esplicito per chi non può')
  assert.ok(sql.includes('security definer'), 'le RPC sono security definer')
})

test('0064: notifiche solo per le DM, kind chat_dm, senza doppioni finché non letta', () => {
  assert.ok(sql.includes("'chat_dm'"), 'il CHECK delle notifiche ammette chat_dm')
  assert.ok(sql.includes("'technician_refused','technician_no_reply','chat_dm'"), "l'elenco nuovo conserva i tipi reali esistenti")
  assert.ok(sql.includes("if v_thread.kind = 'dm' then"), 'il canale non notifica')
  assert.ok(sql.includes("perform randapp.notify(v_thread.hotel_id, null, array[v_other], 'chat_dm'"), 'si usa la macchina notifiche esistente')
  assert.ok(sql.includes("n.kind = 'chat_dm' and n.ref_id = p_thread and n.read_at is null"), 'niente seconda notifica se la prima è ancora non letta')
  assert.ok(sql.includes("'/chat/' || p_thread"), 'la notifica apre la conversazione')
})

test('0064: realtime sui messaggi come il planning, e niente fuori dallo schema randapp', () => {
  assert.ok(sql.includes('alter table randapp.chat_messages replica identity full'))
  assert.ok(sql.includes('alter publication supabase_realtime add table randapp.chat_messages'))
  assert.ok(sql.includes('pg_publication_tables'), 'aggiunta protetta come in 0062')
  assert.ok(!/\bpublic\./.test(sql.replace(/from public, anon/g, '')), 'non deve toccare lo schema public')
  assert.ok(!/cron\.schedule/.test(sql), 'nessun job nuovo')
})

test('0065: il tipo gruppo entra nel vincolo e il nome sta sulla conversazione', () => {
  assert.ok(sql65.includes("add constraint chat_threads_kind_check check (kind in ('channel','dm','gruppo'))"))
  assert.ok(sql65.includes('add column title text'), 'nome del gruppo sulla conversazione')
  assert.ok(sql65.includes("pg_get_constraintdef(oid) not like '%gruppo%'"), 'il vincolo vecchio si cerca per contenuto')
  assert.ok(!/create table/.test(sql65), 'nessuna tabella nuova: i membri stanno in chat_participants come le DM')
})

test('0065: gruppi — crea qualsiasi membro attivo, membri solo della stessa struttura, gestisce solo il creatore', () => {
  for (const fn of ['chat_create_group(text, text, uuid[])', 'chat_group_members(uuid)', 'chat_group_add(uuid, uuid)', 'chat_group_remove(uuid, uuid)', 'chat_threads_list(text)']) {
    assert.ok(sql65.includes(`grant execute on function randapp.${fn} to authenticated`), fn)
    assert.ok(sql65.includes(`revoke all on function randapp.${fn} from public, anon`), fn)
  }
  assert.ok(sql65.includes("raise exception using errcode = '22023', message = 'scegli almeno un collega'"), 'un gruppo senza colleghi non nasce')
  assert.ok(sql65.includes("'gruppo', v_title, auth.uid()"), 'il creatore è registrato sulla conversazione')
  assert.ok(sql65.includes('solo chi ha creato il gruppo può aggiungere membri'))
  assert.ok(sql65.includes('solo chi ha creato il gruppo può togliere membri'))
  assert.ok(sql65.includes('chi ha creato il gruppo non si può togliere'))
  assert.ok(sql65.includes("v_thread.kind <> 'gruppo'"), 'membri e gestione valgono solo per i gruppi')
  assert.ok(!sql65.includes("'chat_dm'"), 'i gruppi non creano notifiche in casella: solo badge')
})

test('0066: la creazione del canale non usa il predicato ON CONFLICT che collideva con la colonna di uscita kind', () => {
  const sql66 = readFileSync(new URL('../supabase/migrations/0066_chat_fix_lista.sql', import.meta.url), 'utf8')
  assert.ok(sql66.includes('exception when unique_violation'), 'inserimento protetto da eccezione di unicità')
  const code66 = sql66.split('\n').filter((l) => !l.trim().startsWith('--')).join('\n')
  assert.ok(!code66.includes('on conflict'), 'nel codice niente ON CONFLICT per il canale (solo la citazione nel commento)')
  assert.ok(sql66.includes('grant execute on function randapp.chat_threads_list(text) to authenticated'))
})

test('0067: tipi di messaggio, bucket privato con accesso solo ai membri, reazioni', () => {
  const sql67 = readFileSync(new URL('../supabase/migrations/0067_chat_whatsapp.sql', import.meta.url), 'utf8')
  assert.ok(sql67.includes("check (kind in ('text','photo','voice'))"))
  assert.ok(sql67.includes('add constraint chat_messages_media_check check ((kind = \'text\') = (media_path is null))'))
  assert.ok(sql67.includes("values ('chat-media', 'chat-media', false)"), 'bucket privato')
  assert.ok(sql67.includes('create policy chat_media_read on storage.objects'))
  assert.ok(sql67.includes('create policy chat_media_write on storage.objects'))
  assert.ok(sql67.includes('randapp.chat_can_read(randapp.chat_media_thread(name))'), 'accesso media solo ai membri della conversazione')
  assert.ok(!/create policy chat_media_(update|delete)/.test(sql67), 'niente modifica/cancellazione file dai client')
  assert.ok(sql67.includes('create table randapp.chat_reactions'))
  assert.ok(sql67.includes("emoji in ('👍','❤️','😂','😮','😢','🙏')"), 'set fisso di emoji')
  assert.ok(sql67.includes('primary key (message_id, user_id, emoji)'), 'una reazione per utente per emoji')
  assert.ok(sql67.includes('alter publication supabase_realtime add table randapp.chat_reactions'))
})

test('0067: RPC media/citazioni/modifica/elimina/reazioni/ricerca/ricevute con controlli', () => {
  const sql67 = readFileSync(new URL('../supabase/migrations/0067_chat_whatsapp.sql', import.meta.url), 'utf8')
  for (const fn of ['chat_send_message(uuid, text, text, text, integer, uuid)', 'chat_history(uuid, timestamptz, integer)',
    'chat_edit_message(uuid, text)', 'chat_delete_message(uuid)', 'chat_react(uuid, text)',
    'chat_search(uuid, text)', 'chat_read_by(uuid, timestamptz)', 'chat_thread_state(uuid)',
    'chat_threads_list(text)', 'chat_media_thread(text)']) {
    assert.ok(sql67.includes(`grant execute on function randapp.${fn} to authenticated`), fn)
  }
  assert.ok(sql67.includes("p_media_path not like (p_thread::text || '/%')"), 'i media stanno sotto la cartella della conversazione')
  assert.ok(sql67.includes('messaggio citato non valido'), 'la citazione deve essere della stessa conversazione')
  assert.ok(sql67.includes('v_msg.sender_id <> auth.uid()'), 'modifica ed elimina solo i propri messaggi')
  assert.ok(sql67.includes('set deleted_at = now()'), 'eliminazione logica, mai DELETE')
  assert.ok(!/delete from randapp\.chat_messages/.test(sql67), 'nessuna cancellazione fisica dei messaggi')
  assert.ok(sql67.includes("m.body ilike ('%' || v_q || '%') escape '\\'"), 'ricerca server con jolly neutralizzati')
  assert.ok(sql67.includes("'Foto: ' || left(v_body, 180)"), 'anteprima notifica DM per le foto')
})

test('client media: bucket, registrazione vocale, stili nel modulo a richiesta', () => {
  const dataChat = readFileSync(new URL('../src/data/chat.js', import.meta.url), 'utf8')
  for (const fn of ['chat_edit_message', 'chat_delete_message', 'chat_react', 'chat_search', 'chat_read_by', 'chat_thread_state']) {
    assert.ok(dataChat.includes(`supabase.rpc('${fn}'`), fn)
  }
  assert.ok(dataChat.includes("supabase.storage.from('chat-media').upload"), 'caricamento nel bucket privato')
  assert.ok(dataChat.includes('createSignedUrl'), 'i media si vedono con URL firmati')

  const chat = readFileSync(new URL('../src/screens/Chat.jsx', import.meta.url), 'utf8')
  assert.ok(chat.includes("import './chat.css'"), 'gli stili nuovi stanno nel modulo Chat, fuori dal bundle di avvio')
  assert.ok(chat.includes('new MediaRecorder'), 'registrazione vocale nel browser')
  assert.ok(chat.includes('getUserMedia({ audio: true })'))
  assert.ok(chat.includes('accept="image/*"'), 'scelta foto')
  assert.ok(chat.includes('sta scrivendo…'), 'indicatore di scrittura')
  assert.ok(chat.includes('Messaggio eliminato'), 'segnaposto per gli eliminati')
  assert.ok(chat.includes('Letto da'), 'ricevute per canale e gruppi')
})

test('client: rotta chat, voce di menu con badge, kind nelle notifiche', () => {
  const app = readFileSync(new URL('../src/app/App.jsx', import.meta.url), 'utf8')
  assert.ok(app.includes("route.startsWith('/chat')"))
  assert.ok(app.includes("import('../screens/Chat.jsx')"), 'la Chat è una schermata a richiesta, fuori dal bundle di avvio')
  const chat = readFileSync(new URL('../src/screens/Chat.jsx', import.meta.url), 'utf8')
  assert.ok(chat.includes('export default function ChatScreen'))
  assert.ok(chat.includes("parts[1] === 'new'"), 'rotta per la scelta del collega')
  assert.ok(chat.includes("parts[1] === 'gruppo'"), 'rotta per creare un gruppo')
  assert.ok(chat.includes("parts[2] === 'membri'"), 'rotta per i membri del gruppo')
  assert.ok(chat.includes('<ChatThread ctx={ctx} id={parts[1]} />'))
  assert.ok(chat.includes('export function ChatGroupNew'))
  assert.ok(chat.includes('export function ChatGroupMembers'))
  assert.ok(chat.includes('createGroup(ctx.hotelId'), 'la creazione passa dalla RPC dei gruppi')

  const dataChat = readFileSync(new URL('../src/data/chat.js', import.meta.url), 'utf8')
  for (const fn of ['chat_create_group', 'chat_group_members', 'chat_group_add', 'chat_group_remove']) {
    assert.ok(dataChat.includes(`supabase.rpc('${fn}'`), fn)
  }

  const perm = readFileSync(new URL('../src/lib/permissions.js', import.meta.url), 'utf8')
  assert.ok(perm.includes("{ id: 'chat', label: 'Chat', path: '/chat', icon: 'chat', perm: null }"), 'voce Chat per tutti i membri')

  const drawer = readFileSync(new URL('../src/ui/Drawer.jsx', import.meta.url), 'utf8')
  assert.ok(drawer.includes('badges[item.id]'), 'il menu mostra il badge dei non letti')

  const shell = readFileSync(new URL('../src/ui/Shell.jsx', import.meta.url), 'utf8')
  assert.ok(shell.includes("import('../data/chat.js')"), 'il contatore chat si carica a richiesta, fuori dal bundle di avvio')
  assert.ok(shell.includes('countChatUnread(ctx.hotelId)'))
  assert.ok(shell.includes('badges={{ chat: chatUnread }}'))

  const notif = readFileSync(new URL('../src/lib/notifications.js', import.meta.url), 'utf8')
  assert.ok(notif.includes("{ id: 'chat_dm'"), 'il tipo chat_dm ha nome e gruppo in app')
})

test('0068: i gruppi si aprono alle altre strutture, canale e DM invariati', () => {
  const sql68 = readFileSync(new URL('../supabase/migrations/0068_chat_gruppi_cross_hotel.sql', import.meta.url), 'utf8')
  // Lettura: per i gruppi basta partecipare; canale/DM restano sulla struttura.
  assert.ok(sql68.includes("t.kind = 'gruppo' and exists"), 'il gruppo si legge da partecipante, anche esterno')
  assert.ok(sql68.includes("randapp.is_hotel_member(t.hotel_id) and (t.kind = 'channel'"), 'canale e DM legati alla struttura ospitante')
  assert.ok(sql68.includes('using (randapp.chat_can_read(id))'), 'la RLS elenco usa la stessa regola')
  // Lista v4: gruppi esterni elencati e etichettati con la struttura ospitante.
  assert.ok(sql68.includes('host_hotel_id text, host_hotel_name text'), 'colonne della struttura ospitante')
  assert.ok(sql68.includes("t.kind = 'gruppo' and t.hotel_id <> p_hotel"), 'i gruppi esterni entrano in elenco')
  // Membri: basta un’iscrizione attiva qualsiasi; candidati da tutte le strutture.
  assert.ok(sql68.includes('randapp.chat_group_candidates(text)'), 'RPC candidati cross-hotel')
  assert.ok(!sql68.includes("where m.hotel_id = p_hotel and m.auth_user_id = u"), 'creazione gruppo non più limitata alla stessa struttura')
  assert.ok(sql68.includes('grant execute on function randapp.chat_group_candidates(text) to authenticated'))
  // Le DM restano tra la stessa struttura: chat_open_dm e chat_colleagues non si toccano.
  assert.ok(!sql68.includes('chat_open_dm'), 'DM non toccate dalla 0068')
  assert.ok(!sql68.includes('create or replace function randapp.chat_colleagues'), 'colleghi DM non toccati')
})
