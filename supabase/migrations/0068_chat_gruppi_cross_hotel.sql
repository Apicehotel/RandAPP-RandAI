-- 0068 — Chat: i gruppi possono includere colleghi di ALTRE strutture.
-- Allineamento UI MultiHotel (proposta v2 n. 4, ordine di Domenico 2026-12-24):
-- nella vecchia app i gruppi RandChat sono trasversali alle strutture e gli
-- ospiti vedono solo il gruppo. Le 0064–0067 sono già applicate: questa è il
-- delta, non si riscrive la storia.
-- Regole:
--   · il gruppo resta ospitato dalla struttura di chi lo crea (`hotel_id`);
--   · un partecipante legge il gruppo anche senza iscrizione alla struttura
--     ospitante — e vede SOLO quel gruppo: canale, DM e ogni altro dato della
--     struttura ospitante restano chiusi (le altre policy non cambiano);
--   · canale e DM invariati: iscrizione alla struttura (+ partecipante per DM);
--   · membri del gruppo: basta un'iscrizione attiva in UNA struttura qualsiasi
--     e il profilo attivo; li gestisce solo il creatore, come prima;
--   · i gruppi NON creano notifiche in casella (come dalla 0065): solo badge.
-- Solo schema randapp: non si tocca `public` (vecchia app) né HotelGio.

-- ---------------------------------------------------------------- chi può leggere
-- Per i gruppi basta la partecipazione; canale e DM restano legati alla
-- struttura ospitante. Messaggi, reazioni e policy del bucket `chat-media`
-- passano da qui: ereditano la regola senza modifiche.
create or replace function randapp.chat_can_read(p_thread uuid)
returns boolean
language sql stable security definer set search_path = randapp
as $$
  select exists (
    select 1 from randapp.chat_threads t
     where t.id = p_thread
       and (
         (t.kind = 'gruppo' and exists (
            select 1 from randapp.chat_participants cp
             where cp.thread_id = t.id and cp.user_id = auth.uid()))
         or
         (randapp.is_hotel_member(t.hotel_id) and (t.kind = 'channel' or exists (
            select 1 from randapp.chat_participants cp
             where cp.thread_id = t.id and cp.user_id = auth.uid())))
       )
  );
$$;
revoke all on function randapp.chat_can_read(uuid) from public, anon;
grant execute on function randapp.chat_can_read(uuid) to authenticated;

-- La RLS dell'elenco conversazioni usa la stessa regola (prima era scritta a
-- mano e copriva solo canale/DM della propria struttura).
drop policy chat_threads_select on randapp.chat_threads;
create policy chat_threads_select on randapp.chat_threads
  for select to authenticated
  using (randapp.chat_can_read(id));

-- ---------------------------------------------------------------- RPC: elenco conversazioni (v4)
-- Come la v3 (0067) più: i gruppi ospitati da altre strutture dove sono
-- partecipante, e le colonne della struttura ospitante (`host_hotel_id`,
-- `host_hotel_name`) per etichettarli nell'elenco.
drop function if exists randapp.chat_threads_list(text);
create function randapp.chat_threads_list(p_hotel text)
returns table (thread_id uuid, kind text, title text, other_user_id uuid,
               last_body text, last_at timestamptz, last_sender_id uuid,
               last_sender_name text, last_kind text, created_by uuid,
               members integer, unread integer,
               host_hotel_id text, host_hotel_name text)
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
    select t.id, t.kind, t.title as group_title, t.created_by, t.created_at,
           t.hotel_id as host_id
      from randapp.chat_threads t
     where (t.hotel_id = p_hotel
            and (t.kind = 'channel' or exists (
                   select 1 from randapp.chat_participants cp
                    where cp.thread_id = t.id and cp.user_id = auth.uid())))
        or (t.kind = 'gruppo' and t.hotel_id <> p_hotel and exists (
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
                   'epoch'::timestamptz)),
         t.host_id,
         (select h.name from randapp.hotels h where h.id = t.host_id)
    from mine t
    left join last_msg lm on lm.thread_id = t.id
   order by (t.kind = 'channel') desc, lm.created_at desc nulls last, t.created_at;
end;
$$;
revoke all on function randapp.chat_threads_list(text) from public, anon;
grant execute on function randapp.chat_threads_list(text) to authenticated;

