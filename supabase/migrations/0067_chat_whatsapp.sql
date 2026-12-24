-- 0067 — Chat «stile WhatsApp» (specifica di Domenico, 2026-12-24 09:07):
-- tipi di messaggio (testo/foto/vocale) con bucket privato, risposte citate,
-- modifica ed eliminazione logica, reazioni, ricevute di lettura, ricerca.
-- Disegno completo in randapp-roadmap/CHAT_INTERNA_PIANO.md §10.
-- Delta sulle 0064–0066 (già applicate): non si riscrive la storia.
-- Solo schema randapp (+ bucket e policy di storage, come la 0053 per
-- foto-tecnici): non si tocca `public` né HotelGio.

-- ---------------------------------------------------------------- tipi e media
alter table randapp.chat_messages
  add column kind text not null default 'text' check (kind in ('text','photo','voice')),
  add column media_path text,
  add column media_seconds integer check (media_seconds is null or media_seconds between 0 and 3600),
  add column reply_to uuid references randapp.chat_messages (id),
  add column edited_at timestamptz,
  add column deleted_at timestamptz,
  add constraint chat_messages_media_check check ((kind = 'text') = (media_path is null));

-- La didascalia dei media può essere vuota: il vincolo sul corpo passa a
-- 0..2000 e la regola «i testi sono 1..2000» la impone la RPC di invio.
do $$
declare cname text;
begin
  select conname into cname from pg_constraint
   where conrelid = 'randapp.chat_messages'::regclass and contype = 'c'
     and pg_get_constraintdef(oid) like '%char_length(body) >= 1%';
  if cname is not null then
    execute format('alter table randapp.chat_messages drop constraint %I', cname);
  end if;
end $$;
alter table randapp.chat_messages
  add constraint chat_messages_body_check check (char_length(body) between 0 and 2000);

-- ---------------------------------------------------------------- reazioni
create table randapp.chat_reactions (
  message_id uuid not null references randapp.chat_messages (id),
  thread_id  uuid not null references randapp.chat_threads (id),
  hotel_id   text not null references randapp.hotels (id),
  user_id    uuid not null references auth.users (id),
  emoji      text not null check (emoji in ('👍','❤️','😂','😮','😢','🙏')),
  created_at timestamptz not null default now(),
  primary key (message_id, user_id, emoji)
);
create index chat_reactions_thread_idx on randapp.chat_reactions (thread_id);

alter table randapp.chat_reactions enable row level security;
create policy chat_reactions_select on randapp.chat_reactions
  for select to authenticated
  using (randapp.chat_can_read(thread_id));
revoke all on randapp.chat_reactions from anon, authenticated;
grant select on randapp.chat_reactions to authenticated;

alter table randapp.chat_reactions replica identity full;
do $$
begin
  if not exists (select 1 from pg_publication_tables
                 where pubname = 'supabase_realtime' and schemaname = 'randapp' and tablename = 'chat_reactions') then
    alter publication supabase_realtime add table randapp.chat_reactions;
  end if;
end $$;

-- ---------------------------------------------------------------- bucket media (privato)
insert into storage.buckets (id, name, public)
values ('chat-media', 'chat-media', false)
on conflict (id) do nothing;

-- Dal percorso `<thread_id>/<file>` alla conversazione, senza errori su
-- percorsi strani (fuori dalle conversazioni restituisce null = niente accesso).
create or replace function randapp.chat_media_thread(p_name text)
returns uuid
language plpgsql stable security definer set search_path = randapp, pg_temp as $$
declare v text;
begin
  v := (storage.foldername(p_name))[1];
  if v is null then return null; end if;
  return v::uuid;
exception when others then return null;
end;
$$;
revoke all on function randapp.chat_media_thread(text) from public, anon;
grant execute on function randapp.chat_media_thread(text) to authenticated;

-- Leggono e caricano solo i membri della conversazione del percorso.
-- Nessuna policy di modifica/cancellazione per i client: l'eliminazione dei
-- messaggi è logica e il file resta nel bucket, senza più percorso restituito.
drop policy if exists chat_media_read on storage.objects;
create policy chat_media_read on storage.objects
  for select to authenticated
  using (bucket_id = 'chat-media' and randapp.chat_can_read(randapp.chat_media_thread(name)));
drop policy if exists chat_media_write on storage.objects;
create policy chat_media_write on storage.objects
  for insert to authenticated
  with check (bucket_id = 'chat-media' and randapp.chat_can_read(randapp.chat_media_thread(name)));

-- ---------------------------------------------------------------- RPC: invia un messaggio (v2)
drop function if exists randapp.chat_send_message(uuid, text);
create function randapp.chat_send_message(
  p_thread uuid, p_body text default '', p_kind text default 'text',
  p_media_path text default null, p_media_seconds integer default null,
  p_reply_to uuid default null)
