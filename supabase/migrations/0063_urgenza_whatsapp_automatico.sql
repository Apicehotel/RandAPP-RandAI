-- 0063 — Invio WhatsApp automatico degli avvisi urgenti (funzione send-urgenza-whatsapp).
-- Finora la funzione rispondeva solo a chiamate server manuali con x-sync-secret:
-- nessun cron/trigger la chiamava (collaudo urgenze 2026-12-23: la prova U2 l'aveva
-- invocata a mano dal database). Qui l'invio entra nella scansione periodica
-- esistente, con lo stesso disegno del sollecito tecnico (0055): randapp.notify_run()
-- gira già ogni minuto (job randapp-notify-run) e da qui chiama anche
-- notify_urgent_whatsapp(). Nessun job nuovo.
--
-- Regola: per ogni avviso urgente ancora «aperto» la funzione viene invocata via
-- pg_net UNA SOLA VOLTA — la memoria è notification_state (chiave
-- 'urgenza_wa:<id avviso>', valore con orario e request_id pg_net). L'invocazione
-- parte solo se le condizioni che la funzione stessa richiede sono già vere,
-- lette dal database:
--   · il canale notifiche WhatsApp della struttura è acceso
--     (randapp.notification_channels, channel='whatsapp', enabled). Se è spento
--     l'avviso NON viene segnato come inviato: quando il canale si accende, con
--     l'avviso ancora aperto, l'invio parte al giro successivo;
--   · almeno un manutentore è presente in struttura con un numero noto (presenza
--     non scaduta, stessa regola 7h20 della funzione; numero dal dispositivo
--     WhatsApp registrato oppure dal telefono del profilo). Se non c'è nessuno
--     non si segna nulla: chi arriva dopo, con l'avviso ancora aperto, fa
--     partire l'invio.
-- I solleciti in-app degli avvisi aperti (notify_stale_alerts, chiave
-- 'alert:<id>') sono un'altra memoria e NON causano reinvii WhatsApp: qui la
-- chiave è separata e una-tantum per avviso; gli avvisi presi in carico o
-- risolti non vengono mai invocati.
-- Il segreto x-sync-secret NON sta nel codice né in questa migrazione: si
-- estrae dentro il database dalla command del job cron randapp-notify-dispatch
-- (come già per il meteo del Passo 4 e per la prova U2), con riserva la riga
-- nella tabella public.edge_function_secrets; se non si trova, il controllo
-- non chiama nulla. Solo schema randapp: di `public` e di `cron` si legge
-- soltanto, non si scrive nulla.

create or replace function randapp.notify_urgent_whatsapp() returns integer
language plpgsql security definer set search_path = randapp
as $$
declare a record; st jsonb; v_secret text; v_req bigint; sent integer := 0;
begin
  select (regexp_match(command, '''x-sync-secret''\s*,\s*''([^'']+)'''))[1] into v_secret
    from cron.job where jobname = 'randapp-notify-dispatch';
  if v_secret is null then
    begin
      select value into v_secret from public.edge_function_secrets
       where key in ('notify_sync_secret', 'urgenza_sync_secret') limit 1;
    exception when others then
      v_secret := null;
    end;
  end if;
  if v_secret is null then return 0; end if; -- senza segreto non si chiama nulla

  for a in
    select al.id, al.hotel_id
      from randapp.urgent_alerts al
      join randapp.notification_channels ch
        on ch.hotel_id = al.hotel_id and ch.channel = 'whatsapp' and ch.enabled
     where al.status = 'aperto'
       and exists (
         select 1
           from randapp.presence pr
           join randapp.profiles p on p.auth_user_id = pr.user_id
          where pr.hotel_id = al.hotel_id and pr.present and pr.role = 'manutentore'
            and pr.since > now() - interval '7 hours 20 minutes'
            and (p.phone is not null
                 or exists (select 1 from randapp.notification_devices d
                             where d.user_id = pr.user_id and d.hotel_id = pr.hotel_id
                               and d.platform = 'whatsapp' and d.active)))
  loop
    select value into st from randapp.notification_state where key = 'urgenza_wa:' || a.id;
    continue when st is not null; -- già invocato per questo avviso
    select net.http_post(
      url := 'https://cjnguggeuodxqlqeqczm.supabase.co/functions/v1/send-urgenza-whatsapp',
      headers := jsonb_build_object('content-type', 'application/json', 'x-sync-secret', v_secret),
      body := jsonb_build_object('hotel_id', a.hotel_id, 'alert_id', a.id),
      timeout_milliseconds := 20000) into v_req;
    insert into randapp.notification_state (key, value)
    values ('urgenza_wa:' || a.id, jsonb_build_object('at', now(), 'request_id', v_req))
    on conflict (key) do nothing;
    sent := sent + 1;
  end loop;
  return sent;
end;
$$;
revoke all on function randapp.notify_urgent_whatsapp() from public, anon, authenticated;

-- La scansione ogni minuto include il nuovo controllo (stessa firma e stessi revocati della 0055).
create or replace function randapp.notify_run() returns jsonb
language sql security definer set search_path = randapp
as $$
  select jsonb_build_object('expired', randapp.expire_presence(), 'alerts', randapp.notify_stale_alerts(),
                            'sensors', randapp.notify_sensor_checks(), 'reminders', randapp.notify_due_reminders(),
                            'technician_timeouts', randapp.notify_technician_timeouts(),
                            'urgent_whatsapp', randapp.notify_urgent_whatsapp());
$$;
revoke all on function randapp.notify_run() from public, anon, authenticated;
