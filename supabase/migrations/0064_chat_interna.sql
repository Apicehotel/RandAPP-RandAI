-- 0064 — Chat interna del personale: un canale per struttura + messaggi diretti tra colleghi.
-- Decisione di Domenico (2026-12-24): la chat sta dentro RandApp, nel database del
-- progetto nuovo; niente WhatsApp/Twilio per parlare tra colleghi.
-- Disegno (piano completo in randapp-roadmap/CHAT_INTERNA_PIANO.md):
--   · conversazioni (`chat_threads`): il canale della struttura (uno solo, creato
--     al volo dalla lista) e le DM tra due membri della stessa struttura
--     (chiave canonica della coppia `dm_key`, una sola DM per coppia);
--   · partecipanti (`chat_participants`): solo per le DM — il canale è di tutti
--     i membri attivi della struttura, non serve elencarli;
--   · messaggi (`chat_messages`): `hotel_id` denormalizzato per filtro realtime
--     e policy; nessuna cancellazione, come ovunque (STANDARD §6.3);
--   · segni di lettura (`chat_reads`): per utente e conversazione; i non letti
--     sono i messaggi altrui più nuovi del segno.
-- Accesso: solo iscrizione attiva alla struttura (`is_hotel_member`), nessun
-- permesso nuovo — la chat è di tutto il personale della struttura.
-- Scritture SOLO via RPC (security definer, controllo dentro), come le altre
-- sezioni: dal browser si leggono solo conversazioni e messaggi visibili.
-- Notifiche: solo per le DM, una riga in casella via `randapp.notify` (kind
-- nuovo `chat_dm`, senza doppioni finché non è letta). Il canale non notifica:
-- si affida ai badge dei non letti.
-- Realtime: `chat_messages` nella pubblicazione `supabase_realtime` con REPLICA
-- IDENTITY FULL, come il planning (0062).
-- Solo schema randapp: non si tocca `public` (vecchia app) né HotelGio.

-- ---------------------------------------------------------------- tabelle
create table randapp.chat_threads (
  id         uuid primary key default gen_random_uuid(),
  hotel_id   text not null references randapp.hotels (id),
  kind       text not null check (kind in ('channel','dm')),
  dm_key     text check (dm_key is null or char_length(dm_key) <= 120),
  created_by uuid not null references auth.users (id),
  created_at timestamptz not null default now(),
  check ((kind = 'dm') = (dm_key is not null))
);
create unique index chat_threads_channel_key on randapp.chat_threads (hotel_id) where kind = 'channel';
create unique index chat_threads_dm_key on randapp.chat_threads (dm_key) where kind = 'dm';
create index chat_threads_hotel_idx on randapp.chat_threads (hotel_id, kind);

create table randapp.chat_participants (
  thread_id uuid not null references randapp.chat_threads (id),
  user_id   uuid not null references auth.users (id),
  primary key (thread_id, user_id)
);

create table randapp.chat_messages (
  id         uuid primary key default gen_random_uuid(),
  thread_id  uuid not null references randapp.chat_threads (id),
  hotel_id   text not null references randapp.hotels (id),
  sender_id  uuid not null references auth.users (id),
  body       text not null check (char_length(body) between 1 and 2000),
  created_at timestamptz not null default now()
);
create index chat_messages_thread_idx on randapp.chat_messages (thread_id, created_at desc, id desc);
create index chat_messages_hotel_idx on randapp.chat_messages (hotel_id, created_at desc);

create table randapp.chat_reads (
  thread_id    uuid not null references randapp.chat_threads (id),
  user_id      uuid not null references auth.users (id),
  last_read_at timestamptz not null default now(),
  primary key (thread_id, user_id)
);

-- ---------------------------------------------------------------- helper
-- Posso leggere questa conversazione? Membro attivo della sua struttura e
-- (canale della struttura oppure partecipante della DM).
create or replace function randapp.chat_can_read(p_thread uuid)
returns boolean
language sql stable security definer set search_path = randapp
as $$
  select exists (
    select 1 from randapp.chat_threads t
     where t.id = p_thread
       and randapp.is_hotel_member(t.hotel_id)
       and (t.kind = 'channel' or exists (
              select 1 from randapp.chat_participants cp
               where cp.thread_id = t.id and cp.user_id = auth.uid()))
  );
$$;
revoke all on function randapp.chat_can_read(uuid) from public, anon;
grant execute on function randapp.chat_can_read(uuid) to authenticated;