returns table (message_id uuid, message_at timestamptz)
language plpgsql security definer set search_path = randapp, pg_temp as $$
declare
  v_thread randapp.chat_threads;
  v_body   text;
  v_name   text;
  v_other  uuid;
  v_preview text;
begin
  select * into v_thread from randapp.chat_threads where id = p_thread;
  if not found or not randapp.chat_can_read(p_thread) then
    raise exception using errcode = '42501', message = 'non autorizzato';
  end if;
  if p_kind not in ('text','photo','voice') then
    raise exception using errcode = '22023', message = 'tipo di messaggio non valido';
  end if;
  v_body := trim(coalesce(p_body, ''));
  if char_length(v_body) > 2000 then
    raise exception using errcode = '22023', message = 'messaggio troppo lungo';
  end if;
  if p_kind = 'text' then
    if char_length(v_body) < 1 or p_media_path is not null then
      raise exception using errcode = '22023', message = 'messaggio non valido';
    end if;
  else
    -- I media vivono nel bucket, sotto la cartella della conversazione.
    if p_media_path is null
       or p_media_path not like (p_thread::text || '/%')
       or p_media_path like '%..%' then
      raise exception using errcode = '22023', message = 'media non valido';
    end if;
  end if;
  if p_reply_to is not null and not exists (
    select 1 from randapp.chat_messages q where q.id = p_reply_to and q.thread_id = p_thread
  ) then
    raise exception using errcode = '22023', message = 'messaggio citato non valido';
  end if;
  insert into randapp.chat_messages (thread_id, hotel_id, sender_id, body, kind, media_path, media_seconds, reply_to)
  values (p_thread, v_thread.hotel_id, auth.uid(), v_body, p_kind, p_media_path, p_media_seconds, p_reply_to)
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
      v_preview := case p_kind
        when 'text' then left(v_body, 200)
        when 'photo' then case when v_body = '' then 'Foto' else 'Foto: ' || left(v_body, 180) end
        else 'Messaggio vocale'
      end;
      perform randapp.notify(v_thread.hotel_id, null, array[v_other], 'chat_dm',
        'Nuovo messaggio da ' || coalesce(v_name, 'un collega'), v_preview,
        '/chat/' || p_thread, 'normal', p_thread, auth.uid());
    end if;
  end if;
  return next;
end;
$$;
revoke all on function randapp.chat_send_message(uuid, text, text, text, integer, uuid) from public, anon;
grant execute on function randapp.chat_send_message(uuid, text, text, text, integer, uuid) to authenticated;

-- ---------------------------------------------------------------- RPC: storico messaggi (v2)
drop function if exists randapp.chat_history(uuid, timestamptz, integer);
create function randapp.chat_history(p_thread uuid, p_before timestamptz default null, p_limit integer default 50)
returns table (id uuid, sender_id uuid, sender_name text, body text, created_at timestamptz,
               kind text, media_path text, media_seconds integer,
               reply_to uuid, q_body text, q_kind text, q_sender_name text, q_deleted boolean,
               edited_at timestamptz, deleted_at timestamptz, reactions jsonb)
language plpgsql security definer set search_path = randapp, pg_temp as $$
begin
  if not randapp.chat_can_read(p_thread) then
    raise exception using errcode = '42501', message = 'non autorizzato';
  end if;
  return query
  select m.id, m.sender_id, p.display_name,
         case when m.deleted_at is null then m.body end,
         m.created_at, m.kind,
         case when m.deleted_at is null then m.media_path end,
         m.media_seconds,
         m.reply_to,
         case when q.id is not null and q.deleted_at is null then q.body end,
         q.kind,
         qp.display_name,
         (q.id is not null and q.deleted_at is not null),
         m.edited_at, m.deleted_at,
         coalesce((
           select jsonb_agg(jsonb_build_object('emoji', g.emoji, 'n', g.n, 'mine', g.mine) order by g.n desc, g.emoji)
             from (select r.emoji, count(*)::integer as n, bool_or(r.user_id = auth.uid()) as mine
                     from randapp.chat_reactions r
                    where r.message_id = m.id
                    group by r.emoji) g
         ), '[]'::jsonb)
    from randapp.chat_messages m
    left join randapp.profiles p on p.auth_user_id = m.sender_id
    left join randapp.chat_messages q on q.id = m.reply_to
    left join randapp.profiles qp on qp.auth_user_id = q.sender_id
   where m.thread_id = p_thread
     and (p_before is null or m.created_at < p_before)
   order by m.created_at desc, m.id desc
   limit least(greatest(coalesce(p_limit, 50), 1), 100);
