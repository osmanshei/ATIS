create or replace function public.get_dashboard_academic_summary(p_term_id uuid)
returns table(result_rows bigint, complete_rows bigint)
language plpgsql
stable
security definer
set search_path = ''
as $function$
declare
  v_school_id uuid;
  v_role public.app_role;
begin
  select p.school_id, p.role
    into v_school_id, v_role
  from public.profiles p
  where p.user_id = auth.uid();

  if v_school_id is null
     or v_role is null
     or v_role not in ('admin'::public.app_role, 'supervisor'::public.app_role) then
    return query select 0::bigint, 0::bigint;
    return;
  end if;

  if p_term_id is null or not exists (
    select 1
    from public.terms t
    where t.id = p_term_id
      and t.school_id = v_school_id
  ) then
    return query select 0::bigint, 0::bigint;
    return;
  end if;

  return query
  with selected_setups as materialized (
    select
      a.id as setup_id,
      a.ca_weight,
      a.ca_max_mark,
      a.exam_weight,
      cs.class_id
    from public.assessment_setups a
    join public.class_subjects cs
      on cs.id = a.class_subject_id
     and cs.school_id = v_school_id
    join public.classes c
      on c.id = cs.class_id
     and c.school_id = v_school_id
    join public.subject_catalogue sub
      on sub.id = cs.subject_id
    where a.school_id = v_school_id
      and a.term_id = p_term_id
      and a.status <> 'draft'
  ),
  active_students as materialized (
    select s.id as student_id, s.class_id
    from public.students s
    where s.school_id = v_school_id
      and s.status = 'active'
      and s.class_id is not null
  ),
  setup_students as materialized (
    select
      a.setup_id,
      a.ca_weight,
      a.ca_max_mark,
      a.exam_weight,
      a.class_id,
      s.student_id
    from selected_setups a
    join active_students s on s.class_id = a.class_id
  ),
  ca_assessment_stats as (
    select
      ass.setup_id,
      count(*)::integer as assessment_count,
      count(*) filter (where ass.component = 'class_exercise')::integer as exercise_count,
      count(*) filter (where ass.component = 'homework')::integer as homework_count,
      count(*) filter (where ass.component = 'class_test')::integer as test_count,
      sum(ass.max_mark) as possible_total
    from public.ca_assessments ass
    join selected_setups a on a.setup_id = ass.setup_id
    where ass.school_id = v_school_id
      and ass.status <> 'draft'
    group by ass.setup_id
  ),
  ca_score_stats as (
    select
      ass.setup_id,
      cas.student_id,
      count(*)::integer as score_count
    from public.ca_assessments ass
    join selected_setups a on a.setup_id = ass.setup_id
    join public.ca_scores cas
      on cas.assessment_id = ass.id
     and cas.school_id = v_school_id
    where ass.school_id = v_school_id
      and ass.status <> 'draft'
    group by ass.setup_id, cas.student_id
  )
  select
    count(*)::bigint as result_rows,
    count(*) filter (
      where
        (
          ss.ca_weight = 0
          or (
            coalesce(ca.assessment_count, 0) = 13
            and coalesce(ca.exercise_count, 0) = 5
            and coalesce(ca.homework_count, 0) = 5
            and coalesce(ca.test_count, 0) = 3
            and coalesce(cs.score_count, 0) = 13
            and round(coalesce(ca.possible_total, 0::numeric), 2) = round(ss.ca_max_mark, 2)
          )
        )
        and (
          ss.exam_weight = 0
          or (
            es.id is not null
            and (
              es.is_absent
              or (es.raw_score is not null and es.oral_score is not null)
            )
          )
        )
    )::bigint as complete_rows
  from setup_students ss
  left join ca_assessment_stats ca on ca.setup_id = ss.setup_id
  left join ca_score_stats cs
    on cs.setup_id = ss.setup_id
   and cs.student_id = ss.student_id
  left join public.exam_scores es
    on es.setup_id = ss.setup_id
   and es.student_id = ss.student_id
   and es.school_id = v_school_id;
end;
$function$;

comment on function public.get_dashboard_academic_summary(uuid) is
  'Returns school-scoped academic dashboard result and completion counts for admins and supervisors without evaluating the full student_subject_results view.';

revoke all on function public.get_dashboard_academic_summary(uuid) from public;
revoke all on function public.get_dashboard_academic_summary(uuid) from anon;
grant execute on function public.get_dashboard_academic_summary(uuid) to authenticated;

notify pgrst, 'reload schema';
