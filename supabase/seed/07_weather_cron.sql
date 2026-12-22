-- Pianificazione meteo (pg_cron + pg_net) per il progetto NUOVO «RandApp» (cjnguggeuodxqlqeqczm).
-- Stessa cadenza del vecchio job di MultiHotel `weather-alert-worker-2h-daytime`: ogni 2 ore
-- nella fascia diurna UTC (in Italia: 06–20 d'inverno, 07–21 d'estate).
-- NON eseguito: si lancia a mano solo all'attivazione della funzione `weather-alerts`
-- (dopo il suo deploy), sostituendo il segnaposto col valore di NOTIFY_SYNC_SECRET del
-- progetto nuovo — lo stesso segreto dei job `randapp-notify-*`. Nessun segreto reale qui.
-- Per fermarlo: select cron.unschedule('randapp-weather-alerts');
select cron.schedule('randapp-weather-alerts', '0 5,7,9,11,13,15,17,19 * * *', $$select net.http_post(
  url := 'https://cjnguggeuodxqlqeqczm.supabase.co/functions/v1/weather-alerts',
  headers := jsonb_build_object('content-type','application/json','x-sync-secret','__INSERIRE_QUI_NOTIFY_SYNC_SECRET__'),
  body := '{}'::jsonb, timeout_milliseconds := 30000);$$);