-- ---------------------------------------------------------------- RLS
alter table randapp.chat_threads enable row level security;
alter table randapp.chat_participants enable row level security;
alter table randapp.chat_messages enable row level security;
alter table randapp.chat_reads enable row level security;

create policy chat_threads_select on randapp.chat_threads
  for select to authenticated
  using (randapp.is_hotel_member(hotel_id)
         and (kind = 'channel' or exists (
                select 1 from randapp.chat_participants cp
                 where cp.thread_id = id and cp.user_id = auth.uid())));
create policy chat_messages_select on randapp.chat_messages
  for select to authenticated
  using (randapp.chat_can_read(thread_id));
-- chat_participants e chat_reads: nessuna policy, li toccano solo le RPC.

revoke all on randapp.chat_threads from anon, authenticated;
revoke all on randapp.chat_participants from anon, authenticated;
revoke all on randapp.chat_messages from anon, authenticated;
revoke all on randapp.chat_reads from anon, authenticated;
grant select on randapp.chat_threads to authenticated;
grant select on randapp.chat_messages to authenticated;

-- ---------------------------------------------------------------- notifiche: kind chat_dm
-- Il vincolo sui tipi si sostituisce con l'elenco REALE completo (letto dal
-- database: 0013 + weather_alert + technician_refused + technician_no_reply)
-- più `chat_dm`. Si cerca il vincolo per contenuto, senza indovinare il nome.
do $$
declare cname text;
begin
  select conname into cname from pg_constraint
   where conrelid = 'randapp.notifications'::regclass and contype = 'c'
     and pg_get_constraintdef(oid) like 'CHECK ((kind = ANY%';
  if cname is not null then
    execute format('alter table randapp.notifications drop constraint %I', cname);
  end if;
end $$;
alter table randapp.notifications
  add constraint notifications_kind_check check (kind in (
    'urgent_alert','urgent_reminder','issue_urgent','issue_assigned',
    'intervention_assigned','work_assigned','sensor_alert','sensor_stale',
    'sync_stopped','reminder','test','weather_alert',
    'technician_refused','technician_no_reply','chat_dm'));

-- ---------------------------------------------------------------- RPC: elenco conversazioni
create or replace function randapp.chat_threads_list(p_hotel text)
returns table (thread_id uuid, kind text, title text, other_user_id uuid,
               last_body text, last_at timestamptz, last_sender_id uuid, unread integer)
language plpgsql security definer set search_path = randapp, pg_temp as $$
declare v_hotel_name text;
begin
  if not randapp.is_hotel_member(p_hotel) then
    raise exception using errcode = '42501', message = 'non autorizzato';
  end if;
  -- Il canale della struttura nasce alla prima apertura della Chat.
  insert into randapp.chat_threads (hotel_id, kind, created_by)
  values (p_hotel, 'channel', auth.uid())
  on conflict (hotel_id) where kind = 'channel' do nothing;
  select h.name into v_hotel_name from randapp.hotels h where h.id = p_hotel;

  return query
  with mine as (
    select t.id, t.kind, t.created_at
      from randapp.chat_threads t
     where t.hotel_id = p_hotel
       and (t.kind = 'channel' or exists (
              select 1 from randapp.chat_participants cp
               where cp.thread_id = t.id and cp.user_id = auth.uid()))
  ),
  last_msg as (
    select distinct on (m.thread_id) m.thread_id, m.body, m.created_at, m.sender_id
      from randapp.chat_messages m
      join mine on mine.id = m.thread_id
     order by m.thread_id, m.created_at desc, m.id desc
  )
  select t.id, t.kind,
         case when t.kind = 'channel' then v_hotel_name
              else (select p.display_name from randapp.chat_participants cp
                      join randapp.profiles p on p.auth_user_id = cp.user_id
                     where cp.thread_id = t.id and cp.user_id <> auth.uid() limit 1)
         end,
         case when t.kind = 'dm'
              then (select cp.user_id from randapp.chat_participants cp
                     where cp.thread_id = t.id and cp.user_id <> auth.uid() limit 1)
         end,
         lm.body, lm.created_at, lm.sender_id,
         (select count(*)::integer from randapp.chat_messages m
           where m.thread_id = t.id and m.sender_id <> auth.uid()
             and m.created_at > coalesce(
                   (select r.last_read_at from randapp.chat_reads r
                     where r.thread_id = t.id and r.user_id = auth.uid()),
                   'epoch'::timestamptz))
    from mine t
    left join last_msg lm on lm.thread_id = t.id
   order by (t.kind = 'channel') desc, lm.created_at desc nulls last, t.created_at;
