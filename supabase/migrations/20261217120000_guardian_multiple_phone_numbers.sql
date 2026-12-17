-- Store guardian mobile numbers separately so each number can be selected as an SMS destination.
-- The migration preserves the original imported phone fields before normalising only
-- confidently identifiable Ghana mobile-number groups.

begin;

do $$
begin
  if not exists (
    select 1
    from pg_constraint
    where conrelid = 'public.guardians'::regclass
      and conname = 'guardians_school_id_id_unique'
  ) then
    alter table public.guardians
      add constraint guardians_school_id_id_unique unique (school_id, id);
  end if;
end;
$$;

create table if not exists public.guardian_phone_numbers (
  id uuid primary key default gen_random_uuid(),
  school_id uuid not null,
  guardian_id uuid not null,
  phone_number text not null
    check (phone_number ~ '^233[25][0-9]{8}$'),
  label text not null default 'Mobile',
  is_primary boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint guardian_phone_numbers_guardian_phone_unique
    unique (guardian_id, phone_number),
  constraint guardian_phone_numbers_guardian_school_fk
    foreign key (school_id, guardian_id)
    references public.guardians (school_id, id)
    on delete cascade
);

create index if not exists guardian_phone_numbers_school_guardian_idx
  on public.guardian_phone_numbers (school_id, guardian_id);

create unique index if not exists guardian_phone_numbers_one_primary_idx
  on public.guardian_phone_numbers (guardian_id)
  where is_primary;

alter table public.guardian_phone_numbers enable row level security;

revoke all privileges on table public.guardian_phone_numbers from public, anon, authenticated;
grant select, insert, update, delete on table public.guardian_phone_numbers to authenticated;
grant select, insert, update, delete on table public.guardian_phone_numbers to service_role;

drop policy if exists guardian_phone_numbers_read on public.guardian_phone_numbers;
create policy guardian_phone_numbers_read
on public.guardian_phone_numbers
for select
to authenticated
using (
  school_id = (select public.current_school_id())
  and (select public.current_app_role()) in ('admin', 'supervisor', 'clerk')
);

drop policy if exists guardian_phone_numbers_insert on public.guardian_phone_numbers;
create policy guardian_phone_numbers_insert
on public.guardian_phone_numbers
for insert
to authenticated
with check (
  school_id = (select public.current_school_id())
  and (select public.current_app_role()) in ('admin', 'supervisor')
);

drop policy if exists guardian_phone_numbers_update on public.guardian_phone_numbers;
create policy guardian_phone_numbers_update
on public.guardian_phone_numbers
for update
to authenticated
using (
  school_id = (select public.current_school_id())
  and (select public.current_app_role()) in ('admin', 'supervisor')
)
with check (
  school_id = (select public.current_school_id())
  and (select public.current_app_role()) in ('admin', 'supervisor')
);

drop policy if exists guardian_phone_numbers_delete on public.guardian_phone_numbers;
create policy guardian_phone_numbers_delete
on public.guardian_phone_numbers
for delete
to authenticated
using (
  school_id = (select public.current_school_id())
  and (select public.current_app_role()) in ('admin', 'supervisor')
);

create or replace function public.normalize_ghana_phone(p_value text)
returns text
language sql
immutable
parallel safe
set search_path = public, pg_temp
as $$
  select case
    when length(digits) = 12
      and left(digits, 3) = '233'
      and substring(digits from 4 for 1) in ('2', '5')
      then digits
    when length(digits) = 10
      and left(digits, 2) in ('02', '05')
      then '233' || substring(digits from 2)
    when length(digits) = 9
      and left(digits, 1) in ('2', '5')
      then '233' || digits
    else null
  end
  from (
    select regexp_replace(coalesce(p_value, ''), '[^0-9]', '', 'g') as digits
  ) normalized;
$$;

revoke all on function public.normalize_ghana_phone(text) from public, anon;
grant execute on function public.normalize_ghana_phone(text) to authenticated, service_role;

