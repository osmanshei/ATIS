-- Preserve the employer SSNIT gross-up when manual payroll adjustments are saved.
-- Employer SSNIT is included in gross pay and offset by the matching employee
-- SSNIT deduction. It must therefore remain in allowances after an adjustment.

begin;

create or replace function public.save_payroll_item(
  p_item_id uuid,
  p_allowances numeric,
  p_deductions numeric,
  p_allowance_details jsonb default '[]'::jsonb,
  p_deduction_details jsonb default '[]'::jsonb,
  p_remarks text default null
)
returns void
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_school uuid;
  v_status text;
  v_auto_allow numeric;
  v_employer_ssnit numeric;
  v_ssnit numeric;
  v_loan numeric;
  v_base numeric;
  v_other_allowances numeric;
  v_other_deductions numeric;
  v_gross numeric;
  v_total_deductions numeric;
begin
  if not public.is_payroll_finance_user() then
    raise exception 'Payroll access is required';
  end if;

  v_school := public.current_school_id();
  v_other_allowances := coalesce(p_allowances, 0);
  v_other_deductions := coalesce(p_deductions, 0);

  if v_other_allowances < 0 or v_other_deductions < 0 then
    raise exception 'Allowances and deductions cannot be negative';
  end if;

  select
    pr.status,
    pi.automatic_allowances,
    pi.employer_ssnit_contribution,
    pi.ssnit_deduction,
    pi.loan_deduction,
    pi.base_salary
  into
    v_status,
    v_auto_allow,
    v_employer_ssnit,
    v_ssnit,
    v_loan,
    v_base
  from public.payroll_items pi
  join public.payroll_runs pr on pr.id = pi.payroll_run_id
  where pi.id = p_item_id
    and pi.school_id = v_school
  for update of pi;

  if v_status is null then
    raise exception 'Payroll item not found';
  end if;
  if v_status <> 'draft' then
    raise exception 'Only Draft payroll can be edited';
  end if;

  -- The original payroll generation adds the employer contribution to gross.
  -- Keep that amount when replacing the manual adjustment values.
  v_gross :=
    coalesce(v_base, 0)
    + coalesce(v_auto_allow, 0)
    + coalesce(v_employer_ssnit, 0)
    + v_other_allowances;

  v_total_deductions :=
    coalesce(v_ssnit, 0)
    + coalesce(v_loan, 0)
    + v_other_deductions;

  if v_total_deductions > v_gross then
    raise exception 'Deductions cannot exceed gross pay';
  end if;

  update public.payroll_items
  set
    other_allowances = v_other_allowances,
    other_deductions = v_other_deductions,
    allowances =
      coalesce(v_auto_allow, 0)
      + coalesce(v_employer_ssnit, 0)
      + v_other_allowances,
    deductions =
      coalesce(v_ssnit, 0)
      + coalesce(v_loan, 0)
      + v_other_deductions,
    allowance_details =
      pg_catalog.jsonb_path_query_array(
        coalesce(public.payroll_items.allowance_details, '[]'::jsonb),
        '$[*] ? (@.type != "manual")'
      ) || coalesce(p_allowance_details, '[]'::jsonb),
    deduction_details =
      pg_catalog.jsonb_path_query_array(
        coalesce(public.payroll_items.deduction_details, '[]'::jsonb),
        '$[*] ? (@.type != "manual")'
      ) || coalesce(p_deduction_details, '[]'::jsonb),
    remarks = nullif(pg_catalog.btrim(coalesce(p_remarks, '')), ''),
    updated_at = pg_catalog.now()
  where id = p_item_id
    and school_id = v_school;
end;
$function$;

-- Keep this finance operation unavailable to anonymous/public callers.
revoke all on function public.save_payroll_item(uuid, numeric, numeric, jsonb, jsonb, text) from public;
revoke all on function public.save_payroll_item(uuid, numeric, numeric, jsonb, jsonb, text) from anon;
grant execute on function public.save_payroll_item(uuid, numeric, numeric, jsonb, jsonb, text) to authenticated, service_role;

commit;
