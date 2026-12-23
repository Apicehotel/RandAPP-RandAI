-- 0056 — Eliminazione di una segnalazione dall'app, dentro il cestino di 7 giorni.
-- Finora dall'app non si cancellava nulla (STANDARD §6.3): il cestino (0036/0037) copriva
-- solo le cancellazioni fatte da SQL o da strumenti esterni — la segnalazione di prova del
-- passaggio del 2026-12-23 è stata rimossa proprio così, a mano nel database.
-- Qui nasce l'azione vera: «Sposta nel cestino» nel dettaglio della segnalazione.
-- La cancellazione è una DELETE sulla riga: il trigger della 0036 archivia segnalazione
-- e foto in randapp.cestino (stessa operazione), e da Impostazioni → Cestino un admin
-- può ripristinarle entro 7 giorni o eliminarle per sempre.
-- Permesso: issues.update della struttura (chi può lavorare la segnalazione può anche
-- spostarla nel cestino; il ripristino resta admin, schermata Cestino della 0037).
-- Figli NON coperti dal cestino, rimossi o scollegati PRIMA della riga madre:
--   · technician_events e technician_links: si cancellano con la segnalazione
--     (la cronologia del tecnico NON è ripristinabile dal cestino);
--   · interventions.issue_id: gli interventi collegati restano, scollegati;
--   · whatsapp_inbound.issue_id: già ON DELETE SET NULL (0040).
-- Solo schema randapp: non si tocca `public` (vecchia app) né HotelGio.

create or replace function randapp.issue_delete(p_hotel text, p_issue uuid)
returns boolean
language plpgsql security definer set search_path = randapp, pg_temp
as $$
declare v_id uuid;
begin
  if not randapp.has_permission(p_hotel, 'issues.update') then
    raise exception 'Non autorizzato';
  end if;
  select id into v_id from randapp.issues where id = p_issue and hotel_id = p_hotel;
  if v_id is null then return false; end if;
  delete from randapp.technician_events where issue_id = p_issue;
  delete from randapp.technician_links where issue_id = p_issue;
  update randapp.interventions set issue_id = null where issue_id = p_issue;
  delete from randapp.issue_photos where issue_id = p_issue;
  delete from randapp.issues where id = p_issue;
  return true;
end $$;

revoke all on function randapp.issue_delete(text, uuid) from public, anon;
grant execute on function randapp.issue_delete(text, uuid) to authenticated;