-- Capture every original mobile/WhatsApp value before changing any imported data.
update public.guardians g
set legacy_payload = jsonb_set(
  coalesce(g.legacy_payload, '{}'::jsonb),
  '{contact_phone_migration}',
  jsonb_build_object(
    'original_mobile', g.mobile,
    'original_whatsapp_number', g.whatsapp_number,
    'review_required',
      not (
        regexp_replace(coalesce(g.mobile, ''), '[^0-9]', '', 'g')
        ~ '^(0[25][0-9]{8}){1,3}$'
      ),
    'review_reason',
      case
        when regexp_replace(coalesce(g.mobile, ''), '[^0-9]', '', 'g')
             ~ '^(0[25][0-9]{8}){1,3}$'
          then null
        else 'mobile_value_not_safely_splittable'
      end,
    'captured_at', now()
  ),
  true
)
where not (coalesce(g.legacy_payload, '{}'::jsonb) ? 'contact_phone_migration');

-- Split only 10-, 20-, and 30-digit values where every 10-digit segment is a
-- valid Ghana mobile number. Ambiguous values are deliberately left untouched.
with source as (
  select
    g.id,
    g.school_id,
    regexp_replace(coalesce(g.mobile, ''), '[^0-9]', '', 'g') as digits
  from public.guardians g
),
safe_values as (
  select id, school_id, digits
  from source
  where length(digits) in (10, 20, 30)
    and digits ~ '^(0[25][0-9]{8}){1,3}$'
),
chunks as (
  select
    s.id as guardian_id,
    s.school_id,
    n.position,
    substring(s.digits from ((n.position - 1) * 10 + 1) for 10) as local_number
  from safe_values s
  cross join lateral generate_series(1, length(s.digits) / 10) as n(position)
),
deduplicated as (
  select distinct on (guardian_id, '233' || substring(local_number from 2))
    guardian_id,
    school_id,
    position,
    local_number,
    '233' || substring(local_number from 2) as phone_number
  from chunks
  order by guardian_id, '233' || substring(local_number from 2), position
)
insert into public.guardian_phone_numbers (
  school_id, guardian_id, phone_number, label, is_primary
)
select
  school_id,
  guardian_id,
  phone_number,
  case when position = 1 then 'Primary' else 'Alternative ' || (position - 1)::text end,
  position = 1
from deduplicated
on conflict (guardian_id, phone_number) do update
set label = excluded.label,
    is_primary = excluded.is_primary,
    updated_at = now();

-- Keep guardians.mobile as the primary local-format number for existing parts
-- of ATIS that still read the legacy field. Normalise WhatsApp only when it
-- contained exactly the same original value; distinct WhatsApp contacts remain.
with safe_values as (
  select
    g.id,
    regexp_replace(coalesce(g.mobile, ''), '[^0-9]', '', 'g') as digits,
    substring(regexp_replace(coalesce(g.mobile, ''), '[^0-9]', '', 'g') from 1 for 10) as primary_local
  from public.guardians g
  where length(regexp_replace(coalesce(g.mobile, ''), '[^0-9]', '', 'g')) in (10, 20, 30)
    and regexp_replace(coalesce(g.mobile, ''), '[^0-9]', '', 'g') ~ '^(0[25][0-9]{8}){1,3}$'
)
update public.guardians g
set mobile = s.primary_local,
    whatsapp_number = case
      when regexp_replace(coalesce(g.whatsapp_number, ''), '[^0-9]', '', 'g') = s.digits
        then s.primary_local
      else g.whatsapp_number
    end,
    updated_at = now()
from safe_values s
where g.id = s.id;

create or replace function public.replace_guardian_phone_numbers(
  p_school_id uuid,
  p_guardian_id uuid,
  p_phone_numbers jsonb
)
returns void
language plpgsql
security invoker
set search_path = public, pg_temp
as $$
declare
  v_count integer;
  v_primary_count integer;
begin
  if jsonb_typeof(coalesce(p_phone_numbers, '[]'::jsonb)) <> 'array' then
    raise exception 'Phone numbers must be supplied as a JSON array';
  end if;

  if not exists (
    select 1
    from public.guardians g
    where g.id = p_guardian_id
      and g.school_id = p_school_id
  ) then
    raise exception 'Guardian record not found for this school';
  end if;

  v_count := jsonb_array_length(coalesce(p_phone_numbers, '[]'::jsonb));
  select count(*)
  into v_primary_count
  from jsonb_array_elements(coalesce(p_phone_numbers, '[]'::jsonb)) as phone(item)
  where coalesce((phone.item ->> 'is_primary')::boolean, false);

  if v_count > 0 and v_primary_count <> 1 then
    raise exception 'Exactly one phone number must be marked as primary';
  end if;

  delete from public.guardian_phone_numbers
  where school_id = p_school_id
    and guardian_id = p_guardian_id;

  insert into public.guardian_phone_numbers (
    school_id, guardian_id, phone_number, label, is_primary
  )
  select
    p_school_id,
    p_guardian_id,
    phone.item ->> 'phone_number',
    coalesce(nullif(phone.item ->> 'label', ''), 'Mobile'),
    coalesce((phone.item ->> 'is_primary')::boolean, false)
  from jsonb_array_elements(coalesce(p_phone_numbers, '[]'::jsonb)) as phone(item);
