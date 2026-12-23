-- 0055 — Fase 4-bis, passo 4b.4: sollecito al personale se il tecnico non risponde (F5).
-- Su HotelGio era un pg_cron a sé (sollecito-tecnico-15min). Sul modello nuovo la regola
-- entra nella scansione periodica esistente: randapp.notify_run() gira già ogni minuto
-- (job randapp-notify-run) e da qui chiama anche notify_technician_timeouts().
--
-- Regola: per ogni segnalazione, si guarda SOLO l'ultima chiamata WhatsApp ('called',
-- migration 0053). Se sono passati più di 15 minuti e dopo la chiamata non c'è NESSUN
-- evento di risposta (conferma/rifiuto/altro dal ramo 4b.3, oppure gli eventi del portale:
-- apertura link, appuntamento, inizio, nota, richiesta di chiusura), il personale della
-- struttura (admin, direzione, reception, direttore congressi) riceve UNA notifica
-- «Tecnico non ha risposto» — una sola per chiamata: la memoria è notification_state
-- (chiave 'technudge:<id evento di chiamata>'), come gli altri controlli periodici.
-- La consegna fuori dall'app la fa il solito notify-dispatch dai canali accesi.
-- Solo schema randapp: non si tocca `public` (vecchia app) né HotelGio.

-- Nuovo tipo di notifica (l'elenco è quello della 0013 + 0047 + 0054 + questo).
alter table randapp.notifications drop constraint notifications_kind_check;
alter table randapp.notifications
  add constraint notifications_kind_check check (kind in (
    'urgent_alert','urgent_reminder','issue_urgent','issue_assigned',
    'intervention_assigned','work_assigned','sensor_alert','sensor_stale',
    'sync_stopped','reminder','test','weather_alert','technician_refused',
    'technician_no_reply'));

create or replace function randapp.notify_technician_timeouts() returns integer
language plpgsql security definer set search_path = randapp
as $$
declare c record; st jsonb; sent integer := 0;
begin
  for c in
    select ev.id as call_id, ev.hotel_id, ev.issue_id, ev.created_at as called_at,
           i.title, i.room, t.name as tech_name
      from randapp.technician_events ev
      join randapp.issues i on i.id = ev.issue_id
      left join randapp.external_technicians t on t.id = ev.technician_id
     where ev.kind = 'called'
       and ev.created_at < now() - interval '15 minutes'
       and i.status <> 'completata'
       -- solo l'ULTIMA chiamata della segnalazione: una chiamata più recente riavvia l'attesa
       and not exists (
         select 1 from randapp.technician_events n
          where n.issue_id = ev.issue_id and n.kind = 'called' and n.created_at > ev.created_at)
       -- nessuna risposta dopo la chiamata (WhatsApp 4b.3 o portale)
       and not exists (
         select 1 from randapp.technician_events e
          where e.issue_id = ev.issue_id and e.created_at > ev.created_at
            and e.kind in ('confirmed','refused','reply','arrival_set','started','note',
                           'completion_requested','opened','photo_sent'))
  loop
    select value into st from randapp.notification_state where key = 'technudge:' || c.call_id;
    continue when st is not null; -- già sollecitato per questa chiamata
    perform randapp.notify(c.hotel_id, array['admin','direzione','reception','direttore_congressi'], null,
      'technician_no_reply', 'Tecnico non ha risposto',
      coalesce(c.tech_name, 'Il tecnico') || ' non ha risposto alla chiamata WhatsApp di 15 minuti fa · '
        || c.title || coalesce(' · ' || c.room, ''),
      '/issues/' || c.issue_id, 'normal', c.issue_id, null);
    insert into randapp.notification_state (key, value)
    values ('technudge:' || c.call_id, jsonb_build_object('at', now()))
    on conflict (key) do nothing;
    sent := sent + 1;
  end loop;
  return sent;
end;
$$;
revoke all on function randapp.notify_technician_timeouts() from public, anon, authenticated;

-- La scansione ogni minuto include il nuovo controllo (stessa firma e stessi revocati della 0013).
create or replace function randapp.notify_run() returns jsonb
language sql security definer set search_path = randapp
as $$
  select jsonb_build_object('expired', randapp.expire_presence(), 'alerts', randapp.notify_stale_alerts(),
                            'sensors', randapp.notify_sensor_checks(), 'reminders', randapp.notify_due_reminders(),
                            'technician_timeouts', randapp.notify_technician_timeouts());
$$;
revoke all on function randapp.notify_run() from public, anon, authenticated;