end;
$$;
revoke all on function randapp.chat_history(uuid, timestamptz, integer) from public, anon;
grant execute on function randapp.chat_history(uuid, timestamptz, integer) to authenticated;

-- ---------------------------------------------------------------- RPC: modifica il mio messaggio
create or replace function randapp.chat_edit_message(p_message uuid, p_body text)
returns void
language plpgsql security definer set search_path = randapp, pg_temp as $$
declare v_msg randapp.chat_messages; v_body text;
begin
  select * into v_msg from randapp.chat_messages where id = p_message;
  if not found or v_msg.sender_id <> auth.uid() then
    raise exception using errcode = '42501', message = 'non autorizzato';
  end if;
  if v_msg.deleted_at is not null or v_msg.kind <> 'text' then
    raise exception using errcode = '22023', message = 'messaggio non modificabile';
  end if;
  v_body := trim(coalesce(p_body, ''));
  if char_length(v_body) not between 1 and 2000 then
    raise exception using errcode = '22023', message = 'messaggio non valido';
  end if;
  update randapp.chat_messages set body = v_body, edited_at = now() where id = p_message;
end;
$$;
revoke all on function randapp.chat_edit_message(uuid, text) from public, anon;
grant execute on function randapp.chat_edit_message(uuid, text) to authenticated;

-- ---------------------------------------------------------------- RPC: elimina il mio messaggio (per tutti, logica)
create or replace function randapp.chat_delete_message(p_message uuid)
returns void
language plpgsql security definer set search_path = randapp, pg_temp as $$
declare v_msg randapp.chat_messages;
begin
  select * into v_msg from randapp.chat_messages where id = p_message;
  if not found or v_msg.sender_id <> auth.uid() then
    raise exception using errcode = '42501', message = 'non autorizzato';
  end if;
  update randapp.chat_messages set deleted_at = now()
   where id = p_message and deleted_at is null;
end;
$$;
revoke all on function randapp.chat_delete_message(uuid) from public, anon;
grant execute on function randapp.chat_delete_message(uuid) to authenticated;

-- ---------------------------------------------------------------- RPC: reazione a interruttore
create or replace function randapp.chat_react(p_message uuid, p_emoji text)
returns void
language plpgsql security definer set search_path = randapp, pg_temp as $$
declare v_msg randapp.chat_messages;
begin
  if p_emoji not in ('👍','❤️','😂','😮','😢','🙏') then
    raise exception using errcode = '22023', message = 'reazione non valida';
  end if;
  select * into v_msg from randapp.chat_messages where id = p_message;
  if not found or v_msg.deleted_at is not null or not randapp.chat_can_read(v_msg.thread_id) then
    raise exception using errcode = '42501', message = 'non autorizzato';
  end if;
  if exists (select 1 from randapp.chat_reactions r
              where r.message_id = p_message and r.user_id = auth.uid() and r.emoji = p_emoji) then
    delete from randapp.chat_reactions
     where message_id = p_message and user_id = auth.uid() and emoji = p_emoji;
  else
    insert into randapp.chat_reactions (message_id, thread_id, hotel_id, user_id, emoji)
    values (p_message, v_msg.thread_id, v_msg.hotel_id, auth.uid(), p_emoji);
  end if;
end;
$$;
revoke all on function randapp.chat_react(uuid, text) from public, anon;
grant execute on function randapp.chat_react(uuid, text) to authenticated;

