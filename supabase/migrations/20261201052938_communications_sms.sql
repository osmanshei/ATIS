-- SMS communication audit trail.
-- No provider credentials or live sends are performed by this migration.

create table if not exists public.sms_message_batches (
  id uuid primary key default gen_random_uuid(),
  school_id uuid not null references public.schools(id) on delete cascade,
  category text not null check (category in ('fee', 'general')),
  sender_id text not null check (sender_id in ('ATIS_GH', 'ATIS FEES')),
  message_template text not null,
  recipient_count integer not null check (recipient_count > 0),
  status text not null default 'submitting'
    check (status in ('submitting', 'submitted', 'partial', 'delivered', 'failed', 'unknown')),
  provider_batch_id text,
  idempotency_key uuid not null,
  created_by uuid not null references auth.users(id) on delete restrict,
  error_message text,
  created_at timestamptz not null default now(),
  submitted_at timestamptz,
  delivery_checked_at timestamptz,
  constraint sms_message_batches_idempotency_unique
    unique (school_id, created_by, idempotency_key)
);

create index if not exists sms_message_batches_school_created_idx
  on public.sms_message_batches (school_id, created_at desc);

create index if not exists sms_message_batches_provider_batch_idx
  on public.sms_message_batches (provider_batch_id)
  where provider_batch_id is not null;

create table if not exists public.sms_message_recipients (
  id uuid primary key default gen_random_uuid(),
  school_id uuid not null references public.schools(id) on delete cascade,
  batch_id uuid not null references public.sms_message_batches(id) on delete cascade,
  guardian_ids uuid[] not null default '{}'::uuid[],
  student_ids uuid[] not null default '{}'::uuid[],
  guardian_name text not null,
  student_names text not null default '',
  phone_number text not null,
  balance numeric(12,2),
  message_body text not null,
  status text not null default 'queued'
    check (status in ('queued', 'submitted', 'delivered', 'failed', 'unknown')),
  provider_destination_id text,
  provider_status_id integer,
  provider_status_label text,
  message_count integer,
  error_message text,
  created_at timestamptz not null default now(),
  submitted_at timestamptz,
  delivered_at timestamptz,
  updated_at timestamptz not null default now(),
  constraint sms_message_recipients_batch_phone_unique unique (batch_id, phone_number)
);

create index if not exists sms_message_recipients_school_batch_idx
  on public.sms_message_recipients (school_id, batch_id);

create index if not exists sms_message_recipients_status_idx
  on public.sms_message_recipients (batch_id, status);

alter table public.sms_message_batches enable row level security;
alter table public.sms_message_recipients enable row level security;

revoke all privileges on table public.sms_message_batches from public, anon, authenticated;
revoke all privileges on table public.sms_message_recipients from public, anon, authenticated;

grant select, insert, update on table public.sms_message_batches to authenticated;
grant select, insert, update on table public.sms_message_recipients to authenticated;

drop policy if exists sms_message_batches_read on public.sms_message_batches;
create policy sms_message_batches_read
on public.sms_message_batches
for select
to authenticated
using (
  school_id = (select public.current_school_id())
  and (select public.current_app_role()) in ('admin', 'supervisor', 'accountant', 'clerk')
);

drop policy if exists sms_message_batches_insert on public.sms_message_batches;
create policy sms_message_batches_insert
on public.sms_message_batches
for insert
to authenticated
with check (
  school_id = (select public.current_school_id())
  and created_by = (select auth.uid())
  and (select public.current_app_role()) in ('admin', 'supervisor', 'clerk')
);

drop policy if exists sms_message_batches_update on public.sms_message_batches;
create policy sms_message_batches_update
on public.sms_message_batches
for update
to authenticated
using (
  school_id = (select public.current_school_id())
  and (select public.current_app_role()) in ('admin', 'supervisor', 'clerk')
  and (
    (select public.current_app_role()) in ('admin', 'supervisor')
    or created_by = (select auth.uid())
  )
)
with check (
  school_id = (select public.current_school_id())
  and (select public.current_app_role()) in ('admin', 'supervisor', 'clerk')
  and (
    (select public.current_app_role()) in ('admin', 'supervisor')
    or created_by = (select auth.uid())
  )
);

drop policy if exists sms_message_recipients_read on public.sms_message_recipients;
create policy sms_message_recipients_read
on public.sms_message_recipients
for select
to authenticated
using (
  school_id = (select public.current_school_id())
  and (select public.current_app_role()) in ('admin', 'supervisor', 'clerk')
);

drop policy if exists sms_message_recipients_insert on public.sms_message_recipients;
create policy sms_message_recipients_insert
on public.sms_message_recipients
for insert
to authenticated
with check (
  school_id = (select public.current_school_id())
  and (select public.current_app_role()) in ('admin', 'supervisor', 'clerk')
  and exists (
    select 1
    from public.sms_message_batches b
    where b.id = sms_message_recipients.batch_id
      and b.school_id = sms_message_recipients.school_id
      and b.created_by = (select auth.uid())
  )
);

drop policy if exists sms_message_recipients_update on public.sms_message_recipients;
create policy sms_message_recipients_update
on public.sms_message_recipients
for update
to authenticated
using (
  school_id = (select public.current_school_id())
  and (select public.current_app_role()) in ('admin', 'supervisor', 'clerk')
  and exists (
    select 1
    from public.sms_message_batches b
    where b.id = sms_message_recipients.batch_id
      and b.school_id = sms_message_recipients.school_id
      and (
        b.created_by = (select auth.uid())
        or (select public.current_app_role()) in ('admin', 'supervisor')
      )
  )
)
with check (
  school_id = (select public.current_school_id())
  and (select public.current_app_role()) in ('admin', 'supervisor', 'clerk')
  and exists (
    select 1
    from public.sms_message_batches b
    where b.id = sms_message_recipients.batch_id
      and b.school_id = sms_message_recipients.school_id
      and (
        b.created_by = (select auth.uid())
        or (select public.current_app_role()) in ('admin', 'supervisor')
      )
  )
);
