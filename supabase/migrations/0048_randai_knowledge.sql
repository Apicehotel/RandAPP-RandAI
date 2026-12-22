-- 0048 — RandAI (Passo 6.0): base di conoscenza verificata.
-- Ricrea in schema `randapp` le tabelle di conoscenza che su MultiHotel vivevano in `public`,
-- costruite a mano e mai versionate: procedure approvate, memoria dei casi, impianti e zone HVAC,
-- documenti approvati e loro frammenti. Forme fedeli agli originali; hotel_id punta a randapp.hotels.
-- NESSUN dato viene copiato qui: la copia della piccola base di conoscenza da MultiHotel
-- (3 procedure, 2 equipment, 16 zone HVAC) è la fase 6.2, con ordine separato.
-- Letture dal browser: solo membri della struttura (le funzioni RandAI leggono con service role).
-- Scritture dal browser: nessuna (solo service role / strumenti admin futuri).

-- ---------------------------------------------------------------- procedure approvate
create table randapp.randai_procedures (
  id                text primary key,
  hotel_id          text not null references randapp.hotels (id),
  title             text not null,
  category          text not null,
  area              text,
  symptom           text,
  summary           text not null,
  keywords          text[] not null default '{}',
  steps             jsonb not null default '[]'::jsonb,
  caution           text,
  source_label      text not null,
  status            text not null default 'draft',
  version           integer not null default 1,
  approved_at       timestamptz,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  procedure_kind    text not null default 'procedure',
  risk_level        text not null default 'normal',
  source_confidence integer not null default 100,
  location_path     text[] not null default '{}',
  equipment_ids     text[] not null default '{}',
  review_due_at     timestamptz,
  approved_by       uuid,
  supersedes_id     text,
  content_hash      text,
  unique (id, hotel_id)
);
create index randai_procedures_hotel_status_idx on randapp.randai_procedures (hotel_id, status);
create index randai_procedures_review_due_idx on randapp.randai_procedures (hotel_id, review_due_at) where status = 'approved';

-- ---------------------------------------------------------------- impianti (equipment)
create table randapp.randai_equipment (
  id          text primary key,
  hotel_id    text not null references randapp.hotels (id),
  name        text not null,
  category    text not null,
  location    text not null,
  description text,
  active      boolean not null default true,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  unique (id, hotel_id)
);
create index randai_equipment_hotel_category_idx on randapp.randai_equipment (hotel_id, category) where active;

create table randapp.randai_equipment_serves (
  equipment_id text not null references randapp.randai_equipment (id),
  served_area  text not null,
  note         text,
  primary key (equipment_id, served_area)
);

-- ---------------------------------------------------------------- memoria dei casi verificati
create table randapp.randai_memory (
  id                     uuid primary key default gen_random_uuid(),
  hotel_id               text not null references randapp.hotels (id),
  equipment_id           text,
  source_issue_id        uuid,
  source_intervention_id uuid,
  area                   text,
  category               text,
  symptom                text not null,
  error_code             text,
  cause                  text,
  solution               text not null,
  outcome                text not null default 'resolved',
  confidence             text not null default 'confirmed',
  confirmation_count     integer not null default 1,
  failure_count          integer not null default 0,
  source_label           text not null default 'Esperienza RandApp confermata',
  last_confirmed_at      timestamptz not null default now(),
  created_at             timestamptz not null default now(),
  updated_at             timestamptz not null default now(),
  task_id                text,
  procedure_id           text,
  verification_method    text,
  evidence               jsonb not null default '{}'::jsonb,
  foreign key (equipment_id, hotel_id) references randapp.randai_equipment (id, hotel_id)
);
create index randai_memory_hotel_idx on randapp.randai_memory (hotel_id, updated_at desc);
create index randai_memory_lookup_idx on randapp.randai_memory (hotel_id, category, area);
create index randai_memory_equipment_hotel_idx on randapp.randai_memory (equipment_id, hotel_id);
create index randai_memory_text_idx on randapp.randai_memory using gin (
  to_tsvector('simple', coalesce(symptom, '') || ' ' || coalesce(error_code, '') || ' ' ||
                        coalesce(cause, '') || ' ' || coalesce(solution, '')));
create unique index randai_memory_verified_issue_unique on randapp.randai_memory (hotel_id, source_issue_id)
  where source_issue_id is not null;
-- Nota: source_issue_id / source_intervention_id puntano a randapp.issues / randapp.interventions
-- senza vincolo FK, come negli originali (lì puntavano alle vecchie tabelle operative).

