-- 0054 — Fase 4-bis, passo 4b.3: risposte del tecnico dentro il singolo inbound.
-- Due allargamenti di elenchi, nessun'altra modifica:
--   · randapp.whatsapp_inbound.status guadagna 'technician_reply': le risposte dei
--     tecnici si registrano nel registro in entrata come le altre, ma NON creano una
--     segnalazione — puntano (issue_id) a quella della chiamata in attesa.
--   · randapp.notifications.kind guadagna 'technician_refused': il rifiuto del tecnico
--     avvisa il personale (reception/direzione) tramite randapp.notify, come su HotelGio
--     il rifiuto mandava una push. Il tipo 'technician_no_reply' del sollecito (4b.4)
--     arriverà con la sua migration.
-- I vincoli originali sono nati in linea (nome automatico): si ritrovano dal contenuto,
-- senza dipendere dal nome — stesso schema della 0047. Solo schema randapp.

do $$
declare c text;
begin
  select conname into c
  from pg_constraint
  where conrelid = 'randapp.whatsapp_inbound'::regclass and contype = 'c'
    and pg_get_constraintdef(oid) like '%needs_info%';
  if c is not null then
    execute format('alter table randapp.whatsapp_inbound drop constraint %I', c);
  end if;
end $$;

alter table randapp.whatsapp_inbound
  add constraint whatsapp_inbound_status_check
  check (status in ('created','needs_info','rate_limited','error','technician_reply'));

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
    'sync_stopped','reminder','test','weather_alert','technician_refused'));
