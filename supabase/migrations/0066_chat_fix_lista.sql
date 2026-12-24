-- 0066 — Chat: correzione di `chat_threads_list` (collisione nome nel predicato ON CONFLICT).
-- Rilievo F5 del collaudo dal vivo (2026-12-24): la lista conversazioni (0064,
-- ripresa dalla 0065) creava il canale con
--   insert ... on conflict (hotel_id) where kind = 'channel' do nothing
-- ma `kind` è anche il nome di una colonna di uscita della funzione: Postgres
-- rifiuta il predicato come ambiguo (42702, «could refer to either a PL/pgSQL
-- variable or a table column») e la lista non rispondeva. I test sul contenuto
-- SQL non potevano vederlo: lo ha trovato la prova dal vivo con sessioni vere.
-- Correzione: il canale si inserisce in un blocco protetto da eccezione di
-- unicità — stesso effetto (uno solo per struttura, creato al volo), nessun
-- predicato con nomi di colonna. Il resto della funzione è identico alla 0065.
-- Solo schema randapp: non si tocca `public` (vecchia app) né HotelGio.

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
