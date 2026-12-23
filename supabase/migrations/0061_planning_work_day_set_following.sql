-- 0061 — «Applica anche ai giorni successivi» nel Planning Lavori.
-- Nella vecchia app HotelGio, segnando lo stato di un giorno di un lavoro
-- (Da finire / Fatto) si poteva applicare lo stesso stato in blocco ai giorni
-- successivi dello stesso lavoro. Nella nuova app gli stati passano solo da
-- planning_work_day_set (0012), un giorno alla volta: mancava l'applicazione
-- in blocco.
-- Qui: funzione dedicata che, dato un giorno di riferimento, porta lo stesso
-- stato sui giorni successivi ANCORA APERTI (da_fare / da_finire) dello stesso
-- lavoro. I giorni già «fatto» non si riaprono mai e gli annullati non si
-- toccano; i giorni già nello stato richiesto restano com'è (chi/quando
-- originali). Chi e quando li scrive il server, come in planning_work_day_set,
-- e lo stato del lavoro si ricalcola con la stessa regola (fatto quando non
-- restano giorni aperti). planning_work_day_set resta invariata.
-- Solo schema randapp: non si tocca `public` (vecchia app) né HotelGio.

create or replace function randapp.planning_work_day_set_following(p_day uuid, p_status text)
returns integer
language plpgsql security definer set search_path = randapp, pg_temp as $$
declare
  v_anchor randapp.planning_work_days;
  v_name   text;
  v_count  integer;
  v_open   integer;
begin
  if p_status not in ('da_finire','fatto') then
    raise exception using errcode = '22023', message = 'stato non valido';
  end if;
  select * into v_anchor from randapp.planning_work_days where id = p_day;
  if not found or not randapp.has_permission(v_anchor.hotel_id, 'planning_work.update') then
    raise exception using errcode = '42501', message = 'non autorizzato';
  end if;
  select display_name into v_name from randapp.profiles where auth_user_id = auth.uid();
  update randapp.planning_work_days
     set status = p_status,
         status_by_name = v_name,
         status_at      = now()
   where work_id = v_anchor.work_id
     and day > v_anchor.day
     and status in ('da_fare','da_finire')
     and status <> p_status;
  get diagnostics v_count = row_count;
  -- Il lavoro è "fatto" quando non resta nessun giorno da fare o da finire.
  select count(*) into v_open from randapp.planning_work_days
   where work_id = v_anchor.work_id and status in ('da_fare','da_finire');
  update randapp.planning_works
     set status = case when v_open = 0 then 'fatto' else 'da_fare' end,
         completed_at = case when v_open = 0 then now() else null end
   where id = v_anchor.work_id;
  return v_count;
end;
$$;
revoke all on function randapp.planning_work_day_set_following(uuid, text) from public, anon;
grant execute on function randapp.planning_work_day_set_following(uuid, text) to authenticated;
