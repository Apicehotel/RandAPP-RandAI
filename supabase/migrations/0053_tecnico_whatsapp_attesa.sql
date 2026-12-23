-- 0053 — Fase 4-bis, passo 4b.1: stato «in attesa di risposta» del tecnico su WhatsApp
-- e configurazione dei modelli (template) della chiamata tecnico.
--
-- Modello nuovo (0042–0045): niente campi liberi sulla segnalazione. Lo stato di attesa
-- si rappresenta con gli EVENTI del tecnico (randapp.technician_events):
--   · 'called'    = chiamata WhatsApp partita (4b.2): da quel momento la segnalazione è
--                   «in attesa di risposta» finché non arriva un evento di risposta;
--   · risposte    = 'confirmed' / 'refused' / 'reply' (4b.3, classificazione deterministica D1),
--                   oltre agli eventi già esistenti dal portale ('arrival_set', 'started',
--                   'note', 'completion_requested', 'opened');
--   · 'photo_sent' = foto della segnalazione inviata al tecnico (completamento F4, in 4b.3).
-- L'attesa è quindi DERIVATA dagli eventi: ultimo 'called' senza eventi di risposta dopo.
-- Gli eventi guadagnano il riferimento diretto al tecnico (oltre al link, che resta per il
-- portale), il SID del messaggio Twilio in uscita e l'indirizzo pubblico della foto inviata.
--
-- Decisione D2 (2026-12-22): i SID dei due modelli tecnico stanno nella CONFIGURAZIONE DEL
-- CANALE (randapp.whatsapp_channels), non tra i segreti: sono identificativi, non credenziali,
-- e si cambiano senza toccare i segreti. Stesso account Twilio per i tre hotel: stessi SID.
--   · testo: richiesta_intervento_tecnico_v1      (variabili: 1 camera · 2 problema)
--   · foto:  richiesta_intervento_tecnico_foto_v2 (variabili: 1 camera · 2 problema · 3 media)
--
-- Decisione D3 (2026-12-22): bucket pubblico dedicato «foto-tecnici» per la foto al tecnico,
-- comportamento come su HotelGio. Sul progetto nuovo le foto delle segnalazioni stanno in
-- randapp.issue_photos (data URL): la funzione di chiamata (4b.2) carica la foto qui e passa
-- al modello l'indirizzo pubblico. Lettura pubblica (è lo scopo del bucket); scrittura solo
-- dalle funzioni (service role, fuori da RLS). Solo schema randapp + bucket dedicato:
-- non si tocca `public` (vecchia app) né HotelGio.

-- ---------------------------------------------------------------- eventi: nuovi tipi e riferimenti
alter table randapp.technician_events drop constraint technician_events_kind_check;
alter table randapp.technician_events add constraint technician_events_kind_check
  check (kind in ('opened','arrival','arrival_set','started','note','completion_requested',
                  'called','confirmed','refused','reply','photo_sent'));

alter table randapp.technician_events
  add column technician_id uuid references randapp.external_technicians (id),
  add column message_sid   text check (message_sid is null or char_length(message_sid) <= 64),
  add column media_url     text check (media_url is null or char_length(media_url) <= 600);
create index technician_events_technician_idx on randapp.technician_events (technician_id, created_at desc);

-- ---------------------------------------------------------------- canale: SID dei modelli tecnico (D2)
alter table randapp.whatsapp_channels
  add column technician_text_sid  text check (technician_text_sid is null or technician_text_sid ~ '^HX[0-9a-f]{32}$'),
  add column technician_photo_sid text check (technician_photo_sid is null or technician_photo_sid ~ '^HX[0-9a-f]{32}$');

update randapp.whatsapp_channels
   set technician_text_sid  = 'HX249ebaffeda5b49350200faaad0d5000',
       technician_photo_sid = 'HXbce83325fd366afcb418875796064686',
       updated_at = now();

-- ---------------------------------------------------------------- bucket foto per il tecnico (D3)
insert into storage.buckets (id, name, public)
values ('foto-tecnici', 'foto-tecnici', true)
on conflict (id) do nothing;

drop policy if exists foto_tecnici_public_read on storage.objects;
create policy foto_tecnici_public_read on storage.objects
  for select to public using (bucket_id = 'foto-tecnici');
