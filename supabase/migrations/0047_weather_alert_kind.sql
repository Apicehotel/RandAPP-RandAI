-- 0047 — Avvisi meteo operativi: nuovo tipo di notifica «weather_alert»
-- La funzione `weather-alerts` (riscrittura del vecchio weather-alert-worker di MultiHotel)
-- emette gli avvisi con `randapp.notify(...)` (migration 0013), ma la lista dei tipi ammessi
-- dalla 0013 non comprende il meteo. Qui si sostituisce quel vincolo con lo stesso elenco
-- più 'weather_alert'. Nient'altro cambia: RLS, grant e indici restano quelli della 0013.
-- Il vincolo originale è definito in linea nella 0013 (nome automatico): lo si ritrova
-- dal suo contenuto, senza dipendere dal nome.

do $$
declare c text;
begin
  select conname into c
  from pg_constraint
  where conrelid = 'randapp.notifications'::regclass and contype = 'c'
    and pg_get_constraintdef(oid) like '%issue_urgent%';
  if c is not null then
    execute format('alter table randapp.notifications drop constraint %I', c);
  end if;
end $$;

alter table randapp.notifications
  add constraint notifications_kind_check check (kind in (
    'urgent_alert','urgent_reminder','issue_urgent','issue_assigned',
    'intervention_assigned','work_assigned','sensor_alert','sensor_stale',
    'sync_stopped','reminder','test','weather_alert'));