end;
$$;

revoke all on function public.replace_guardian_phone_numbers(uuid, uuid, jsonb) from public, anon, authenticated;
grant execute on function public.replace_guardian_phone_numbers(uuid, uuid, jsonb) to service_role;

-- Keep the related phone-number table in sync with guardian records created or
-- updated by admissions and bulk onboarding, as well as direct guardian edits.
create or replace function public.sync_guardian_phone_numbers_from_mobile()
returns trigger
language plpgsql
security invoker
set search_path = public, pg_temp
as $$
declare
  v_raw_digits text;
  v_digits text;
  v_count integer;
  v_primary_local text;
  v_phone text;
  v_label text;
  v_seen text[] := array[]::text[];
  i integer;
begin
  if pg_trigger_depth() > 1 then
    return new;
  end if;

  if tg_op = 'UPDATE' and new.mobile is not distinct from old.mobile then
    return new;
  end if;

  v_raw_digits := regexp_replace(coalesce(new.mobile, ''), '[^0-9]', '', 'g');

  if v_raw_digits ~ '^(0[25][0-9]{8}){1,3}$' then
    v_count := length(v_raw_digits) / 10;
    v_digits := v_raw_digits;
    v_primary_local := substring(v_digits from 1 for 10);
  elsif public.normalize_ghana_phone(new.mobile) is not null then
    v_count := 1;
    v_phone := public.normalize_ghana_phone(new.mobile);
    v_primary_local := '0' || substring(v_phone from 4);
    v_digits := v_primary_local;
  else
    return new;
  end if;

  update public.guardians g
  set mobile = v_primary_local,
      whatsapp_number = case
        when regexp_replace(coalesce(g.whatsapp_number, ''), '[^0-9]', '', 'g') = v_raw_digits
          then v_primary_local
        else g.whatsapp_number
      end,
      legacy_payload = case
        when coalesce(g.legacy_payload, '{}'::jsonb) ? 'contact_phone_migration'
          then g.legacy_payload
        else jsonb_set(
          coalesce(g.legacy_payload, '{}'::jsonb),
          '{contact_phone_migration}',
          jsonb_build_object(
            'original_mobile', new.mobile,
            'original_whatsapp_number', new.whatsapp_number,
            'review_required', false,
            'captured_at', now()
          ),
          true
        )
      end,
      updated_at = now()
  where g.id = new.id;

  update public.guardian_phone_numbers
  set is_primary = false,
      label = case when is_primary then 'Alternative' else label end,
      updated_at = now()
  where school_id = new.school_id
    and guardian_id = new.id
    and is_primary;

  for i in 1..v_count loop
    if length(v_digits) = v_count * 10 then
      v_phone := '233' || substring(v_digits from ((i - 1) * 10 + 2) for 9);
    else
      v_phone := public.normalize_ghana_phone(v_primary_local);
    end if;

    if v_phone is not null and not (v_phone = any(v_seen)) then
      v_label := case when i = 1 then 'Primary' else 'Alternative ' || (i - 1)::text end;

      insert into public.guardian_phone_numbers (
        school_id, guardian_id, phone_number, label, is_primary
      )
      values (
        new.school_id, new.id, v_phone, v_label, i = 1
      )
      on conflict (guardian_id, phone_number) do update
      set label = excluded.label,
          is_primary = excluded.is_primary,
          updated_at = now();

      v_seen := array_append(v_seen, v_phone);
    end if;
  end loop;

  return new;
end;
$$;

revoke all on function public.sync_guardian_phone_numbers_from_mobile() from public, anon;
grant execute on function public.sync_guardian_phone_numbers_from_mobile() to authenticated, service_role;

drop trigger if exists guardians_sync_phone_numbers on public.guardians;
create trigger guardians_sync_phone_numbers
after insert or update of mobile on public.guardians
for each row
execute function public.sync_guardian_phone_numbers_from_mobile();

commit;