end;
$$;
revoke all on function randapp.chat_threads_list(text) from public, anon;
grant execute on function randapp.chat_threads_list(text) to authenticated;

-- ---------------------------------------------------------------- RPC: colleghi della struttura
create or replace function randapp.chat_colleagues(p_hotel text)
returns table (auth_user_id uuid, display_name text, role text)
language plpgsql security definer set search_path = randapp, pg_temp as $$
begin
  if not randapp.is_hotel_member(p_hotel) then
    raise exception using errcode = '42501', message = 'non autorizzato';
  end if;
  return query
  select m.auth_user_id, p.display_name, m.role
    from randapp.hotel_memberships m
    join randapp.profiles p on p.auth_user_id = m.auth_user_id
   where m.hotel_id = p_hotel and m.active and p.active
     and m.auth_user_id <> auth.uid()
   order by p.display_name;
end;
$$;
revoke all on function randapp.chat_colleagues(text) from public, anon;
grant execute on function randapp.chat_colleagues(text) to authenticated;

-- ---------------------------------------------------------------- RPC: apri o crea una DM
create or replace function randapp.chat_open_dm(p_hotel text, p_other uuid)
returns uuid
language plpgsql security definer set search_path = randapp, pg_temp as $$
declare v_key text; v_id uuid;
begin
  if p_other is null or p_other = auth.uid() then
    raise exception using errcode = '22023', message = 'collega non valido';
  end if;
  if not randapp.is_hotel_member(p_hotel) then
    raise exception using errcode = '42501', message = 'non autorizzato';
  end if;
  if not exists (
    select 1 from randapp.hotel_memberships m
    join randapp.profiles p on p.auth_user_id = m.auth_user_id
     where m.hotel_id = p_hotel and m.auth_user_id = p_other and m.active and p.active
  ) then
    raise exception using errcode = '42501', message = 'non autorizzato';
  end if;
  v_key := p_hotel || ':' || least(auth.uid()::text, p_other::text) || ':' || greatest(auth.uid()::text, p_other::text);
  select id into v_id from randapp.chat_threads where dm_key = v_key and kind = 'dm';
  if v_id is null then
    insert into randapp.chat_threads (hotel_id, kind, dm_key, created_by)
    values (p_hotel, 'dm', v_key, auth.uid())
    on conflict (dm_key) where kind = 'dm' do nothing
    returning id into v_id;
    if v_id is null then
      select id into v_id from randapp.chat_threads where dm_key = v_key and kind = 'dm';
    end if;
    insert into randapp.chat_participants (thread_id, user_id)
    values (v_id, auth.uid()), (v_id, p_other)
    on conflict do nothing;
  end if;
  return v_id;
end;
$$;
revoke all on function randapp.chat_open_dm(text, uuid) from public, anon;
grant execute on function randapp.chat_open_dm(text, uuid) to authenticated;

-- ---------------------------------------------------------------- RPC: storico messaggi (paginato)
create or replace function randapp.chat_history(p_thread uuid, p_before timestamptz default null, p_limit integer default 50)
returns table (id uuid, sender_id uuid, sender_name text, body text, created_at timestamptz)
language plpgsql security definer set search_path = randapp, pg_temp as $$
begin
  if not randapp.chat_can_read(p_thread) then
    raise exception using errcode = '42501', message = 'non autorizzato';
  end if;
  return query
  select m.id, m.sender_id, p.display_name, m.body, m.created_at
    from randapp.chat_messages m
    left join randapp.profiles p on p.auth_user_id = m.sender_id
   where m.thread_id = p_thread
     and (p_before is null or m.created_at < p_before)
   order by m.created_at desc, m.id desc
   limit least(greatest(coalesce(p_limit, 50), 1), 100);
end;
$$;
revoke all on function randapp.chat_history(uuid, timestamptz, integer) from public, anon;
grant execute on function randapp.chat_history(uuid, timestamptz, integer) to authenticated;

-- ---------------------------------------------------------------- RPC: invia un messaggio
create or replace function randapp.chat_send_message(p_thread uuid, p_body text)
returns table (message_id uuid, message_at timestamptz)
language plpgsql security definer set search_path = randapp, pg_temp as $$
declare
  v_thread randapp.chat_threads;
  v_body   text;
  v_name   text;
  v_other  uuid;
