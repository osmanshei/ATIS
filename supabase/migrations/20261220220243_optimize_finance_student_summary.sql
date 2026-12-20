create or replace view public.finance_student_summary
with (security_invoker = true)
as
with visible_students as materialized (
  select
    id,
    school_id,
    admission_number,
    first_name,
    middle_name,
    last_name,
    class_id,
    class_name,
    section
  from public.student_role_directory
  where school_id = public.current_school_id()
)
select
  fs.school_id,
  fs.student_id,
  fs.academic_year_id,
  fs.term_id,
  fs.gross_fees,
  fs.concession_percent,
  fs.concession_amount,
  fs.net_fees,
  fs.amount_paid,
  fs.outstanding_balance,
  fs.additional_adjustment,
  fs.credit_balance,
  st.admission_number,
  st.first_name,
  st.middle_name,
  st.last_name,
  st.class_id,
  st.class_name,
  st.section
from public.student_fee_summary fs
join visible_students st
  on st.id = fs.student_id
 and st.school_id = fs.school_id;

grant select on public.finance_student_summary to authenticated, service_role;
