-- 0065 — Chat interna: i GRUPPI (terzo tipo di conversazione, dopo canale e DM della 0064).
-- Aggiornamento di specifica di Domenico (2026-12-24): la chat deve essere «una
-- specie di WhatsApp» — canali, gruppi e messaggi diretti.
-- La 0064 è già applicata: questa è il delta, non si riscrive la storia.
-- Disegno (piano in randapp-roadmap/CHAT_INTERNA_PIANO.md):
--   · `chat_threads.kind` accetta anche 'gruppo'; il nome del gruppo sta in
--     `chat_threads.title` (null per canale e DM);
--   · i membri del gruppo stanno in `chat_participants` (la stessa tabella
--     delle DM): l'accesso è dei soli partecipanti — `chat_can_read`, la RLS
--     di `chat_threads`, `chat_unread_total` e la lista della 0064 ragionano
--     già «canale oppure partecipante», quindi valgono per i gruppi senza
--     modifiche;
--   · crea il gruppo qualsiasi membro attivo della struttura, scegliendo nome
--     e membri tra il personale della STESSA struttura (isolamento tra
--     strutture invariato);
--   · i membri li gestisce SOLO chi ha creato il gruppo (aggiunge/toglie);
--     chi viene aggiunto vede lo storico, chi viene tolto perde l'accesso;
--   · notifiche: i gruppi NON creano righe in casella (come il canale) —
--     solo le DM notificano; per i gruppi valgono i badge dei non letti.
-- Solo schema randapp: non si tocca `public` (vecchia app) né HotelGio.

-- ---------------------------------------------------------------- tipo e nome
alter table randapp.chat_threads
  add column title text check (title is null or char_length(title) between 1 and 80);

-- Il vincolo sul tipo si allarga a 'gruppo' cercandolo per contenuto.
do $$
declare cname text;
begin
  select conname into cname from pg_constraint
   where conrelid = 'randapp.chat_threads'::regclass and contype = 'c'
     and pg_get_constraintdef(oid) like 'CHECK ((kind = ANY%'
     and pg_get_constraintdef(oid) not like '%gruppo%';
  if cname is not null then
    execute format('alter table randapp.chat_threads drop constraint %I', cname);
  end if;
end $$;
alter table randapp.chat_threads
  add constraint chat_threads_kind_check check (kind in ('channel','dm','gruppo'));

-- ---------------------------------------------------------------- RPC: elenco conversazioni (v2)
-- Stessa firma in ingresso, colonne in più: titolo del gruppo, chi ha creato la
-- conversazione, numero di membri e nome di chi ha scritto l'ultimo messaggio
-- (anteprima stile WhatsApp: «Nome: testo» in canale e gruppi).
drop function if exists randapp.chat_threads_list(text);
create function randapp.chat_threads_list(p_hotel text)
returns table (thread_id uuid, kind text, title text, other_user_id uuid,
               last_body text, last_at timestamptz, last_sender_id uuid,
               last_sender_name text, created_by uuid, members integer, unread integer)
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
    select t.id, t.kind, t.title as group_title, t.created_by, t.created_at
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
              when t.kind = 'gruppo' then t.group_title
              else (select p.display_name from randapp.chat_participants cp
                      join randapp.profiles p on p.auth_user_id = cp.user_id
                     where cp.thread_id = t.id and cp.user_id <> auth.uid() limit 1)
         end,
         case when t.kind = 'dm'
              then (select cp.user_id from randapp.chat_participants cp
                     where cp.thread_id = t.id and cp.user_id <> auth.uid() limit 1)
         end,
         lm.body, lm.created_at, lm.sender_id,
         (select p.display_name from randapp.profiles p where p.auth_user_id = lm.sender_id),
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

-- ---------------------------------------------------------------- RPC: crea un gruppo
create or replace function randapp.chat_create_group(p_hotel text, p_title text, p_members uuid[])
returns uuid
language plpgsql security definer set search_path = randapp, pg_temp as $$
declare
  v_title text := trim(coalesce(p_title, ''));
  v_members uuid[];
  v_id uuid;
