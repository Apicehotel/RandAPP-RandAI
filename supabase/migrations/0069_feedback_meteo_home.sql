-- 0069 — Feedback del personale + meteo operativo leggibile dalla Home.
-- Allineamento UI MultiHotel (proposte v2 n. 2 e n. 7, ordine di Domenico
-- 2026-12-24): una migrazione, due funzioni piccole e indipendenti.
--   · `randapp.feedback`: i suggerimenti che il personale invia dall'app
--     («Invia feedback»); li legge chi li ha scritti e, per la propria
--     struttura, chi ha ruolo admin o direzione («Feedback ricevuti»).
--     Nella vecchia app MultiHotel il feedback è una tabella libera
--     (hotel, nome, testo): qui utente e struttura sono quelli della
--     sessione, mai scritti a mano dal client.
--   · `randapp.home_weather(p_hotel)`: la Home mostra il meteo operativo
--     che la funzione `weather-alerts` (0047) già valuta e salva in
--     `notification_state` (`weather:<hotel_id>`), tabella chiusa ai client:
--     la RPC SECURITY DEFINER la espone ai soli iscritti della struttura.
-- Solo schema randapp: non si tocca `public` (vecchia app) né HotelGio.

-- ---------------------------------------------------------------- feedback
create table randapp.feedback (
  id         uuid primary key default gen_random_uuid(),
  hotel_id   text not null references randapp.hotels (id),
  user_id    uuid not null references auth.users (id),
  body       text not null check (char_length(body) between 1 and 2000),
  created_at timestamptz not null default now()
);
create index feedback_hotel_idx on randapp.feedback (hotel_id, created_at desc);

alter table randapp.feedback enable row level security;

-- Scrive solo un iscritto attivo della struttura, a proprio nome.
create policy feedback_insert on randapp.feedback
  for insert to authenticated
  with check (user_id = auth.uid() and randapp.is_hotel_member(hotel_id));
-- Legge: le proprie righe; tutte quelle della struttura per admin/direzione
-- della struttura stessa (regola di prodotto, letta dalle iscrizioni).
create policy feedback_select on randapp.feedback
  for select to authenticated
  using (user_id = auth.uid()
         or exists (
           select 1 from randapp.hotel_memberships m
            where m.auth_user_id = auth.uid() and m.hotel_id = feedback.hotel_id
              and m.active and m.role in ('admin','direzione')));

revoke all on randapp.feedback from anon, authenticated;
grant select, insert on randapp.feedback to authenticated;

-- ---------------------------------------------------------------- meteo in Home
create or replace function randapp.home_weather(p_hotel text)
returns jsonb
language plpgsql security definer set search_path = randapp, pg_temp as $$
declare v_value jsonb;
begin
  if not randapp.is_hotel_member(p_hotel) then
    raise exception using errcode = '42501', message = 'non autorizzato';
  end if;
  select value into v_value
    from randapp.notification_state
   where key = 'weather:' || p_hotel;
  return v_value;
end;
$$;
revoke all on function randapp.home_weather(text) from public, anon;
grant execute on function randapp.home_weather(text) to authenticated;