-- ---------------------------------------------------------------- zone HVAC (solo Giò oggi)
create table randapp.randai_hvac_zones (
  zone_id                text primary key,
  hotel_id               text not null references randapp.hotels (id),
  section                text not null,
  floor                  integer,
  circuit                text,
  label                  text not null,
  room_numbers           integer[] not null default '{}',
  switch_device_id       text,
  temperature_device_ids text[] not null default '{}',
  active                 boolean not null default true,
  created_at             timestamptz not null default now(),
  updated_at             timestamptz not null default now()
);
create index randai_hvac_zones_hotel_section_idx on randapp.randai_hvac_zones (hotel_id, section, floor) where active = true;
-- switch_device_id / temperature_device_ids sono `device_key` di randapp.sensors (stesso hotel).

-- ---------------------------------------------------------------- documenti approvati e frammenti
create table randapp.randai_documents (
  id           uuid primary key default gen_random_uuid(),
  hotel_id     text not null references randapp.hotels (id),
  equipment_id text,
  title        text not null,
  source_type  text not null,
  source_label text not null,
  storage_path text,
  version      integer not null default 1,
  status       text not null default 'draft',
  approved_at  timestamptz,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  external_url text,
  media_kind   text not null default 'document',
  procedure_id text,
  unique (id, hotel_id),
  foreign key (equipment_id, hotel_id) references randapp.randai_equipment (id, hotel_id),
  foreign key (procedure_id, hotel_id) references randapp.randai_procedures (id, hotel_id)
);
create index randai_documents_hotel_status_idx on randapp.randai_documents (hotel_id, status, source_type);
create index randai_documents_hotel_media_idx on randapp.randai_documents (hotel_id, media_kind, status);
create index randai_documents_equipment_hotel_idx on randapp.randai_documents (equipment_id, hotel_id);
create index randai_documents_procedure_hotel_idx on randapp.randai_documents (procedure_id, hotel_id);
create unique index randai_documents_procedure_external_unique on randapp.randai_documents (procedure_id, external_url)
  where procedure_id is not null and external_url is not null;

create table randapp.randai_document_chunks (
  id          bigint generated by default as identity primary key,
  document_id uuid not null,
  hotel_id    text not null references randapp.hotels (id),
  chunk_index integer not null,
  heading     text,
  content     text not null,
  created_at  timestamptz not null default now(),
  unique (document_id, chunk_index),
  foreign key (document_id, hotel_id) references randapp.randai_documents (id, hotel_id)
);
create index randai_document_chunks_document_hotel_idx on randapp.randai_document_chunks (document_id, hotel_id);
create index randai_document_chunks_hotel_idx on randapp.randai_document_chunks (hotel_id, document_id);
create index randai_document_chunks_search_idx on randapp.randai_document_chunks using gin (
  to_tsvector('simple', coalesce(heading, '') || ' ' || content));

-- ---------------------------------------------------------------- RLS e grant
alter table randapp.randai_procedures       enable row level security;
alter table randapp.randai_memory           enable row level security;
alter table randapp.randai_equipment        enable row level security;
alter table randapp.randai_equipment_serves enable row level security;
alter table randapp.randai_hvac_zones       enable row level security;
alter table randapp.randai_documents        enable row level security;
alter table randapp.randai_document_chunks  enable row level security;

create policy randai_procedures_select on randapp.randai_procedures
  for select to authenticated using (randapp.is_hotel_member(hotel_id));
create policy randai_memory_select on randapp.randai_memory
  for select to authenticated using (randapp.is_hotel_member(hotel_id));
create policy randai_equipment_select on randapp.randai_equipment
  for select to authenticated using (randapp.is_hotel_member(hotel_id));
create policy randai_equipment_serves_select on randapp.randai_equipment_serves
  for select to authenticated using (exists (
    select 1 from randapp.randai_equipment e
    where e.id = randapp.randai_equipment_serves.equipment_id and randapp.is_hotel_member(e.hotel_id)));
create policy randai_hvac_zones_select on randapp.randai_hvac_zones
  for select to authenticated using (randapp.is_hotel_member(hotel_id));
create policy randai_documents_select on randapp.randai_documents
  for select to authenticated using (randapp.is_hotel_member(hotel_id));
create policy randai_document_chunks_select on randapp.randai_document_chunks
  for select to authenticated using (randapp.is_hotel_member(hotel_id));

revoke all on randapp.randai_procedures, randapp.randai_memory, randapp.randai_equipment,
  randapp.randai_equipment_serves, randapp.randai_hvac_zones, randapp.randai_documents,
  randapp.randai_document_chunks from anon, authenticated;
grant select on randapp.randai_procedures, randapp.randai_memory, randapp.randai_equipment,
  randapp.randai_equipment_serves, randapp.randai_hvac_zones, randapp.randai_documents,
  randapp.randai_document_chunks to authenticated;