begin
  select * into v_thread from randapp.chat_threads where id = p_thread;
  if not found or not randapp.chat_can_read(p_thread) then
    raise exception using errcode = '42501', message = 'non autorizzato';
  end if;
  v_body := trim(coalesce(p_body, ''));
  if char_length(v_body) not between 1 and 2000 then
    raise exception using errcode = '22023', message = 'messaggio non valido';
  end if;
  insert into randapp.chat_messages (thread_id, hotel_id, sender_id, body)
  values (p_thread, v_thread.hotel_id, auth.uid(), v_body)
  returning id, created_at into message_id, message_at;
  -- Chi scrive ha letto fino al suo messaggio.
  insert into randapp.chat_reads (thread_id, user_id, last_read_at)
  values (p_thread, auth.uid(), message_at)
  on conflict (thread_id, user_id) do update set last_read_at = excluded.last_read_at;

  if v_thread.kind = 'dm' then
    select cp.user_id into v_other from randapp.chat_participants cp
     where cp.thread_id = p_thread and cp.user_id <> auth.uid() limit 1;
    -- Una sola notifica non letta per conversazione: niente casella piena.
    if v_other is not null and not exists (
      select 1 from randapp.notifications n
       where n.user_id = v_other and n.kind = 'chat_dm' and n.ref_id = p_thread and n.read_at is null
    ) then
      select display_name into v_name from randapp.profiles where auth_user_id = auth.uid();
      perform randapp.notify(v_thread.hotel_id, null, array[v_other], 'chat_dm',
        'Nuovo messaggio da ' || coalesce(v_name, 'un collega'), left(v_body, 200),
        '/chat/' || p_thread, 'normal', p_thread, auth.uid());
    end if;
  end if;
  return next;
end;
$$;
revoke all on function randapp.chat_send_message(uuid, text) from public, anon;
grant execute on function randapp.chat_send_message(uuid, text) to authenticated;

-- ---------------------------------------------------------------- RPC: segna come letto
create or replace function randapp.chat_mark_read(p_thread uuid)
returns void
language plpgsql security definer set search_path = randapp, pg_temp as $$
begin
  if not randapp.chat_can_read(p_thread) then
    raise exception using errcode = '42501', message = 'non autorizzato';
  end if;
  insert into randapp.chat_reads (thread_id, user_id, last_read_at)
  values (p_thread, auth.uid(),
          coalesce((select max(m.created_at) from randapp.chat_messages m where m.thread_id = p_thread), now()))
  on conflict (thread_id, user_id)
  do update set last_read_at = greatest(randapp.chat_reads.last_read_at, excluded.last_read_at);
end;
$$;
revoke all on function randapp.chat_mark_read(uuid) from public, anon;
grant execute on function randapp.chat_mark_read(uuid) to authenticated;

-- ---------------------------------------------------------------- RPC: totale non letti (badge)
create or replace function randapp.chat_unread_total(p_hotel text)
returns integer
language plpgsql security definer set search_path = randapp, pg_temp as $$
declare v_n integer;
begin
  if not randapp.is_hotel_member(p_hotel) then
    raise exception using errcode = '42501', message = 'non autorizzato';
  end if;
  select count(*)::integer into v_n
    from randapp.chat_messages m
    join randapp.chat_threads t on t.id = m.thread_id
   where t.hotel_id = p_hotel and m.sender_id <> auth.uid()
     and (t.kind = 'channel' or exists (
            select 1 from randapp.chat_participants cp
             where cp.thread_id = t.id and cp.user_id = auth.uid()))
     and m.created_at > coalesce(
           (select r.last_read_at from randapp.chat_reads r
             where r.thread_id = t.id and r.user_id = auth.uid()),
           'epoch'::timestamptz);
  return v_n;
end;
$$;
revoke all on function randapp.chat_unread_total(text) from public, anon;
grant execute on function randapp.chat_unread_total(text) to authenticated;

-- ---------------------------------------------------------------- realtime (come 0062)
alter table randapp.chat_messages replica identity full;

do $$
begin
  if not exists (select 1 from pg_publication_tables
                 where pubname = 'supabase_realtime' and schemaname = 'randapp' and tablename = 'chat_messages') then
    alter publication supabase_realtime add table randapp.chat_messages;
  end if;
end $$;
