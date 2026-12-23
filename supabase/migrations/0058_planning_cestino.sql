-- 0058 — Eliminazione dal planning (lavori e prenotazioni sale) dentro il cestino di 7 giorni.
-- Come per le segnalazioni (0056): dall'app non si cancellavano lavori né prenotazioni
-- (0003: «le prenotazioni si annullano») — ma nella vecchia app HotelGio entrambe le
-- eliminazioni esistevano, con conferma, e finivano nel cestino. Qui nascono le azioni
-- equivalenti sul modello nuovo: «Sposta nel cestino» nel dettaglio del lavoro e della
-- prenotazione. La cancellazione è una DELETE sulle righe: i trigger della 0036
-- archiviano lavoro, giorni e prenotazione in randapp.cestino (stessa operazione),
-- e da Impostazioni → Cestino un admin può ripristinarli entro 7 giorni.
-- Permessi: planning_work.update / planning_sale.update della struttura (chi può
-- lavorare la riga può anche spostarla nel cestino; il ripristino resta admin).
-- Figli: i giorni del lavoro si cancellano PRIMA della riga madre (FK senza cascade);
-- le prenotazioni non hanno tabelle figlie.
-- Solo schema randapp: non si tocca `public` (vecchia app) né HotelGio.

create or replace function randapp.planning_work_delete(p_hotel text, p_work uuid)
returns boolean
language plpgsql security definer set search_path = randapp, pg_temp
as $$
declare v_id uuid;
begin
  if not randapp.has_permission(p_hotel, 'planning_work.update') then
    raise exception 'Non autorizzato';
  end if;
  select id into v_id from randapp.planning_works where id = p_work and hotel_id = p_hotel;
  if v_id is null then return false; end if;
  delete from randapp.planning_work_days where work_id = p_work;
  delete from randapp.planning_works where id = p_work;
  return true;
end $$;

revoke all on function randapp.planning_work_delete(text, uuid) from public, anon;
grant execute on function randapp.planning_work_delete(text, uuid) to authenticated;

create or replace function randapp.sale_booking_delete(p_hotel text, p_booking uuid)
returns boolean
language plpgsql security definer set search_path = randapp, pg_temp
as $$
declare v_id uuid;
begin
  if not randapp.has_permission(p_hotel, 'planning_sale.update') then
    raise exception 'Non autorizzato';
  end if;
  select id into v_id from randapp.sale_bookings where id = p_booking and hotel_id = p_hotel;
  if v_id is null then return false; end if;
  delete from randapp.sale_bookings where id = p_booking;
  return true;
end $$;

revoke all on function randapp.sale_booking_delete(text, uuid) from public, anon;
grant execute on function randapp.sale_booking_delete(text, uuid) to authenticated;
