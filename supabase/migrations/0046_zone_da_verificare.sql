-- 0046 — Zone da verificare (da HotelGio, migrazione 20261123_zone_da_verificare)
-- Quando chi segnala scrive una zona che non e' nel catalogo della struttura (randapp.hotel_locations,
-- l'unica fonte camere/zone: niente copie a mano come la vecchia app), il modulo l'accetta lo stesso
-- e la registra qui, con quante volte e' stata usata. Serve per aggiungerla poi al catalogo
-- (Impostazioni > Zone da verificare: elenco, copia e rimozione a sistemazione avvenuta).
-- La tabella non e' leggibile dall'app (RLS attiva, nessuna policy, nessun grant): si passa solo
-- dalle tre funzioni sotto. Elenco e rimozione: solo chi ha admin.access della struttura.
-- La registrazione parte anche da WhatsApp (fonte = 'whatsapp') quando arrivera' il webhook unico.
-- Solo schema randapp: non si tocca `public` (vecchia app).

create table randapp.zone_da_verificare (
  hotel_id      text        not null references randapp.hotels (id),
  chiave        text        not null,             -- testo normalizzato (minuscolo, senza accenti/punteggiatura)
  testo         text        not null,             -- come e' stato scritto la prima volta (pulito)
  conteggio     integer     not null default 1,
  ultimo_utente text,
  fonte         text        not null default 'app',  -- 'app' | 'whatsapp'
  prima_volta   timestamptz not null default now(),
  ultima_volta  timestamptz not null default now(),
  primary key (hotel_id, chiave)
);
create index zone_da_verificare_hotel_idx on randapp.zone_da_verificare (hotel_id, conteggio desc);

alter table randapp.zone_da_verificare enable row level security;
revoke all on randapp.zone_da_verificare from anon, authenticated;

-- Registrazione: la chiama l'app a ogni salvataggio con una zona nuova. Non deve mai bloccare
-- il salvataggio: se il testo non ha lettere non e' una zona e la funzione non fa nulla.
create or replace function randapp.zona_da_verificare_registra(
  p_hotel text, p_testo text, p_utente text default null, p_fonte text default 'app')
returns void
language plpgsql
security definer
set search_path = randapp, pg_temp
as $$
declare
  v_testo  text := left(regexp_replace(btrim(coalesce(p_testo, '')), '\s+', ' ', 'g'), 60);
  v_chiave text := btrim(regexp_replace(lower(translate(v_testo,
      'àáâäèéêëìíîïòóôöùúûü', 'aaaaeeeeiiiioooouuuu')), '[^a-z0-9\- ]', ' ', 'g'));
begin
  if not randapp.is_hotel_member(p_hotel) then
    raise exception using errcode = '42501', message = 'non autorizzato';
  end if;
  v_chiave := regexp_replace(v_chiave, '\s+', ' ', 'g');
  if v_chiave !~ '[a-z]' then
    return;                                       -- niente lettere: non e' una zona
  end if;
  insert into randapp.zone_da_verificare (hotel_id, chiave, testo, ultimo_utente, fonte)
  values (p_hotel, v_chiave, v_testo, nullif(btrim(p_utente), ''),
          case when p_fonte = 'whatsapp' then 'whatsapp' else 'app' end)
  on conflict (hotel_id, chiave) do update
    set conteggio = randapp.zone_da_verificare.conteggio + 1,
        ultimo_utente = coalesce(excluded.ultimo_utente, randapp.zone_da_verificare.ultimo_utente),
        ultima_volta = now();
end;
$$;

create or replace function randapp.zone_da_verificare_elenco(p_hotel text)
returns table (chiave text, testo text, conteggio integer, ultimo_utente text,
               fonte text, prima_volta timestamptz, ultima_volta timestamptz)
language plpgsql
stable
security definer
set search_path = randapp, pg_temp
as $$
begin
  if not randapp.has_permission(p_hotel, 'admin.access') then
    raise exception using errcode = '42501', message = 'non autorizzato';
  end if;
  return query
  select z.chiave, z.testo, z.conteggio, z.ultimo_utente, z.fonte, z.prima_volta, z.ultima_volta
  from randapp.zone_da_verificare z
  where z.hotel_id = p_hotel
  order by z.conteggio desc, z.ultima_volta desc;
end;
$$;

create or replace function randapp.zona_da_verificare_elimina(p_hotel text, p_chiave text)
returns void
language plpgsql
security definer
set search_path = randapp, pg_temp
as $$
begin
  if not randapp.has_permission(p_hotel, 'admin.access') then
    raise exception using errcode = '42501', message = 'non autorizzato';
  end if;
  delete from randapp.zone_da_verificare where hotel_id = p_hotel and chiave = p_chiave;
end;
$$;

revoke all on function randapp.zona_da_verificare_registra(text, text, text, text),
  randapp.zone_da_verificare_elenco(text), randapp.zona_da_verificare_elimina(text, text) from public, anon;
grant execute on function randapp.zona_da_verificare_registra(text, text, text, text),
  randapp.zone_da_verificare_elenco(text), randapp.zona_da_verificare_elimina(text, text) to authenticated;
