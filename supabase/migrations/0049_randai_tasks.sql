-- 0049 — RandAI (Passo 6.0): percorsi guidati (`randai-issue-workspace`).
-- Ricrea in schema `randapp` la tabella dei task guidati di MultiHotel (`public.randai_tasks`,
-- mai versionata): un task nasce dagli step di una procedura approvata e avanza solo con
-- conferma umana per passo; lo stato completo vive nel jsonb `state`, la riga tiene
-- indice/concorrenza (revision) e il vincolo «un solo task attivo per segnalazione».
-- Scritture solo via service role (funzione edge); dal browser solo lettura dei membri.

create table randapp.randai_tasks (
  id                text primary key,
  hotel_id          text references randapp.hotels (id),
  objective         text not null,
  status            text not null,
  plan              jsonb not null,
  state             jsonb not null,
  checkpoint        jsonb,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  completed_at      timestamptz,
  revision          bigint not null default 0,
  lease_owner       text,
  lease_token       uuid,
  lease_acquired_at timestamptz,
  lease_expires_at  timestamptz,
  source_type       text,
  source_id         text
);
create index randai_tasks_hotel_status_idx on randapp.randai_tasks (hotel_id, status, updated_at desc);
create index randai_tasks_status_idx on randapp.randai_tasks (status, updated_at desc);
create index randai_tasks_revision_idx on randapp.randai_tasks (id, revision);
create index randai_tasks_source_lookup_idx on randapp.randai_tasks (hotel_id, source_type, source_id, updated_at desc)
  where source_type is not null and source_id is not null;
create index randai_tasks_lease_expiry_idx on randapp.randai_tasks (lease_expires_at)
  where lease_expires_at is not null;
-- Un solo percorso attivo per sorgente (segnalazione): gli stati terminali non contano.
create unique index randai_tasks_one_active_source_idx on randapp.randai_tasks (hotel_id, source_type, source_id)
  where source_type is not null and source_id is not null
    and status not in ('SUCCEEDED', 'FAILED', 'CANCELLED');

alter table randapp.randai_tasks enable row level security;
create policy randai_tasks_select on randapp.randai_tasks
  for select to authenticated using (randapp.is_hotel_member(hotel_id));
revoke all on randapp.randai_tasks from anon, authenticated;
grant select on randapp.randai_tasks to authenticated;
