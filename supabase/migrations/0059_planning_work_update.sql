-- 0059 — Modifica di un lavoro del planning: descrizione, categoria, assegnatari e giorni.
-- Nella vecchia app HotelGio il lavoro si correggeva dallo stesso modulo di creazione
-- (aggiornaPlanningLavoro: aggiorna la descrizione e aggiunge/toglie solo i giorni
-- cambiati; i giorni invariati mantengono stato, chi e quando). Nella nuova app la
-- modifica mancava del tutto: la colonna `days` non è scrivibile dal browser e le
-- righe-giorno nascono solo dal trigger di inserimento (0012), quindi la modifica
-- passa da questa funzione del server, come gli stati (planning_work_day_set).
-- I giorni tolti vengono cancellati e finiscono nel cestino (trigger 0036);
-- i giorni aggiunti nascono «da_fare»; lo stato del lavoro si ricalcola con la
-- stessa regola di planning_work_day_set (fatto quando non restano giorni aperti).
-- Permesso: planning_work.update della struttura.
-- Solo schema randapp: non si tocca `public` (vecchia app) né HotelGio.

create or replace function randapp.planning_work_update(
  p_hotel text, p_work uuid, p_description text, p_category text,
  p_assignee_ids uuid[], p_days date[])
returns randapp.planning_works
language plpgsql security definer set search_path = randapp, pg_temp
as $$
declare
  v_row  randapp.planning_works;
  v_days date[];
  v_open integer;
begin
  if not randapp.has_permission(p_hotel, 'planning_work.update') then
    raise exception using errcode = '42501', message = 'non autorizzato';
  end if;
  select * into v_row from randapp.planning_works where id = p_work and hotel_id = p_hotel;
  if not found then
    raise exception using errcode = 'P0002', message = 'lavoro non trovato';
  end if;
  if char_length(trim(p_description)) < 1 or char_length(trim(p_description)) > 200 then
    raise exception using errcode = '22023', message = 'descrizione non valida';
  end if;
  select array_agg(d order by d) into v_days from (select distinct unnest(p_days) as d) s;
  if v_days is null or cardinality(v_days) < 1 or cardinality(v_days) > 31 then
    raise exception using errcode = '22023', message = 'scegli da 1 a 31 giorni';
  end if;

  update randapp.planning_works
     set description = trim(p_description),
         category = nullif(trim(coalesce(p_category, '')), ''),
         assignee_ids = coalesce(p_assignee_ids, '{}'),
         days = v_days
   where id = p_work
   returning * into v_row;

  -- Giorni tolti: cancellati (li archivia il cestino). Giorni nuovi: nascono da_fare.
  delete from randapp.planning_work_days where work_id = p_work and not (day = any (v_days));
  insert into randapp.planning_work_days (hotel_id, work_id, day)
  select p_hotel, p_work, d from unnest(v_days) as d
  on conflict do nothing;

  -- Stato del lavoro: fatto quando non resta nessun giorno da fare o da finire.
  select count(*) into v_open from randapp.planning_work_days
   where work_id = p_work and status in ('da_fare','da_finire');
  update randapp.planning_works
     set status = case when v_open = 0 then 'fatto' else 'da_fare' end,
         completed_at = case when v_open = 0 then now() else null end
   where id = p_work
   returning * into v_row;
  return v_row;
end $$;

revoke all on function randapp.planning_work_update(text, uuid, text, text, uuid[], date[]) from public, anon;
grant execute on function randapp.planning_work_update(text, uuid, text, text, uuid[], date[]) to authenticated;
