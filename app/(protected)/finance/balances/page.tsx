import Link from "next/link";
import { requireProfile } from "@/lib/auth";

function money(value: number | string | null | undefined) {
  return "GHS " + Number(value || 0).toFixed(2);
}

export default async function BalancesPage({
  searchParams,
}: {
  searchParams: Promise<{ term?: string; class?: string }>;
}) {
  const { supabase, profile } = await requireProfile(["admin", "supervisor", "accountant"]);
  const params = await searchParams;

  const [{ data: terms }, { data: classes }] = await Promise.all([
    supabase.from("terms").select("id,name,is_current,starts_on").eq("school_id", profile.school_id).order("starts_on"),
    supabase
      .from("classes")
      .select("id,class_name,section,grade_level")
      .eq("school_id", profile.school_id)
      .eq("is_active", true)
      .order("grade_level", { nullsFirst: true })
      .order("class_name"),
  ]);

  const termId =
    params.term ||
    terms?.find((t: any) => t.is_current)?.id ||
    terms?.[0]?.id ||
    "";
  const classId = params.class || "";

  let query = supabase
    .from("finance_student_summary")
    .select(
      "student_id,admission_number,first_name,middle_name,last_name,class_id,class_name,section,gross_fees,concession_amount,additional_adjustment,net_fees,amount_paid,outstanding_balance,credit_balance",
    )
    .eq("school_id", profile.school_id)
    .eq("term_id", termId)
    .order("class_name")
    .order("first_name");

  if (classId) query = query.eq("class_id", classId);

  const { data: rows, error: balancesError } = await query;

  let arrearsQuery = supabase
    .from("student_fee_arrears_summary")
    .select("student_id,class_id,original_arrears_amount,arrears_paid,remaining_arrears,updated_at")
    .eq("school_id", profile.school_id)
    .order("updated_at", { ascending: false });

  if (classId) arrearsQuery = arrearsQuery.eq("class_id", classId);

  const { data: arrearsRows, error: arrearsError } = await arrearsQuery;
  const arrearsStudentIds = Array.from(
    new Set((arrearsRows || []).map((r: any) => r.student_id)),
  );
  const { data: arrearsStudents } = arrearsStudentIds.length
    ? await supabase
        .from("student_role_directory")
        .select("id,admission_number,first_name,middle_name,last_name")
        .in("id", arrearsStudentIds)
    : { data: [] as any[] };

  const arrearsStudentMap = new Map((arrearsStudents || []).map((s: any) => [s.id, s]));
  const arrearsByStudentId = new Map((arrearsRows || []).map((r: any) => [r.student_id, Number(r.remaining_arrears || 0)]));
  const classMap = new Map((classes || []).map((c: any) => [c.id, c]));

  const outstanding = (rows || []).reduce(
    (sum: number, r: any) => sum + Number(r.outstanding_balance || 0),
    0,
  );
  const paid = (rows || []).reduce((sum: number, r: any) => sum + Number(r.amount_paid || 0), 0);
  const netFees = (rows || []).reduce((sum: number, r: any) => sum + Number(r.net_fees || 0), 0);
  const debtors = (rows || []).filter((r: any) => Number(r.outstanding_balance || 0) > 0).length;
  const arrearsTotal = (arrearsRows || []).reduce(
    (sum: number, r: any) => sum + Number(r.remaining_arrears || 0),
    0,
  );
  const combinedOutstanding = outstanding + arrearsTotal;

  return (
    <>
      <div className="page-head">
        <div>
          <div className="eyebrow">Finance · receivables</div>
          <h1>Student Balances</h1>
          <p>Review fees billed, payments received, concessions and outstanding balances.</p>
        </div>
        <Link className="button secondary" href={"/finance?term=" + termId}>Back to finance</Link>
      </div>

      {balancesError ? <div className="notice error">Student fee balances could not be loaded. Financial totals are hidden to avoid reporting false zero balances. Please refresh the page or try again shortly.</div> : null}
      {arrearsError ? <div className="notice error">Historical arrears could not be loaded. Previous arrears and combined balances are temporarily unavailable.</div> : null}

      <form className="form-card form-grid" method="get">
        <div className="field">
          <label>Term</label>
          <select name="term" defaultValue={termId}>
            {(terms || []).map((t: any) => <option key={t.id} value={t.id}>{t.name}{t.is_current ? " · Current" : ""}</option>)}
          </select>
        </div>
        <div className="field">
          <label>Class</label>
          <select name="class" defaultValue={classId}>
            <option value="">All classes</option>
            {(classes || []).map((c: any) => (
              <option key={c.id} value={c.id}>{c.class_name}{c.section ? " / " + c.section : ""}</option>
            ))}
          </select>
        </div>
        <button className="button" type="submit">Apply filters</button>
      </form>

      <div className="teacher-summary-grid">
        <div className="metric-card">
          <span className="metric-kicker">Net fees</span>
          <strong>{balancesError ? "Unavailable" : money(netFees)}</strong>
          <small>After concessions and adjustments</small>
        </div>
        <div className="metric-card">
          <span className="metric-kicker">Applied to current-term fees</span>
          <strong>{balancesError ? "Unavailable" : money(paid)}</strong>
          <small>Payments allocated to current-term charges</small>
        </div>
        <div className="metric-card">
          <span className="metric-kicker">Current-term outstanding</span>
          <strong>{balancesError ? "Unavailable" : money(outstanding)}</strong>
          <small>{balancesError ? "Student balance count unavailable" : debtors + " students with balances"}</small>
        </div>
        <div className="metric-card">
          <span className="metric-kicker">Previous arrears remaining</span>
          <strong>{arrearsError ? "Unavailable" : money(arrearsTotal)}</strong>
          <small>{arrearsError ? "Opening arrears count unavailable" : (arrearsRows?.length || 0) + " imported opening balances"}</small>
        </div>
        <div className="metric-card">
          <span className="metric-kicker">Combined outstanding</span>
          <strong>{balancesError || arrearsError ? "Unavailable" : money(combinedOutstanding)}</strong>
          <small>Current term plus previous arrears</small>
        </div>
      </div>

      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Student</th><th>Class</th><th>Gross</th><th>Concession</th>
              <th>Other Adj.</th><th>Net Fees</th><th>Paid</th><th>Current-term balance</th>
              <th>Previous arrears</th><th>Combined due</th><th>Credit</th><th></th>
            </tr>
          </thead>
          <tbody>
            {(rows || []).map((r: any) => {
              const name = [r.first_name, r.middle_name, r.last_name].filter(Boolean).join(" ");
              const previousArrears = arrearsError ? null : (arrearsByStudentId.get(r.student_id) || 0);
              const currentTermBalance = Number(r.outstanding_balance || 0);
              const combinedDue = previousArrears === null ? null : currentTermBalance + previousArrears;
              return (
                <tr key={r.student_id}>
                  <td><strong>{name}</strong><br /><span className="muted">{r.admission_number || ""}</span></td>
                  <td>{r.class_name}{r.section ? " / " + r.section : ""}</td>
                  <td>{money(r.gross_fees)}</td>
                  <td>{money(r.concession_amount)}</td>
                  <td>{money(r.additional_adjustment)}</td>
                  <td><strong>{money(r.net_fees)}</strong></td>
                  <td>{money(r.amount_paid)}</td>
                  <td><strong className={currentTermBalance > 0 ? "finance-due" : ""}>{money(currentTermBalance)}</strong></td>
                  <td>{previousArrears === null ? "Unavailable" : previousArrears > 0 ? <strong className="finance-due">{money(previousArrears)}</strong> : "—"}</td>
                  <td>{combinedDue === null ? "Unavailable" : <strong className={combinedDue > 0 ? "finance-due" : ""}>{money(combinedDue)}</strong>}</td>
                  <td>{Number(r.credit_balance || 0) > 0 ? money(r.credit_balance) : "—"}</td>
                  <td>
                    <Link className="button secondary compact" href={"/finance/student/" + r.student_id + "?term=" + termId}>
                      Statement
                    </Link>
                  </td>
                </tr>
              );
            })}
            {balancesError ? (
              <tr><td colSpan={12} className="muted">Student fee balances could not be loaded. Please refresh the page.</td></tr>
            ) : !rows?.length ? (
              <tr><td colSpan={12} className="muted">No student fee balances are available for this term. Check that fee items have been applied to active students.</td></tr>
            ) : null}
          </tbody>
        </table>
      </div>

      <section className="panel-section">
        <div className="section-heading">
          <div>
            <div className="eyebrow">Opening balances</div>
            <h2>Previous fee arrears</h2>
            <p className="muted">
              Imported opening balances remain separate from current-term charges. General payments clear previous arrears first; a payment assigned to a specific fee item remains on that current-term item.
            </p>
          </div>
        </div>
        <div className="table-wrap">
          <table>
            <thead>
              <tr><th>Student</th><th>Class at import</th><th>Opening arrears</th><th>Applied to arrears</th><th>Remaining arrears</th><th>Last updated</th><th></th></tr>
            </thead>
            <tbody>
              {(arrearsRows || []).map((r: any) => {
                const student = arrearsStudentMap.get(r.student_id) as any;
                const cls = classMap.get(r.class_id) as any;
                const name = student
                  ? [student.first_name, student.middle_name, student.last_name].filter(Boolean).join(" ")
                  : "Student record unavailable";
                return (
                  <tr key={r.student_id}>
                    <td>
                      <strong>{name}</strong><br />
                      <span className="muted">{student?.admission_number || ""}</span>
                    </td>
                    <td>{cls?.class_name || "—"}{cls?.section ? " / " + cls.section : ""}</td>
                    <td>{money(r.original_arrears_amount)}</td>
                    <td>{money(r.arrears_paid)}</td>
                    <td><strong className={Number(r.remaining_arrears || 0) > 0 ? "finance-due" : ""}>{money(r.remaining_arrears)}</strong></td>
                    <td>{r.updated_at ? new Date(r.updated_at).toLocaleDateString("en-GH") : "—"}</td>
                    <td><Link className="button secondary compact" href={"/finance/student/" + r.student_id + "?term=" + termId}>Statement</Link></td>
                  </tr>
                );
              })}
              {arrearsError ? (
                <tr><td colSpan={7} className="muted">Historical arrears could not be loaded.</td></tr>
              ) : !arrearsRows?.length ? (
                <tr><td colSpan={7} className="muted">No historical arrears have been imported yet.</td></tr>
              ) : null}
            </tbody>
          </table>
        </div>
      </section>
    </>
  );
}