-- ---------------------------------------------------------------- RPC: ricerca nei messaggi della conversazione
create or replace function randapp.chat_search(p_thread uuid, p_query text)
returns table (id uuid, sender_id uuid, sender_name text, body text, created_at timestamptz)
language plpgsql security definer set search_path = randapp, pg_temp as $$
declare v_q text := trim(coalesce(p_query, ''));
begin
  if not randapp.chat_can_read(p_thread) then
    raise exception using errcode = '42501', message = 'non autorizzato';
  end if;
  if char_length(v_q) < 2 then
    return;
  end if;
  v_q := replace(replace(replace(v_q, '\', '\\'), '%', '\%'), '_', '\_');
  return query
  select m.id, m.sender_id, p.display_name, m.body, m.created_at
    from randapp.chat_messages m
    left join randapp.profiles p on p.auth_user_id = m.sender_id
   where m.thread_id = p_thread and m.kind = 'text' and m.deleted_at is null
     and m.body ilike ('%' || v_q || '%') escape '\'
   order by m.created_at desc, m.id desc
   limit 50;
end;
$$;
revoke all on function randapp.chat_search(uuid, text) from public, anon;
grant execute on function randapp.chat_search(uuid, text) to authenticated;

-- ---------------------------------------------------------------- RPC: chi ha letto fino a un messaggio
create or replace function randapp.chat_read_by(p_thread uuid, p_at timestamptz)
returns table (auth_user_id uuid, display_name text, last_read_at timestamptz)
language plpgsql security definer set search_path = randapp, pg_temp as $$
declare v_thread randapp.chat_threads;
begin
  select * into v_thread from randapp.chat_threads where id = p_thread;
  if not found or not randapp.chat_can_read(p_thread) then
    raise exception using errcode = '42501', message = 'non autorizzato';
  end if;
  return query
  select r.user_id, p.display_name, r.last_read_at
    from randapp.chat_reads r
    join randapp.profiles p on p.auth_user_id = r.user_id
   where r.thread_id = p_thread and r.user_id <> auth.uid()
     and r.last_read_at >= p_at
     and (v_thread.kind = 'channel' or exists (
            select 1 from randapp.chat_participants cp
             where cp.thread_id = p_thread and cp.user_id = r.user_id))
   order by p.display_name;
end;
$$;
revoke all on function randapp.chat_read_by(uuid, timestamptz) from public, anon;
grant execute on function randapp.chat_read_by(uuid, timestamptz) to authenticated;

-- ---------------------------------------------------------------- RPC: ultima lettura degli altri (ricevuta DM)
create or replace function randapp.chat_thread_state(p_thread uuid)
returns timestamptz
language plpgsql security definer set search_path = randapp, pg_temp as $$
declare v_at timestamptz;
begin
  if not randapp.chat_can_read(p_thread) then
    raise exception using errcode = '42501', message = 'non autorizzato';
  end if;
  select max(r.last_read_at) into v_at
    from randapp.chat_reads r
   where r.thread_id = p_thread and r.user_id <> auth.uid();
  return v_at;
end;
$$;
revoke all on function randapp.chat_thread_state(uuid) from public, anon;
grant execute on function randapp.chat_thread_state(uuid) to authenticated;

-- ---------------------------------------------------------------- RPC: elenco conversazioni (v3: tipo dell'ultimo messaggio)
drop function if exists randapp.chat_threads_list(text);
create function randapp.chat_threads_list(p_hotel text)
returns table (thread_id uuid, kind text, title text, other_user_id uuid,
               last_body text, last_at timestamptz, last_sender_id uuid,
               last_sender_name text, last_kind text, created_by uuid, members integer, unread integer)
language plpgsql security definer set search_path = randapp, pg_temp as $$
declare v_hotel_name text;
begin
  if not randapp.is_hotel_member(p_hotel) then
    raise exception using errcode = '42501', message = 'non autorizzato';
  end if;
  -- Il canale della struttura nasce alla prima apertura della Chat (blocco
  -- protetto: il predicato ON CONFLICT collideva con la colonna di uscita, 0066).
  begin
    insert into randapp.chat_threads (hotel_id, kind, created_by)
    values (p_hotel, 'channel', auth.uid());
  exception when unique_violation then null;
  end;
  select h.name into v_hotel_name from randapp.hotels h where h.id = p_hotel;

  return query
  with mine as (
    select t.id, t.kind, t.title as group_title, t.created_by, t.created_at
      from randapp.chat_threads t
     where t.hotel_id = p_hotel
       and (t.kind = 'channel' or exists (
              select 1 from randapp.chat_participants cp
               where cp.thread_id = t.id and cp.user_id = auth.uid()))
  ),
  last_msg as (
    select distinct on (m.thread_id) m.thread_id, m.body, m.created_at, m.sender_id, m.kind, m.deleted_at
      from randapp.chat_messages m
      join mine on mine.id = m.thread_id
     order by m.thread_id, m.created_at desc, m.id desc
  )
  select t.id, t.kind,
         case when t.kind = 'channel' then v_hotel_name
              when t.kind = 'gruppo' then t.group_title
              else (select p.display_name from randapp.chat_participants cp
                      join randapp.profiles p on p.auth_user_id = cp.user_id
                     where cp.thread_id = t.id and cp.user_id <> auth.uid() limit 1)
         end,
         case when t.kind = 'dm'
              then (select cp.user_id from randapp.chat_participants cp
                     where cp.thread_id = t.id and cp.user_id <> auth.uid() limit 1)
         end,
         case when lm.deleted_at is null then lm.body end,
         lm.created_at, lm.sender_id,
         (select p.display_name from randapp.profiles p where p.auth_user_id = lm.sender_id),
         case when lm.deleted_at is null then lm.kind end,
         t.created_by,
         (select count(*)::integer from randapp.chat_participants cp where cp.thread_id = t.id),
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
