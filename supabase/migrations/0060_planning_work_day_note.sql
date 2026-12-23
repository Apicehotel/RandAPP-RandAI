-- 0060 — Nota libera sul singolo giorno di un lavoro del planning.
-- Nella vecchia app HotelGio ogni giorno di lavoro aveva una nota (es. «rimandato
-- al pomeriggio»), scritta dalla scheda di marcatura insieme allo stato e visibile
-- in elenco. Nella nuova app la nota mancava: la tabella planning_work_days non ha
-- la colonna e gli stati passano solo da planning_work_day_set (0012).
-- Qui: colonna `note` (max 500 caratteri) e funzione dedicata per scriverla, con lo
-- stesso permesso degli stati (planning_work.update). planning_work_day_set resta
-- invariata: la nota non si tocca quando cambia solo lo stato.
-- Solo schema randapp: non si tocca `public` (vecchia app) né HotelGio.

alter table randapp.planning_work_days
  add column note text check (note is null or char_length(note) <= 500);

create or replace function randapp.planning_work_day_note(p_day uuid, p_note text)
returns randapp.planning_work_days
language plpgsql security definer set search_path = randapp, pg_temp
as $$
declare v_row randapp.planning_work_days;
begin
  select * into v_row from randapp.planning_work_days where id = p_day;
  if not found or not randapp.has_permission(v_row.hotel_id, 'planning_work.update') then
    raise exception using errcode = '42501', message = 'non autorizzato';
  end if;
  if p_note is not null and char_length(p_note) > 500 then
    raise exception using errcode = '22023', message = 'nota troppo lunga';
  end if;
  update randapp.planning_work_days
     set note = nullif(trim(coalesce(p_note, '')), '')
   where id = p_day
   returning * into v_row;
  return v_row;
end $$;

revoke all on function randapp.planning_work_day_note(uuid, text) from public, anon;
grant execute on function randapp.planning_work_day_note(uuid, text) to authenticated;