-- ---------------------------------------------------------------- RPC: totale non letti (badge)
-- Stesso insieme della lista v4: le DM contano solo nella loro struttura, i
-- gruppi contano in ogni contesto di chi partecipa.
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
   where m.sender_id <> auth.uid()
     and ((t.hotel_id = p_hotel and (t.kind = 'channel' or exists (
              select 1 from randapp.chat_participants cp
               where cp.thread_id = t.id and cp.user_id = auth.uid())))
          or (t.kind = 'gruppo' and t.hotel_id <> p_hotel and exists (
              select 1 from randapp.chat_participants cp
               where cp.thread_id = t.id and cp.user_id = auth.uid())))
     and m.created_at > coalesce(
           (select r.last_read_at from randapp.chat_reads r
             where r.thread_id = t.id and r.user_id = auth.uid()),
           'epoch'::timestamptz);
  return v_n;
end;
$$;
revoke all on function randapp.chat_unread_total(text) from public, anon;
grant execute on function randapp.chat_unread_total(text) to authenticated;

-- ---------------------------------------------------------------- RPC: candidati per i gruppi
-- Colleghi attivi di TUTTE le strutture (una riga per iscrizione), per il
-- selettore di creazione/aggiunta membri. Le DM non lo usano: restano tra
-- colleghi della stessa struttura (`chat_colleagues` invariata).
create or replace function randapp.chat_group_candidates(p_hotel text)
returns table (auth_user_id uuid, display_name text, role text,
               hotel_id text, hotel_name text, same_hotel boolean)
language plpgsql security definer set search_path = randapp, pg_temp as $$
begin
  if not randapp.is_hotel_member(p_hotel) then
    raise exception using errcode = '42501', message = 'non autorizzato';
  end if;
  return query
  select m.auth_user_id, p.display_name, m.role, m.hotel_id, h.name,
         (m.hotel_id = p_hotel)
    from randapp.hotel_memberships m
    join randapp.profiles p on p.auth_user_id = m.auth_user_id
    join randapp.hotels h on h.id = m.hotel_id
   where m.active and p.active
     and m.auth_user_id <> auth.uid()
   order by (m.hotel_id = p_hotel) desc, h.name, p.display_name;
end;
$$;
revoke all on function randapp.chat_group_candidates(text) from public, anon;
grant execute on function randapp.chat_group_candidates(text) to authenticated;

-- ---------------------------------------------------------------- RPC: crea un gruppo
-- Come la 0065, ma i membri possono venire da qualsiasi struttura: serve
-- un'iscrizione attiva da qualche parte e il profilo attivo.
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
  -- Ogni membro deve essere personale attivo di almeno una struttura.
  if exists (
    select 1 from unnest(v_members) u
     where not exists (
       select 1 from randapp.hotel_memberships m
       join randapp.profiles p on p.auth_user_id = m.auth_user_id
        where m.auth_user_id = u and m.active and p.active)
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
-- Ruolo e struttura del membro: prima l'iscrizione alla struttura ospitante,
-- altrimenti un'iscrizione attiva qualsiasi (per gli ospiti esterni).
drop function if exists randapp.chat_group_members(uuid);
create function randapp.chat_group_members(p_thread uuid)
returns table (auth_user_id uuid, display_name text, role text, is_creator boolean,
               hotel_id text, hotel_name text)
language plpgsql security definer set search_path = randapp, pg_temp as $$
declare v_thread randapp.chat_threads;
begin
  select * into v_thread from randapp.chat_threads where id = p_thread;
  if not found or v_thread.kind <> 'gruppo' or not randapp.chat_can_read(p_thread) then
    raise exception using errcode = '42501', message = 'non autorizzato';
  end if;
  return query
  select cp.user_id, p.display_name,
         coalesce(host.role, any_m.role),
         (cp.user_id = v_thread.created_by),
         coalesce(host.hotel_id, any_m.hotel_id),
         coalesce(host.hotel_name, any_m.hotel_name)
    from randapp.chat_participants cp
    join randapp.profiles p on p.auth_user_id = cp.user_id
    left join lateral (
      select m.role, m.hotel_id, h.name as hotel_name
        from randapp.hotel_memberships m
        join randapp.hotels h on h.id = m.hotel_id
       where m.auth_user_id = cp.user_id and m.hotel_id = v_thread.hotel_id and m.active
       limit 1
    ) host on true
    left join lateral (
      select m.role, m.hotel_id, h.name as hotel_name
        from randapp.hotel_memberships m
        join randapp.hotels h on h.id = m.hotel_id
       where m.auth_user_id = cp.user_id and m.active
       order by h.name
       limit 1
    ) any_m on true
   where cp.thread_id = p_thread
   order by (cp.user_id = v_thread.created_by) desc, p.display_name;
end;
$$;
revoke all on function randapp.chat_group_members(uuid) from public, anon;
grant execute on function randapp.chat_group_members(uuid) to authenticated;

-- ---------------------------------------------------------------- RPC: aggiungi un membro (solo il creatore)
-- Come la 0065, ma il collega può venire da qualsiasi struttura.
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
     where m.auth_user_id = p_user and m.active and p.active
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
