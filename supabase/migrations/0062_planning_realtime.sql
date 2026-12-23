-- 0062 — Planning in tempo reale: le schermate si aggiornano alle modifiche altrui.
-- Nella vecchia app HotelGio le schermate del planning si ricaricavano da sole
-- quando un collega modificava un lavoro o una prenotazione (sottoscrizioni
-- realtime). Nella nuova app i dati si ricaricavano solo a navigazione, al
-- ritorno sull'app o dopo una propria azione.
-- Qui: le tre tabelle del planning entrano nella pubblicazione realtime di
-- Supabase (`supabase_realtime`, finora vuota) e passano a REPLICA IDENTITY
-- FULL, così anche le cancellazioni (cestino) portano hotel_id e la
-- sottoscrizione per struttura riceve tutti gli eventi. Le regole di lettura
-- restano quelle esistenti: il realtime consegna a ogni utente solo le righe
-- che le policy gli permettono di leggere (permesso di vista per struttura).
-- Nessuna nuova policy, nessun grant nuovo.
-- Solo schema randapp: non si tocca `public` (vecchia app) né HotelGio.

alter table randapp.planning_works replica identity full;
alter table randapp.planning_work_days replica identity full;
alter table randapp.sale_bookings replica identity full;

do $$
begin
  if not exists (select 1 from pg_publication_tables
                 where pubname = 'supabase_realtime' and schemaname = 'randapp' and tablename = 'planning_works') then
    alter publication supabase_realtime add table randapp.planning_works;
  end if;
  if not exists (select 1 from pg_publication_tables
                 where pubname = 'supabase_realtime' and schemaname = 'randapp' and tablename = 'planning_work_days') then
    alter publication supabase_realtime add table randapp.planning_work_days;
  end if;
  if not exists (select 1 from pg_publication_tables
                 where pubname = 'supabase_realtime' and schemaname = 'randapp' and tablename = 'sale_bookings') then
    alter publication supabase_realtime add table randapp.sale_bookings;
  end if;
end $$;
