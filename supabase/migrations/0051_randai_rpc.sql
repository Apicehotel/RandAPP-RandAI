-- 0051 — RandAI (Passo 6.0): le tre RPC di lettura del «cervello».
-- Port delle funzioni MultiHotel `randai_search_memory`, `randai_search_document_chunks`,
-- `randai_sensor_context` (mai versionate), adattate allo schema `randapp`.
-- Le chiamano solo le funzioni edge RandAI con la chiave service role, dopo aver verificato
-- sessione e membership: per questo l'esecuzione è concessa a service_role e a nessun altro
-- (gli originali non avevano controlli interni e si appoggiavano allo stesso cancello).

-- ---------------------------------------------------------------- memoria dei casi (testuale, deterministica)
create or replace function randapp.randai_search_memory(p_hotel_id text, p_query text, p_limit integer default 5)
returns setof randapp.randai_memory
language sql stable security definer set search_path = randapp, pg_temp as $$
  select m.*
  from randapp.randai_memory m
  where m.hotel_id = p_hotel_id
    and m.outcome = 'resolved'
    and to_tsvector('simple', coalesce(m.symptom, '') || ' ' || coalesce(m.error_code, '') || ' ' || coalesce(m.cause, '') || ' ' || coalesce(m.solution, '')) @@ websearch_to_tsquery('simple', p_query)
  order by m.confirmation_count desc, m.failure_count asc, m.last_confirmed_at desc
  limit least(greatest(coalesce(p_limit, 5), 1), 10);
$$;

-- ---------------------------------------------------------------- documenti approvati (testuale)
create or replace function randapp.randai_search_document_chunks(p_hotel_id text, p_query text, p_limit integer default 5)
returns table (document_id uuid, title text, source_type text, source_label text, heading text, content text, rank real)
language sql stable security definer set search_path = randapp, pg_temp as $$
  select d.id, d.title, d.source_type, d.source_label, c.heading, c.content,
         ts_rank(to_tsvector('simple', coalesce(c.heading, '') || ' ' || c.content), plainto_tsquery('simple', p_query))::real as rank
  from randapp.randai_document_chunks c
  join randapp.randai_documents d on d.id = c.document_id and d.hotel_id = c.hotel_id
  where c.hotel_id = p_hotel_id
    and d.status = 'approved'
    and to_tsvector('simple', coalesce(c.heading, '') || ' ' || c.content) @@ plainto_tsquery('simple', p_query)
  order by rank desc, c.chunk_index asc
  limit greatest(1, least(coalesce(p_limit, 5), 10));
$$;

-- ---------------------------------------------------------------- contesto sensori
-- ADATTAMENTO rispetto all'originale: su MultiHotel la RPC leggeva `randai_sensor_bindings`
-- (tabella di mappatura semantica device→zona/etichetta, FUORI dal sottoinsieme del piano)
-- unita a `sensori_temperatura`. Sul progetto nuovo quella mappatura non esiste: i sensori
-- vivono in `randapp.sensors` e portano già nome e hotel. Qui zona ed etichetta semantica
-- derivano dal nome del sensore, tipo/unità/ambito prendono i default che i bindings
-- avevano ('technical_temperature', '°C', 'local'), l'allerta è quella delle soglie del
-- sensore (alert_min/alert_max) e la freschezza si misura su last_seen. Stessa forma di
-- ritorno e stessa logica di sezione (jazz/wine) e di parole chiave dell'originale.
create or replace function randapp.randai_sensor_context(p_hotel_id text, p_query text)
returns table (device_id text, semantic_label text, zone text, signal_type text, unit text, scope text,
               temperature numeric, humidity text, online boolean, alert boolean,
               updated_at timestamptz, stale boolean)
language sql stable security definer set search_path = randapp, pg_temp as $$
  with q as (
    select lower(coalesce(p_query, '')) txt
  ), scoped as (
    select
      q.txt,
      case
        when q.txt ~ '\mjazz\M' and q.txt !~ '\mwine\M' then 'jazz'
        when q.txt ~ '\mwine\M' and q.txt !~ '\mjazz\M' then 'wine'
        else null
      end as requested_section
    from q
  )
  select s.device_key, s.name, s.name, 'technical_temperature', '°C', 'local',
         s.temperature, s.humidity::text, s.online,
         (s.temperature is not null and ((s.alert_min is not null and s.temperature < s.alert_min)
                                       or (s.alert_max is not null and s.temperature > s.alert_max))),
         coalesce(s.last_seen, s.updated_at),
         (coalesce(s.last_seen, s.updated_at) < now() - interval '15 minutes')
  from randapp.sensors s
  cross join scoped q
  where s.hotel_id = p_hotel_id and s.active and s.kind = 'temperatura'
    and (
      (q.requested_section = 'jazz' and s.name ilike '%Jazz%')
      or (q.requested_section = 'wine' and s.name ilike '%Wine%')
      or (
        q.requested_section is null
        and (
          q.txt like '%condizion%'
          or q.txt like '%clima%'
          or q.txt like '%fredd%'
          or q.txt like '%cald%'
          or q.txt like '%temperatur%'
        )
      )
    )
  order by s.name, s.name;
$$;

revoke all on function randapp.randai_search_memory(text, text, integer),
  randapp.randai_search_document_chunks(text, text, integer),
  randapp.randai_sensor_context(text, text) from public, anon, authenticated;
grant execute on function randapp.randai_search_memory(text, text, integer),
  randapp.randai_search_document_chunks(text, text, integer),
  randapp.randai_sensor_context(text, text) to service_role;
