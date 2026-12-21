-- Offline attendance optimistic concurrency guard.
-- The wrapper serialises ATIS online and offline attendance writes for a class/date
-- and rejects a stale downloaded register instead of overwriting newer records.

begin;

create or replace function public.save_daily_attendance_versioned(
  p_class_id uuid,
  p_attendance_date date,
  p_records jsonb,
  p_notes text default null,
  p_expected_updated_at timestamptz default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_school uuid;
  v_session_id uuid;
  v_current_updated_at timestamptz;
  v_saved_updated_at timestamptz;
begin
  if auth.uid() is null then
    raise exception 'Not authenticated';
  end if;

  v_school := public.current_school_id();

  if not public.can_manage_attendance_class(p_class_id) then
    raise exception 'You are not assigned to this class';
  end if;

  if p_attendance_date is null then
    raise exception 'Attendance date is required';
  end if;

  -- All ATIS attendance saves for this school/class/date use the same lock.
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(
      v_school::text || ':' || p_class_id::text || ':' ||
      p_attendance_date::text || ':daily',
      0
    )
  );

  select s.id, s.updated_at
  into v_session_id, v_current_updated_at
  from public.attendance_sessions s
  where s.school_id = v_school
    and s.class_id = p_class_id
    and s.attendance_date = p_attendance_date
    and s.mode = 'daily'
  for update;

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

  return pg_catalog.jsonb_build_object(
    'session_id', v_session_id,
    'updated_at', v_saved_updated_at
  );
end;
$$;

revoke all on function public.save_daily_attendance_versioned(uuid,date,jsonb,text,timestamptz) from PUBLIC, anon;
grant execute on function public.save_daily_attendance_versioned(uuid,date,jsonb,text,timestamptz) to authenticated;

commit;
