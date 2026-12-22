-- 0050 — RandAI (Passo 6.0): le «mani» — impostazioni, approvazioni e audit del gateway azioni.
-- Ricrea in schema `randapp` le tre tabelle MultiHotel di `randai-action-gateway`:
-- approvazioni con scadenza e chiave di idempotenza, audit completo di ogni esito,
-- interruttore per hotel. Regola di Domenico: il gateway nasce SPENTO (fail-closed) —
-- su MultiHotel le impostazioni erano `enabled=true`; qui le righe per i tre hotel
-- vengono create con enabled=false e anche il default di colonna è false.
-- Nessuna azione è possibile finché un admin non accende esplicitamente l'interruttore.
-- Scritture solo via service role (funzione edge); dal browser solo lettura admin.

create table randapp.randai_action_gateway_settings (
  hotel_id              text primary key references randapp.hotels (id),
  enabled               boolean not null default false,
  auto_execute_low_risk boolean not null default false,
  updated_at            timestamptz not null default now()
);

-- Interruttori presenti ma SPENTI per tutti e tre gli hotel (fail-closed).
insert into randapp.randai_action_gateway_settings (hotel_id, enabled, auto_execute_low_risk)
values ('hotelgio', false, false), ('chocohotel', false, false), ('brigantino', false, false)
on conflict (hotel_id) do nothing;

create table randapp.randai_action_approvals (
  id                        text primary key,
  identity                  text not null,
  tool_id                   text not null,
  task_id                   text,
  step_id                   text,
  status                    text not null,
  requested_at              timestamptz not null,
  decided_at                timestamptz,
  expires_at                timestamptz,
  decided_by                text,
  reason                    text,
  payload                   jsonb not null default '{}'::jsonb,
  hotel_id                  text,
  requested_by_auth_user_id uuid,
  action_type               text,
  resource_type             text,
  resource_id               text,
  idempotency_key           text
);
create unique index randai_action_approvals_idempotency_idx on randapp.randai_action_approvals (idempotency_key)
  where idempotency_key is not null;
create index randai_action_approvals_actor_idx on randapp.randai_action_approvals (requested_by_auth_user_id, requested_at desc);
create index randai_action_approvals_identity_requested_idx on randapp.randai_action_approvals (identity, requested_at desc);
create index randai_action_approvals_status_expiry_idx on randapp.randai_action_approvals (status, expires_at)
  where status = 'PENDING';
create index randai_action_approvals_task_status_idx on randapp.randai_action_approvals (task_id, status, requested_at desc)
  where task_id is not null;

create table randapp.randai_action_audit (
  id                  uuid primary key default gen_random_uuid(),
  hotel_id            text not null,
  actor_auth_user_id  uuid not null,
  actor_role          text not null,
  action_type         text not null,
  resource_type       text not null,
  resource_id         text not null,
  risk                text not null,
  approval_id         text,
  idempotency_key     text not null,
  status              text not null,
  before_state        jsonb,
  requested_state     jsonb,
  after_state         jsonb,
  reason              text,
  error_code          text,
  created_at          timestamptz not null default now(),
  executed_at         timestamptz
);
create index randai_action_audit_hotel_created_idx on randapp.randai_action_audit (hotel_id, created_at desc);
create index randai_action_audit_actor_idx on randapp.randai_action_audit (actor_auth_user_id, created_at desc);
create index randai_action_audit_resource_idx on randapp.randai_action_audit (resource_type, resource_id, created_at desc);
create index randai_action_audit_idempotency_idx on randapp.randai_action_audit (idempotency_key, created_at desc);

alter table randapp.randai_action_gateway_settings enable row level security;
alter table randapp.randai_action_approvals        enable row level security;
alter table randapp.randai_action_audit            enable row level security;

create policy randai_action_gateway_settings_select on randapp.randai_action_gateway_settings
  for select to authenticated using (randapp.has_permission(hotel_id, 'admin.access'));
create policy randai_action_approvals_select on randapp.randai_action_approvals
  for select to authenticated using (randapp.has_permission(hotel_id, 'admin.access'));
create policy randai_action_audit_select on randapp.randai_action_audit
  for select to authenticated using (randapp.has_permission(hotel_id, 'admin.access'));

revoke all on randapp.randai_action_gateway_settings, randapp.randai_action_approvals,
  randapp.randai_action_audit from anon, authenticated;
grant select on randapp.randai_action_gateway_settings, randapp.randai_action_approvals,
  randapp.randai_action_audit to authenticated;
