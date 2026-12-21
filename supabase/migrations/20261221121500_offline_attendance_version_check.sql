-- Offline attendance optimistic concurrency and idempotency guards.
-- The wrapper serialises ATIS online and offline attendance writes for a class/date
-- and rejects a stale downloaded register instead of overwriting newer records.

-- A durable idempotency record lets the same offline operation be retried safely
-- when the server saved it but the device did not receive the response.
create table if not exists public.offline_sync_operations (
  operation_id uuid primary key,
  school_id uuid not null references public.schools(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  module text not null check (module = 'attendance'),
  operation text not null check (operation = 'save_daily_attendance'),
  payload_hash text not null,
  result jsonb not null,
  created_at timestamptz not null default pg_catalog.now()
);

alter table public.offline_sync_operations enable row level security;
revoke all on table public.offline_sync_operations from PUBLIC, anon, authenticated;
grant select, insert on table public.offline_sync_operations to authenticated;

drop policy if exists offline_sync_operations_select_own on public.offline_sync_operations;
create policy offline_sync_operations_select_own
  on public.offline_sync_operations
  for select
  to authenticated
  using (
    school_id = public.current_school_id()
    and user_id = (select auth.uid())
  );

drop policy if exists offline_sync_operations_insert_own on public.offline_sync_operations;
create policy offline_sync_operations_insert_own
  on public.offline_sync_operations
  for insert
  to authenticated
  with check (
    school_id = public.current_school_id()
    and user_id = (select auth.uid())
  );

drop function if exists public.save_daily_attendance_versioned(uuid,date,jsonb,text,timestamptz,uuid);
drop function if exists public.save_daily_attendance_versioned(uuid,date,jsonb,text,timestamptz);

create function public.save_daily_attendance_versioned(
  p_class_id uuid,
  p_attendance_date date,
  p_records jsonb,
  p_notes text default null,
  p_expected_updated_at timestamptz default null,
  p_operation_id uuid default null
)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_school uuid;
  v_session_id uuid;
  v_current_updated_at timestamptz;
  v_saved_updated_at timestamptz;
  v_existing_school uuid;
  v_existing_user uuid;
  v_existing_payload_hash text;
  v_existing_result jsonb;
  v_payload_hash text;
  v_result jsonb;
begin
  if auth.uid() is null then
    raise exception 'Not authenticated';
  end if;

  v_school := public.current_school_id();

  if v_school is null then
    raise exception 'The signed-in account has no active school';
  end if;

  if p_attendance_date is null then
    raise exception 'Attendance date is required';
  end if;

  if p_operation_id is not null then
    v_payload_hash := pg_catalog.md5(
      pg_catalog.jsonb_build_object(
        'class_id', p_class_id,
        'attendance_date', p_attendance_date,
        'records', p_records,
        'notes', p_notes,
        'expected_updated_at', p_expected_updated_at
      )::text
    );

    -- Return the stored result only for the same user, school, and exact payload.
    select o.school_id, o.user_id, o.payload_hash, o.result
    into v_existing_school, v_existing_user, v_existing_payload_hash, v_existing_result
    from public.offline_sync_operations o
    where o.operation_id = p_operation_id;

    if found then
      if v_existing_school = v_school
         and v_existing_user = auth.uid()
         and v_existing_payload_hash = v_payload_hash then
        return v_existing_result;
      end if;
      raise exception 'This offline operation identifier has already been used with different details';
    end if;
  end if;

  if not public.can_manage_attendance_class(p_class_id) then
    raise exception 'You are not assigned to this class';
  end if;

  -- All ATIS attendance saves for this school/class/date use the same lock.
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(
      v_school::text || ':' || p_class_id::text || ':' ||
      p_attendance_date::text || ':daily',
      0
    )
  );

  -- Recheck after acquiring the class/date lock to handle concurrent retries.
  if p_operation_id is not null then
    select o.school_id, o.user_id, o.payload_hash, o.result
    into v_existing_school, v_existing_user, v_existing_payload_hash, v_existing_result
    from public.offline_sync_operations o
    where o.operation_id = p_operation_id;

    if found then
      if v_existing_school = v_school
         and v_existing_user = auth.uid()
         and v_existing_payload_hash = v_payload_hash then
        return v_existing_result;
      end if;
      raise exception 'This offline operation identifier has already been used with different details';
    end if;
  end if;

  select s.id, s.updated_at
  into v_session_id, v_current_updated_at
  from public.attendance_sessions s
  where s.school_id = v_school
    and s.class_id = p_class_id
    and s.attendance_date = p_attendance_date
    and s.mode = 'daily';

  if p_expected_updated_at is null then
    if v_session_id is not null then
      raise exception 'This attendance register was created after it was downloaded. Refresh the register before saving.';
    end if;
  else
    if v_session_id is null or v_current_updated_at is distinct from p_expected_updated_at then
      raise exception 'This attendance register changed after it was downloaded. Refresh the register before saving.';
    end if;
  end if;

  v_session_id := public.save_daily_attendance(
    p_class_id,
    p_attendance_date,
    p_records,
    p_notes
  );

  select s.updated_at
  into v_saved_updated_at
  from public.attendance_sessions s
  where s.id = v_session_id;

  v_result := pg_catalog.jsonb_build_object(
    'session_id', v_session_id,
    'updated_at', v_saved_updated_at
  );

  if p_operation_id is not null then
    insert into public.offline_sync_operations (
      operation_id, school_id, user_id, module, operation, payload_hash, result
    )
    values (
      p_operation_id, v_school, auth.uid(), 'attendance',
      'save_daily_attendance', v_payload_hash, v_result
    );
  end if;

  return v_result;
end;
$$;

revoke all on function public.save_daily_attendance_versioned(uuid,date,jsonb,text,timestamptz,uuid) from PUBLIC, anon;
grant execute on function public.save_daily_attendance_versioned(uuid,date,jsonb,text,timestamptz,uuid) to authenticated;

notify pgrst, 'reload schema';