begin
  if not randapp.is_hotel_member(p_hotel) then
    raise exception using errcode = '42501', message = 'non autorizzato';
  end if;
  if char_length(v_title) not between 1 and 80 then
    raise exception using errcode = '22023', message = 'nome del gruppo non valido';
  end if;
  select array_agg(distinct u) into v_members
    from unnest(coalesce(p_members, '{}'::uuid[])) u
   where u <> auth.uid();
  if v_members is null or array_length(v_members, 1) is null then
    raise exception using errcode = '22023', message = 'scegli almeno un collega';
  end if;
  -- Tutti i membri devono essere personale attivo della stessa struttura.
  if exists (
    select 1 from unnest(v_members) u
     where not exists (
       select 1 from randapp.hotel_memberships m
       join randapp.profiles p on p.auth_user_id = m.auth_user_id
        where m.hotel_id = p_hotel and m.auth_user_id = u and m.active and p.active)
  ) then
    raise exception using errcode = '42501', message = 'non autorizzato';
  end if;
  insert into randapp.chat_threads (hotel_id, kind, title, created_by)
  values (p_hotel, 'gruppo', v_title, auth.uid())
  returning id into v_id;
  insert into randapp.chat_participants (thread_id, user_id)
  select v_id, u from unnest(v_members || auth.uid()) u
  on conflict do nothing;
  return v_id;
end;
$$;
revoke all on function randapp.chat_create_group(text, text, uuid[]) from public, anon;
grant execute on function randapp.chat_create_group(text, text, uuid[]) to authenticated;

-- ---------------------------------------------------------------- RPC: membri del gruppo
create or replace function randapp.chat_group_members(p_thread uuid)
returns table (auth_user_id uuid, display_name text, role text, is_creator boolean)
language plpgsql security definer set search_path = randapp, pg_temp as $$
declare v_thread randapp.chat_threads;
begin
  select * into v_thread from randapp.chat_threads where id = p_thread;
  if not found or v_thread.kind <> 'gruppo' or not randapp.chat_can_read(p_thread) then
    raise exception using errcode = '42501', message = 'non autorizzato';
  end if;
  return query
  select cp.user_id, p.display_name, m.role, (cp.user_id = v_thread.created_by)
    from randapp.chat_participants cp
    join randapp.profiles p on p.auth_user_id = cp.user_id
    left join randapp.hotel_memberships m
      on m.hotel_id = v_thread.hotel_id and m.auth_user_id = cp.user_id and m.active
   where cp.thread_id = p_thread
   order by (cp.user_id = v_thread.created_by) desc, p.display_name;
end;
$$;
revoke all on function randapp.chat_group_members(uuid) from public, anon;
grant execute on function randapp.chat_group_members(uuid) to authenticated;

-- ---------------------------------------------------------------- RPC: aggiungi un membro (solo il creatore)
create or replace function randapp.chat_group_add(p_thread uuid, p_user uuid)
returns void
language plpgsql security definer set search_path = randapp, pg_temp as $$
declare v_thread randapp.chat_threads;
begin
  select * into v_thread from randapp.chat_threads where id = p_thread;
  if not found or v_thread.kind <> 'gruppo' then
    raise exception using errcode = '22023', message = 'non è un gruppo';
  end if;
  if v_thread.created_by <> auth.uid() then
    raise exception using errcode = '42501', message = 'solo chi ha creato il gruppo può aggiungere membri';
  end if;
  if not exists (
    select 1 from randapp.hotel_memberships m
    join randapp.profiles p on p.auth_user_id = m.auth_user_id
     where m.hotel_id = v_thread.hotel_id and m.auth_user_id = p_user and m.active and p.active
  ) then
    raise exception using errcode = '42501', message = 'non autorizzato';
  end if;
  insert into randapp.chat_participants (thread_id, user_id)
  values (p_thread, p_user)
  on conflict do nothing;
end;
$$;
revoke all on function randapp.chat_group_add(uuid, uuid) from public, anon;
grant execute on function randapp.chat_group_add(uuid, uuid) to authenticated;

-- ---------------------------------------------------------------- RPC: togli un membro (solo il creatore)
create or replace function randapp.chat_group_remove(p_thread uuid, p_user uuid)
returns void
language plpgsql security definer set search_path = randapp, pg_temp as $$
declare v_thread randapp.chat_threads;
begin
  select * into v_thread from randapp.chat_threads where id = p_thread;
  if not found or v_thread.kind <> 'gruppo' then
    raise exception using errcode = '22023', message = 'non è un gruppo';
  end if;
  if v_thread.created_by <> auth.uid() then
    raise exception using errcode = '42501', message = 'solo chi ha creato il gruppo può togliere membri';
  end if;
  if p_user = v_thread.created_by then
    raise exception using errcode = '22023', message = 'chi ha creato il gruppo non si può togliere';
  end if;
  delete from randapp.chat_participants
   where thread_id = p_thread and user_id = p_user;
end;
$$;
revoke all on function randapp.chat_group_remove(uuid, uuid) from public, anon;
grant execute on function randapp.chat_group_remove(uuid, uuid) to authenticated;
