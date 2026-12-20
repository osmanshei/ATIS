import Link from "next/link";
import { requireProfile } from "@/lib/auth";

function money(value: number | string | null | undefined) {
  return "GHS " + Number(value || 0).toLocaleString("en-GH", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

function ghanaDate() {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Africa/Accra",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date());
  const part = (type: string) => parts.find((item) => item.type === type)?.value || "";
  return part("year") + "-" + part("month") + "-" + part("day");
}

function dateLabel(value: string | null | undefined) {
  if (!value) return "—";
  return new Date(value.slice(0, 10) + "T00:00:00Z").toLocaleDateString("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  });
}

function dateTimeLabel(value: string | null | undefined) {
  if (!value) return "—";
  return new Date(value).toLocaleString("en-GB", {
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "Africa/Accra",
  });
}

function monthLabel(value: string | null | undefined) {
  if (!value) return "No payroll run";
  return new Date(value.slice(0, 10) + "T00:00:00Z").toLocaleDateString("en-GB", {
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  });
}

function total(rows: any[], key: string) {
  return (rows || []).reduce((sum, row) => sum + Number(row[key] || 0), 0);
}

async function loadFinanceOverview(supabase: any, schoolId: string, termId: string, today: string) {
  const [
    balancesResult,
    arrearsResult,
    feeItemsResult,
    paymentsResult,
    todayPaymentsResult,
    payrollResult,
    feedingResult,
  ] = await Promise.all([
    supabase
      .from("finance_student_summary")
      .select("student_id,net_fees,amount_paid,outstanding_balance,credit_balance")
      .eq("school_id", schoolId)
      .eq("term_id", termId),
    supabase
      .from("student_fee_arrears_summary")
      .select("student_id,remaining_arrears")
      .eq("school_id", schoolId)
      .gt("remaining_arrears", 0),
    supabase
      .from("fee_items")
      .select("id", { count: "exact", head: true })
      .eq("school_id", schoolId)
      .eq("term_id", termId)
      .eq("is_active", true),
    supabase
      .from("fee_payment_summary")
      .select("id,student_id,first_name,middle_name,last_name,class_name,section,amount,payment_date,receipt_no,payment_method,is_reversed")
      .eq("school_id", schoolId)
      .eq("term_id", termId)
      .order("payment_date", { ascending: false })
      .limit(6),
    supabase
      .from("fee_payment_summary")
      .select("id,amount,is_reversed")
      .eq("school_id", schoolId)
      .eq("payment_date", today),
    supabase
      .from("payroll_run_summary")
      .select("id,run_no,payroll_month,status,staff_count,net_total,pay_date")
      .order("payroll_month", { ascending: false })
      .eq("school_id", schoolId)
      .order("created_at", { ascending: false })
      .limit(1),
    supabase
      .from("feeding_wallet_entries")
      .select("entry_type,amount")
      .eq("school_id", schoolId)
      .eq("term_id", termId),
  ]);

  return {
    balances: balancesResult.data || [],
    arrears: arrearsResult.data || [],
    balancesError: Boolean(balancesResult.error),
    arrearsError: Boolean(arrearsResult.error),
    feeItemCount: feeItemsResult.count || 0,
    recentPayments: paymentsResult.data || [],
    todayPayments: todayPaymentsResult.data || [],
    todayPaymentsError: Boolean(todayPaymentsResult.error),
    latestPayroll: payrollResult.data?.[0] || null,
    feedingEntries: feedingResult.data || [],
    hasError: Boolean(
      balancesResult.error ||
      arrearsResult.error ||
      feeItemsResult.error ||
      paymentsResult.error ||
      todayPaymentsResult.error ||
      payrollResult.error ||
      feedingResult.error
    ),
  };
}

function financeTotals(data: Awaited<ReturnType<typeof loadFinanceOverview>>) {
  return {
    billed: total(data.balances, "net_fees"),
    paid: total(data.balances, "amount_paid"),
    outstanding: total(data.balances, "outstanding_balance"),
    credits: total(data.balances, "credit_balance"),
    arrears: total(data.arrears, "remaining_arrears"),
    studentsWithArrears: data.arrears.length,
    todayCollection: data.todayPaymentsError
      ? null
      : total(data.todayPayments.filter((row: any) => !row.is_reversed), "amount"),
    todayPaymentCount: data.todayPaymentsError
      ? null
      : data.todayPayments.filter((row: any) => !row.is_reversed).length,
    feedingPaid: data.feedingEntries
      .filter((row: any) => row.entry_type === "payment")
      .reduce((sum: number, row: any) => sum + Number(row.amount || 0), 0),
    feedingCharges: Math.abs(
      data.feedingEntries
        .filter((row: any) => row.entry_type === "charge")
        .reduce((sum: number, row: any) => sum + Number(row.amount || 0), 0),
    ),
    feedingBalance: total(data.feedingEntries, "amount"),
  };
}

function TermSwitcher({
  terms,
  selectedTermId,
}: {
  terms: any[];
  selectedTermId: string;
}) {
  return (
    <form className="term-switcher dashboard-term-switcher" method="get">
      <label htmlFor="dashboard-term">Academic term</label>
      <select id="dashboard-term" name="term" defaultValue={selectedTermId}>
        {terms.map((term) => (
          <option key={term.id} value={term.id}>
            {term.academic_year_name ? term.academic_year_name + " · " : ""}
            {term.name}{term.is_current ? " · Current" : ""}
          </option>
        ))}
      </select>
      <button className="button secondary compact" type="submit">View summary</button>
    </form>
  );
}

function RecentPayments({ rows }: { rows: any[] }) {
  return (
    <div className="dashboard-record-list">
      {rows.map((payment) => {
        const name = [payment.first_name, payment.middle_name, payment.last_name]
          .filter(Boolean)
          .join(" ");
        return (
          <div className="dashboard-record" key={payment.id}>
            <div className="dashboard-record-copy">
              <strong>{name || "Student payment"}</strong>
              <small>
                {payment.class_name || "Class not set"}
                {payment.section ? " / " + payment.section : ""}
                {" · "}{dateLabel(payment.payment_date)}
                {" · "}{payment.receipt_no || "No receipt"}
              </small>
              {payment.is_reversed ? <span className="tag gray">Reversed</span> : null}
            </div>
            <strong className="dashboard-record-amount">{money(payment.amount)}</strong>
          </div>
        );
      })}
      {!rows.length ? <p className="muted">No fee payments recorded for this term.</p> : null}
    </div>
  );
}

function RecentActivity({ rows }: { rows: any[] }) {
  return (
    <div className="dashboard-record-list">
      {rows.map((item) => (
        <div className="dashboard-record" key={item.id}>
          <div className="dashboard-record-copy">
            <strong>{item.action}</strong>
            <small>{item.entity_type ? item.entity_type.replace(/_/g, " ") : "School record"}</small>
          </div>
          <small className="dashboard-record-date">{dateTimeLabel(item.created_at)}</small>
        </div>
      ))}
      {!rows.length ? <p className="muted">No recent activity has been recorded.</p> : null}
    </div>
  );
}

export default async function DashboardPage({
  searchParams,
}: {
  searchParams: Promise<{ denied?: string; term?: string }>;
}) {
  const { supabase, profile } = await requireProfile();
  const params = await searchParams;
  const today = ghanaDate();

  const [{ data: school }, { data: years }, { data: rawTerms }] = await Promise.all([
    supabase
      .from("schools")
      .select("name,short_name,address,city,region,phone,email,timezone,currency_code")
      .eq("id", profile.school_id)
      .maybeSingle(),
    supabase
      .from("academic_years")
      .select("id,name,starts_on,ends_on,is_current")
      .eq("school_id", profile.school_id)
      .order("starts_on", { ascending: false }),
    supabase
      .from("terms")
      .select("id,name,is_current,starts_on,ends_on,academic_year_id")
      .eq("school_id", profile.school_id)
      .order("starts_on", { ascending: true }),
  ]);

  const academicYears = years || [];
  const terms = (rawTerms || []).map((term: any) => ({
    ...term,
    academic_year_name: academicYears.find((year: any) => year.id === term.academic_year_id)?.name || "",
  }));
  const currentTerm = terms.find((term: any) => term.is_current) || terms[terms.length - 1];
  const selectedTerm =
    terms.find((term: any) => term.id === params.term) || currentTerm || terms[0];
  const termId = selectedTerm?.id || "";
  const selectedYear =
    academicYears.find((year: any) => year.id === selectedTerm?.academic_year_id) ||
    academicYears.find((year: any) => year.is_current);
  const nextTerm = terms
    .filter((term: any) => term.starts_on && term.starts_on > today)
    .sort((a: any, b: any) => a.starts_on.localeCompare(b.starts_on))[0];
  const periodLabel = [
    selectedYear?.name || "Academic year not set",
    selectedTerm?.name || "No term selected",
  ].join(" · ");
  const firstName = profile.full_name.trim().split(/\s+/)[0] || "there";

  if (profile.role === "teacher") {
    const { data: assignments } = await supabase
      .from("teacher_assignment_summary")
      .select("id,school_id,class_id,class_name,section,subject_name,subject_code,is_class_teacher,periods_per_week")
      .eq("school_id", profile.school_id)
      .order("class_name")
      .order("subject_name");

    const rows = (assignments || []) as any[];
    const classCount = new Set(rows.map((row) => row.class_id || row.class_name + "|" + (row.section || ""))).size;
    const subjectCount = new Set(rows.map((row) => row.subject_code || row.subject_name)).size;
    const periods = rows.reduce((sum, row) => sum + Number(row.periods_per_week || 0), 0);
    const classIds = [...new Set(rows.map((row) => row.class_id).filter(Boolean))];
    const { data: attendanceRows } = classIds.length
      ? await supabase
          .from("attendance_session_summary")
          .select("id,class_id,total_count,present_count,late_count,absent_count")
          .eq("school_id", profile.school_id)
          .eq("attendance_date", today)
          .in("class_id", classIds)
      : { data: [] as any[] };
    const marked = attendanceRows || [];
    const present = total(marked, "present_count") + total(marked, "late_count");

    return (
      <>
        <section className="welcome-hero">
          <div>
            <div className="eyebrow">Teacher workspace · {periodLabel}</div>
            <h1>Welcome back, {firstName}.</h1>
            <p>Your dashboard shows only the classes and subjects assigned to you.</p>
          </div>
          <div className="hero-actions">
            <Link className="button hero-button" href="/attendance">Take Attendance</Link>
            <Link className="button secondary hero-secondary" href="/assessments">Enter Scores</Link>
            <Link className="button secondary hero-secondary" href="/teacher-assignments">My Teaching</Link>
            <Link className="button secondary hero-secondary" href="/timetable">My Timetable</Link>
          </div>
        </section>
        {params.denied ? <div className="notice">That area is not available to your teacher account.</div> : null}
        <div className="teacher-summary-grid">
          <div className="metric-card"><span className="metric-kicker">My classes</span><strong>{classCount}</strong><small>Classes assigned to your teaching load</small></div>
          <div className="metric-card"><span className="metric-kicker">My subjects</span><strong>{subjectCount}</strong><small>Distinct subjects assigned to you</small></div>
          <div className="metric-card"><span className="metric-kicker">Periods / week</span><strong>{periods || "—"}</strong><small>Total configured teaching periods</small></div>
        </div>
        <div className="dashboard-content-grid">
          <section className="panel-section dashboard-panel">
            <div className="section-heading"><div><div className="eyebrow">Today</div><h2>Attendance progress</h2></div><Link className="text-link" href="/attendance">Open attendance →</Link></div>
            <div className="dashboard-mini-grid">
              <div className="dashboard-mini-stat"><span>Registers marked</span><strong>{marked.length || "—"}</strong></div>
              <div className="dashboard-mini-stat"><span>Students present / late</span><strong>{marked.length ? present : "—"}</strong></div>
            </div>
            <p className="dashboard-muted-note">{marked.length ? "Based on the registers for your assigned classes today." : "No attendance register has been recorded for your assigned classes today."}</p>
          </section>
          <section className="panel-section dashboard-panel">
            <div className="section-heading"><div><div className="eyebrow">Teaching load</div><h2>My current assignments</h2></div><Link className="text-link" href="/teacher-assignments">See all →</Link></div>
            <div className="dashboard-record-list">
              {rows.slice(0, 7).map((row) => (
                <div className="dashboard-record" key={row.id}>
                  <div className="dashboard-record-copy">
                    <strong>{row.class_name}{row.section ? " / " + row.section : ""} · {row.subject_name}</strong>
                    <small>{row.subject_code || "Subject"} · {row.periods_per_week ? row.periods_per_week + " periods/week" : "Periods not set"}</small>
                  </div>
                  {row.is_class_teacher ? <span className="tag">Class teacher</span> : null}
                </div>
              ))}
              {!rows.length ? <p className="muted">Management has not linked any class-subject assignments to your account.</p> : null}
            </div>
          </section>
        </div>
      </>
    );
  }

  if (profile.role === "student" || profile.role === "parent") {
    return (
      <>
        <section className="welcome-hero portal-hero">
          <div>
            <div className="eyebrow">{profile.role === "parent" ? "Parent portal" : "Student portal"} · {periodLabel}</div>
            <h1>Welcome, {firstName}.</h1>
            <p>
              {profile.role === "parent"
                ? "View your linked child or children, published results, attendance and school-fee account."
                : "View your published results, attendance and school-fee account."}
            </p>
          </div>
          <div className="hero-actions">
            <Link className="button hero-button" href="/portal">Open My Portal</Link>
            <Link className="button secondary hero-secondary" href="/account">My Account</Link>
          </div>
        </section>
        {params.denied ? <div className="notice">That area is not available to your portal account.</div> : null}
        <div className="grid-2">
          <Link className="card dashboard-link-card" href="/portal">
            <div className="eyebrow">School information</div>
            <h2 className="section-title">Results, attendance & fees</h2>
            <p className="muted">One secure view of the student information available to this account.</p>
          </Link>
          <Link className="card dashboard-link-card" href="/account">
            <div className="eyebrow">Security</div>
            <h2 className="section-title">Account & password</h2>
            <p className="muted">Review your login details and change your password.</p>
          </Link>
        </div>
      </>
    );
  }

  if (profile.role === "staff") {
    return (
      <>
        <section className="welcome-hero">
          <div>
            <div className="eyebrow">Staff workspace · {periodLabel}</div>
            <h1>Welcome, {firstName}.</h1>
            <p>Access your payslips and personal account information from your staff workspace.</p>
          </div>
          <div className="hero-actions">
            <Link className="button hero-button" href="/payroll">My Payslips</Link>
            <Link className="button secondary hero-secondary" href="/account">My Account</Link>
          </div>
        </section>
      </>
    );
  }

  if (profile.role === "accountant") {
    const finance = await loadFinanceOverview(supabase, profile.school_id, termId, today);
    const totals = financeTotals(finance);
    const recentSmsResult = await supabase
      .from("sms_message_batches")
      .select("id,category,sender_id,status,recipient_count,created_at")
      .eq("school_id", profile.school_id)
      .order("created_at", { ascending: false })
      .limit(4);
    const collectionRate = finance.balancesError
      ? null
      : totals.billed
        ? Math.round((totals.paid / totals.billed) * 1000) / 10
        : 0;

    return (
      <>
        <section className="welcome-hero">
          <div>
            <div className="eyebrow">Finance workspace · {periodLabel}</div>
            <h1>Welcome, {firstName}.</h1>
            <p>Monitor fee collections, outstanding balances, arrears, feeding accounts and payroll summaries.</p>
          </div>
          <div className="hero-actions">
            <Link className="button hero-button" href="/finance/payments">Record Payment</Link>
            <Link className="button secondary hero-secondary" href="/finance">Open Finance</Link>
            <Link className="button secondary hero-secondary" href="/feeding">Feeding Overview</Link>
          </div>
        </section>
        {params.denied ? <div className="notice">That area is not available to your account.</div> : null}
        <TermSwitcher terms={terms} selectedTermId={termId} />
        {finance.hasError ? <div className="notice error">Some finance figures could not be loaded. Please verify them in the Finance module.</div> : null}
        <div className="cards dashboard-kpis">
          <div className="metric-card"><span className="metric-kicker">Net fees billed</span><strong>{finance.balancesError ? "Unavailable" : money(totals.billed)}</strong><small>{finance.feeItemCount} active fee items · {finance.balancesError ? "student count unavailable" : finance.balances.length + " students billed"}</small></div>
          <div className="metric-card"><span className="metric-kicker">Term fee collections</span><strong>{finance.balancesError ? "Unavailable" : money(totals.paid)}</strong><small>{collectionRate === null ? "Balance figures unavailable" : collectionRate + "% of current-term fees"}</small></div>
          <div className="metric-card"><span className="metric-kicker">Fees collected today</span><strong>{finance.todayPaymentsError ? "Unavailable" : money(totals.todayCollection)}</strong><small>{finance.todayPaymentsError ? "Daily collection figure unavailable" : (totals.todayPaymentCount + (totals.todayPaymentCount === 1 ? " payment" : " payments") + " · all terms · excludes reversals")}</small></div>
          <div className="metric-card"><span className="metric-kicker">Current-term outstanding</span><strong>{finance.balancesError ? "Unavailable" : money(totals.outstanding)}</strong><small>Unpaid balances for the selected term</small></div>
          <div className="metric-card"><span className="metric-kicker">Historical arrears</span><strong>{finance.arrearsError ? "Unavailable" : money(totals.arrears)}</strong><small>{finance.arrearsError ? "Arrears figures unavailable" : totals.studentsWithArrears + " students with remaining arrears"}</small></div>
          <div className="metric-card"><span className="metric-kicker">Feeding payments</span><strong>{money(totals.feedingPaid)}</strong><small>{money(totals.feedingCharges)} in feeding charges</small></div>
          <div className="metric-card"><span className="metric-kicker">Latest payroll net</span><strong>{finance.latestPayroll ? money(finance.latestPayroll.net_total) : "—"}</strong><small>{finance.latestPayroll ? monthLabel(finance.latestPayroll.payroll_month) + " · " + finance.latestPayroll.status : "No payroll run recorded"}</small></div>
        </div>
        <div className="dashboard-content-grid">
          <section className="panel-section dashboard-panel">
            <div className="section-heading"><div><div className="eyebrow">School fees</div><h2>Collection position</h2></div><Link className="text-link" href={"/finance/balances?term=" + termId}>Review balances →</Link></div>
            <div className="dashboard-mini-grid">
              <div className="dashboard-mini-stat"><span>Student credits</span><strong>{finance.balancesError ? "Unavailable" : money(totals.credits)}</strong></div>
              <div className="dashboard-mini-stat"><span>Total outstanding incl. arrears</span><strong>{finance.balancesError || finance.arrearsError ? "Unavailable" : money(totals.outstanding + totals.arrears)}</strong></div>
            </div>
            {finance.balancesError
              ? <p className="dashboard-muted-note">Student fee balances could not be loaded. The totals are unavailable rather than zero.</p>
              : !finance.balances.length
                ? <p className="dashboard-muted-note">No student fee balances are available for this term yet.</p>
                : <p className="dashboard-muted-note">Current-term fee balances and historical arrears are shown separately to avoid mixing the two ledgers.</p>}
          </section>
          <section className="panel-section dashboard-panel">
            <div className="section-heading"><div><div className="eyebrow">Other financial records</div><h2>Feeding & payroll</h2></div><Link className="text-link" href="/payroll">Payroll history →</Link></div>
            <div className="dashboard-mini-grid">
              <div className="dashboard-mini-stat"><span>Feeding wallet balance</span><strong>{money(totals.feedingBalance)}</strong></div>
              <div className="dashboard-mini-stat"><span>Latest payroll staff</span><strong>{finance.latestPayroll?.staff_count ?? "—"}</strong></div>
            </div>
            <p className="dashboard-muted-note">Feeding is displayed for review only. Payroll totals reflect the latest recorded run.</p>
            <div className="dashboard-link-row"><Link className="text-link" href="/feeding">Open feeding records →</Link><Link className="text-link" href="/finance/vouchers">Payment vouchers →</Link></div>
          </section>
          <section className="panel-section dashboard-panel">
            <div className="section-heading"><div><div className="eyebrow">Latest activity</div><h2>Recent fee payments</h2></div><Link className="text-link" href={"/finance/payments?term=" + termId}>Open payment desk →</Link></div>
            <RecentPayments rows={finance.recentPayments} />
          </section>
          <section className="panel-section dashboard-panel">
            <div className="section-heading"><div><div className="eyebrow">Communications</div><h2>Recent SMS batches</h2></div><Link className="text-link" href="/communications">Open communications →</Link></div>
            <div className="dashboard-record-list">
              {(recentSmsResult.data || []).map((batch: any) => (
                <div className="dashboard-record" key={batch.id}>
                  <div className="dashboard-record-copy"><strong>{batch.category || "School message"}</strong><small>{batch.sender_id || "Sender"} · {batch.recipient_count || 0} recipients · {dateTimeLabel(batch.created_at)}</small></div>
                  <span className="tag gray">{batch.status}</span>
                </div>
              ))}
              {!recentSmsResult.data?.length ? <p className="muted">No SMS batches have been recorded.</p> : null}
            </div>
          </section>
        </div>
      </>
    );
  }

  if (profile.role === "clerk") {
    const [
      studentsResult,
      guardiansResult,
      admissionsResult,
      recentPaymentsResult,
      todayPaymentsResult,
      feedingRowsResult,
      smsResult,
    ] = await Promise.all([
      supabase.from("student_role_directory").select("id", { count: "exact", head: true }).eq("school_id", profile.school_id).eq("status", "active"),
      supabase.from("guardian_role_directory").select("id", { count: "exact", head: true }).eq("school_id", profile.school_id),
      supabase.from("admission_role_directory").select("id", { count: "exact", head: true }).eq("school_id", profile.school_id).in("status", ["registered", "under_review", "admitted"]),
      supabase.from("fee_payment_summary").select("id,school_id,student_id,first_name,middle_name,last_name,class_name,section,amount,payment_date,receipt_no,payment_method,is_reversed").eq("school_id", profile.school_id).order("payment_date", { ascending: false }).limit(6),
      supabase.from("fee_payment_summary").select("id,school_id,amount,is_reversed").eq("school_id", profile.school_id).eq("payment_date", today),
      supabase.from("feeding_daily_register").select("school_id,student_id,attendance_status,payment_mark,daily_charge").eq("school_id", profile.school_id).eq("feeding_date", today),
      supabase.from("sms_message_batches").select("id,school_id,category,sender_id,status,recipient_count,created_at").eq("school_id", profile.school_id).order("created_at", { ascending: false }).limit(4),
    ]);
    const todayPayments = todayPaymentsResult.data || [];
    const validTodayPayments = todayPayments.filter((payment: any) => !payment.is_reversed);
    const todayCollection = total(validTodayPayments, "amount");
    const feedingRows = feedingRowsResult.data || [];
    const clerkDataError = Boolean(studentsResult.error || guardiansResult.error || admissionsResult.error || recentPaymentsResult.error || todayPaymentsResult.error || feedingRowsResult.error || smsResult.error);
    const feedingPresent = feedingRows.filter((row: any) => ["present", "late"].includes(row.attendance_status)).length;
    const feedingUnpaid = feedingRows.filter((row: any) => row.payment_mark === "unpaid").length;
    const feedingExempt = feedingRows.filter((row: any) => row.payment_mark === "exempt").length;

    return (
      <>
        <section className="welcome-hero">
          <div>
            <div className="eyebrow">School operations · {periodLabel}</div>
            <h1>Welcome, {firstName}.</h1>
            <p>Quick access to student records, admissions, fee payments, feeding and school communications.</p>
          </div>
          <div className="hero-actions">
            <Link className="button hero-button" href="/finance/payments">Fee Payment Desk</Link>
            <Link className="button secondary hero-secondary" href="/admissions">Admissions</Link>
            <Link className="button secondary hero-secondary" href="/feeding">Feeding</Link>
          </div>
        </section>
        {params.denied ? <div className="notice">That area is not available to your account.</div> : null}
        {clerkDataError ? <div className="notice error">Some operational figures could not be loaded. Please verify them in the relevant register.</div> : null}
        <div className="cards dashboard-kpis">
          <div className="metric-card"><span className="metric-kicker">Active students</span><strong>{studentsResult.count ?? 0}</strong><small>Current student records</small></div>
          <div className="metric-card"><span className="metric-kicker">Parents / guardians</span><strong>{guardiansResult.count ?? 0}</strong><small>Guardian directory</small></div>
          <div className="metric-card"><span className="metric-kicker">Open admissions</span><strong>{admissionsResult.count ?? 0}</strong><small>Applications awaiting completion</small></div>
          <div className="metric-card"><span className="metric-kicker">Fee payments today</span><strong>{validTodayPayments.length}</strong><small>{money(todayCollection)} received · excludes reversals</small></div>
          <div className="metric-card"><span className="metric-kicker">Students in feeding register</span><strong>{feedingPresent || "—"}</strong><small>{feedingUnpaid} unpaid · {feedingExempt} exempt</small></div>
        </div>
        <div className="dashboard-content-grid">
          <section className="panel-section dashboard-panel">
            <div className="section-heading"><div><div className="eyebrow">Fee desk</div><h2>Recent payments</h2></div><Link className="text-link" href="/finance/payments">Open payment desk →</Link></div>
            <RecentPayments rows={recentPaymentsResult.data || []} />
          </section>
          <section className="panel-section dashboard-panel">
            <div className="section-heading"><div><div className="eyebrow">Communications</div><h2>Recent SMS batches</h2></div><Link className="text-link" href="/communications">Open communications →</Link></div>
            <div className="dashboard-record-list">
              {(smsResult.data || []).map((batch: any) => (
                <div className="dashboard-record" key={batch.id}>
                  <div className="dashboard-record-copy"><strong>{batch.category || "School message"}</strong><small>{batch.sender_id || "Sender"} · {batch.recipient_count || 0} recipients · {dateTimeLabel(batch.created_at)}</small></div>
                  <span className="tag gray">{batch.status}</span>
                </div>
              ))}
              {!smsResult.data?.length ? <p className="muted">No SMS batches have been recorded.</p> : null}
            </div>
          </section>
        </div>
      </>
    );
  }

  const finance = await loadFinanceOverview(supabase, profile.school_id, termId, today);
  const financeSummary = financeTotals(finance);

  const [
    studentsResult,
    staffResult,
    classesResult,
    guardiansResult,
    admissionsResult,
    todayAttendanceResult,
    termAttendanceResult,
    setupsResult,
    academicSummaryResult,
    publicationsResult,
    staffAttendanceResult,
    smsResult,
    activityResult,
  ] = await Promise.all([
    supabase.from("student_role_directory").select("id", { count: "exact", head: true }).eq("school_id", profile.school_id).eq("status", "active"),
    supabase.from("staff_role_directory").select("id", { count: "exact", head: true }).eq("school_id", profile.school_id).eq("status", "active"),
    supabase.from("class_summary").select("id,school_id,class_name,section,total_strength,grade_level,is_active").eq("school_id", profile.school_id).eq("is_active", true).order("grade_level", { ascending: true }).order("class_name"),
    supabase.from("guardian_role_directory").select("id", { count: "exact", head: true }).eq("school_id", profile.school_id),
    supabase.from("admission_role_directory").select("id", { count: "exact", head: true }).eq("school_id", profile.school_id).in("status", ["registered", "under_review", "admitted"]),
    supabase.from("attendance_session_summary").select("id,school_id,class_id,class_name,section,total_count,present_count,late_count,absent_count,attendance_percentage,is_locked").eq("school_id", profile.school_id).eq("attendance_date", today).order("class_name"),
    supabase.from("attendance_session_summary").select("id,school_id,total_count,present_count,late_count,absent_count").eq("school_id", profile.school_id).eq("term_id", termId),
    supabase.from("assessment_setups").select("id,school_id,status").eq("school_id", profile.school_id).eq("term_id", termId),
    termId
      ? supabase.rpc("get_dashboard_academic_summary", { p_term_id: termId }).maybeSingle()
      : Promise.resolve({ data: null, error: null }),
    supabase.from("result_publications").select("id,school_id,class_id,status").eq("school_id", profile.school_id).eq("term_id", termId),
    supabase.from("staff_attendance").select("id,school_id,status,early").eq("school_id", profile.school_id).eq("attendance_date", today),
    supabase.from("sms_message_batches").select("id,school_id,category,sender_id,status,recipient_count,created_at").eq("school_id", profile.school_id).order("created_at", { ascending: false }).limit(4),
    supabase.from("audit_logs").select("id,school_id,action,entity_type,created_at").eq("school_id", profile.school_id).order("created_at", { ascending: false }).limit(7),
  ]);

  const classRows = classesResult.data || [];
  const maxStrength = Math.max(1, ...classRows.map((row: any) => Number(row.total_strength || 0)));
  const todaySessions = todayAttendanceResult.data || [];
  const todayMarked = todaySessions.length;
  const todayMarkedStudents = total(todaySessions, "total_count");
  const todayPresent = total(todaySessions, "present_count") + total(todaySessions, "late_count");
  const todayAbsent = total(todaySessions, "absent_count");
  const todayRate = todayMarkedStudents ? Math.round((todayPresent / todayMarkedStudents) * 1000) / 10 : 0;
  const termSessions = termAttendanceResult.data || [];
  const termMarkedStudents = total(termSessions, "total_count");
  const termPresent = total(termSessions, "present_count") + total(termSessions, "late_count");
  const termAbsent = total(termSessions, "absent_count");
  const termRate = termMarkedStudents ? Math.round((termPresent / termMarkedStudents) * 1000) / 10 : 0;
  const setupRows = setupsResult.data || [];
  const activeSetups = setupsResult.error
    ? null
    : setupRows.filter((row: any) => row.status === "active").length;
  const draftSetups = setupsResult.error
    ? null
    : setupRows.filter((row: any) => row.status === "draft").length;
  const academicSummary = academicSummaryResult.data as
    | { result_rows: number | string; complete_rows: number | string }
    | null;
  const academicSummaryError = Boolean(
    academicSummaryResult.error || (termId && !academicSummary)
  );
  const resultRows = academicSummary ? Number(academicSummary.result_rows || 0) : 0;
  const completeRows = academicSummary ? Number(academicSummary.complete_rows || 0) : 0;
  const publicationRows = publicationsResult.data || [];
  const publishedClasses = publicationsResult.error
    ? null
    : publicationRows.filter((row: any) => row.status === "published").length;
  const staffAttendanceRows = staffAttendanceResult.data || [];
  const staffPresent = staffAttendanceRows.filter((row: any) => ["present", "late"].includes(row.status)).length;
  const staffEarly = staffAttendanceRows.filter((row: any) => row.early).length;
  const communications = smsResult.data || [];
  const activity = activityResult.data || [];
  const attendanceError = Boolean(todayAttendanceResult.error || termAttendanceResult.error);
  const academicError = Boolean(setupsResult.error || academicSummaryError || publicationsResult.error);
  const peopleError = Boolean(studentsResult.error || staffResult.error || classesResult.error || guardiansResult.error || admissionsResult.error);
  const todayLabel = new Date(today + "T00:00:00Z").toLocaleDateString("en-GB", {
    weekday: "long",
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  });

  return (
    <>
      <section className="welcome-hero admin-hero dashboard-hero">
        <div>
          <div className="eyebrow">Management overview · {periodLabel}</div>
          <h1>{school?.short_name || "ATIS"} School Dashboard</h1>
          <p>
            {school?.name || "Al-Khalidiya Technical Islamic School"}
            {school?.city ? " · " + school.city : ""}
            {school?.region ? ", " + school.region : ""}
            {school?.address ? " · " + school.address : ""}
            {school?.phone ? " · " + school.phone : ""}
            {school?.email ? " · " + school.email : ""}
          </p>
          <div className="dashboard-period-note">
            {selectedTerm?.name || "Academic term"}: {dateLabel(selectedTerm?.starts_on)} – {dateLabel(selectedTerm?.ends_on)}
            {nextTerm ? " · Next term begins " + dateLabel(nextTerm.starts_on) : ""}
          </div>
        </div>
        <div className="hero-actions">
          <Link className="button hero-button" href="/admissions">Admissions</Link>
          <Link className="button secondary hero-secondary" href="/finance">Finance</Link>
          <Link className="button secondary hero-secondary" href="/attendance">Attendance</Link>
          <Link className="button secondary hero-secondary" href="/results">Results</Link>
          <Link className="button secondary hero-secondary" href="/payroll">Payroll</Link>
        </div>
      </section>

      {params.denied ? <div className="notice">Your account does not have permission for that area.</div> : null}
      <TermSwitcher terms={terms} selectedTermId={termId} />
      {peopleError ? <div className="notice error">Some school population figures could not be loaded. Please open the relevant register to verify.</div> : null}

      <div className="cards dashboard-kpis">
        <div className="metric-card"><span className="metric-kicker">Active students</span><strong>{studentsResult.count ?? "—"}</strong><small>Enrolled learners in the school</small></div>
        <div className="metric-card"><span className="metric-kicker">Active staff</span><strong>{staffResult.count ?? "—"}</strong><small>Active teaching and non-teaching staff profiles</small></div>
        <div className="metric-card"><span className="metric-kicker">Active classes</span><strong>{classesResult.error ? "—" : classRows.length}</strong><small>Class and section records</small></div>
        <div className="metric-card"><span className="metric-kicker">Parents / guardians</span><strong>{guardiansResult.count ?? "—"}</strong><small>Guardian directory records</small></div>
        <div className="metric-card"><span className="metric-kicker">Open admissions</span><strong>{admissionsResult.count ?? "—"}</strong><small>Registered, under review or admitted</small></div>
        <div className="metric-card"><span className="metric-kicker">Fees collected today</span><strong>{finance.todayPaymentsError ? "Unavailable" : money(financeSummary.todayCollection)}</strong><small>{finance.todayPaymentsError ? "Daily collection figure unavailable" : (financeSummary.todayPaymentCount + (financeSummary.todayPaymentCount === 1 ? " payment" : " payments") + " · all terms · excludes reversals")}</small></div>
        <div className="metric-card"><span className="metric-kicker">Present today</span><strong>{todayMarked ? todayPresent : "—"}</strong><small>{todayMarked ? todayRate + "% attendance · " + todayAbsent + " absent" : "No registers recorded today"}</small></div>
      </div>

      {attendanceError || academicError || finance.hasError ? (
        <div className="notice error">One or more dashboard summaries could not be loaded. Use the linked module to verify the affected figures.</div>
      ) : null}

      <div className="dashboard-content-grid">
        <section className="panel-section dashboard-panel">
          <div className="section-heading">
            <div><div className="eyebrow">School population</div><h2>Students per class</h2></div>
            <Link className="text-link" href="/classes">Classes & groups →</Link>
          </div>
          <div className="dashboard-bars">
            {classRows.map((row: any) => {
              const strength = Number(row.total_strength || 0);
              const label = row.class_name + (row.section ? " / " + row.section : "");
              return (
                <div className="dashboard-bar-row" key={row.id}>
                  <span className="dashboard-bar-label">{label}</span>
                  <div className="dashboard-bar-track"><div className="dashboard-bar-fill" style={{ width: ((strength / maxStrength) * 100) + "%" }} /></div>
                  <strong>{strength}</strong>
                </div>
              );
            })}
            {!classRows.length ? <p className="muted">No active classes have been configured.</p> : null}
          </div>
        </section>

        <section className="panel-section dashboard-panel">
          <div className="section-heading">
            <div><div className="eyebrow">Academic records</div><h2>Assessments & results</h2></div>
            <div className="dashboard-link-row"><Link className="text-link" href="/assessments">Score entry →</Link><Link className="text-link" href="/results">Results →</Link></div>
          </div>
          <div className="dashboard-mini-grid">
            <div className="dashboard-mini-stat"><span>Active subject setups</span><strong>{activeSetups ?? "Unavailable"}</strong></div>
            <div className="dashboard-mini-stat"><span>Draft subject setups</span><strong>{draftSetups ?? "Unavailable"}</strong></div>
            <div className="dashboard-mini-stat"><span>Completed student results</span><strong>{academicSummaryError ? "Unavailable" : `${completeRows.toLocaleString("en-GH")} / ${resultRows.toLocaleString("en-GH")}`}</strong></div>
            <div className="dashboard-mini-stat"><span>Published classes</span><strong>{publishedClasses === null ? "Unavailable" : `${publishedClasses} / ${classRows.length}`}</strong></div>
          </div>
          {academicSummaryError ? (
            <p className="dashboard-muted-note">The academic results summary could not be loaded. Open the Assessments or Results module to verify it.</p>
          ) : resultRows > 0 ? (
            <div className="dashboard-progress">
              <div className="dashboard-progress-copy"><span>Result completion</span><strong>{Math.round((completeRows / resultRows) * 100)}%</strong></div>
              <div className="dashboard-bar-track"><div className="dashboard-bar-fill" style={{ width: ((completeRows / resultRows) * 100) + "%" }} /></div>
            </div>
          ) : (
            <p className="dashboard-muted-note">No student-subject result rows are available for the selected term yet. Assessment setup and score entry can be reviewed in the Assessments module.</p>
          )}
          {draftSetups ? <div className="dashboard-alert">{draftSetups} subject assessment setup(s) are still in Draft.</div> : null}
        </section>

        <section className="panel-section dashboard-panel">
          <div className="section-heading">
            <div><div className="eyebrow">Learner attendance</div><h2>Attendance overview</h2></div>
            <Link className="text-link" href="/attendance/reports">Attendance reports →</Link>
          </div>
          <div className="dashboard-mini-grid">
            <div className="dashboard-mini-stat"><span>Registers marked today</span><strong>{todayMarked || "—"}</strong></div>
            <div className="dashboard-mini-stat"><span>Today’s attendance</span><strong>{todayMarked ? todayRate + "%" : "—"}</strong></div>
            <div className="dashboard-mini-stat"><span>Selected-term attendance</span><strong>{termMarkedStudents ? termRate + "%" : "—"}</strong></div>
            <div className="dashboard-mini-stat"><span>Absences recorded this term</span><strong>{termMarkedStudents ? termAbsent : "—"}</strong></div>
          </div>
          <p className="dashboard-muted-note">
            {termSessions.length
              ? "Selected term: " + termSessions.length + " class registers and " + termMarkedStudents.toLocaleString("en-GH") + " learner attendance entries recorded."
              : "No attendance registers have been recorded for the selected term."}
            {" "}{todayLabel}.
          </p>
        </section>

        <section className="panel-section dashboard-panel">
          <div className="section-heading">
            <div><div className="eyebrow">School finances</div><h2>Fees & arrears</h2></div>
            <Link className="text-link" href={"/finance/balances?term=" + termId}>Review balances →</Link>
          </div>
          <div className="dashboard-mini-grid">
            <div className="dashboard-mini-stat"><span>Net fees billed</span><strong>{finance.balancesError ? "Unavailable" : money(financeSummary.billed)}</strong></div>
            <div className="dashboard-mini-stat"><span>Current-term collections</span><strong>{finance.balancesError ? "Unavailable" : money(financeSummary.paid)}</strong></div>
            <div className="dashboard-mini-stat"><span>Current-term outstanding</span><strong>{finance.balancesError ? "Unavailable" : money(financeSummary.outstanding)}</strong></div>
            <div className="dashboard-mini-stat"><span>Historical arrears</span><strong>{finance.arrearsError ? "Unavailable" : money(financeSummary.arrears)}</strong></div>
          </div>
          <div className="dashboard-finance-footer">
            <span>{finance.feeItemCount} active fee items · {finance.balancesError ? "student count unavailable" : finance.balances.length + " students billed"}</span>
            <strong>Combined outstanding: {finance.balancesError || finance.arrearsError ? "Unavailable" : money(financeSummary.outstanding + financeSummary.arrears)}</strong>
          </div>
          <p className="dashboard-muted-note">
            {finance.balancesError || finance.arrearsError
              ? "One or more fee balance summaries could not be loaded. The affected totals are unavailable rather than zero."
              : "Current-term fees and imported historical arrears are reported separately so that old balances are not confused with this term’s charges."}
          </p>
        </section>

        <section className="panel-section dashboard-panel">
          <div className="section-heading">
            <div><div className="eyebrow">Staff & feeding operations</div><h2>Daily operations</h2></div>
            <div className="dashboard-link-row"><Link className="text-link" href="/payroll/attendance">Staff device attendance →</Link><Link className="text-link" href="/feeding">Feeding records →</Link></div>
          </div>
          <div className="dashboard-mini-grid">
            <div className="dashboard-mini-stat"><span>Staff device records today</span><strong>{staffAttendanceRows.length || "—"}</strong></div>
            <div className="dashboard-mini-stat"><span>Early clock-ins today</span><strong>{staffAttendanceRows.length ? staffEarly : "—"}</strong></div>
            <div className="dashboard-mini-stat"><span>Feeding payments this term</span><strong>{money(financeSummary.feedingPaid)}</strong></div>
            <div className="dashboard-mini-stat"><span>Feeding charges this term</span><strong>{money(financeSummary.feedingCharges)}</strong></div>
          </div>
          <div className="dashboard-finance-footer">
            <span>Latest payroll: {finance.latestPayroll ? monthLabel(finance.latestPayroll.payroll_month) + " · " + finance.latestPayroll.status : "No payroll run recorded"}</span>
            <strong>{finance.latestPayroll ? money(finance.latestPayroll.net_total) + " net" : "—"}</strong>
          </div>
          <p className="dashboard-muted-note">
            {staffAttendanceRows.length
              ? staffPresent + " staff marked present or late from today’s device attendance records."
              : "No staff device-attendance records have been imported for today."}
            {" "}Feeding wallet balance: {money(financeSummary.feedingBalance)}.
          </p>
        </section>

        <section className="panel-section dashboard-panel">
          <div className="section-heading">
            <div><div className="eyebrow">F8-style latest records</div><h2>Recent fee payments</h2></div>
            <Link className="text-link" href={"/finance/payments?term=" + termId}>Open payment desk →</Link>
          </div>
          <RecentPayments rows={finance.recentPayments} />
        </section>

        <section className="panel-section dashboard-panel">
          <div className="section-heading">
            <div><div className="eyebrow">School activity</div><h2>Recent system activity</h2></div>
            <Link className="text-link" href="/settings">School settings →</Link>
          </div>
          <RecentActivity rows={activity} />
        </section>

        <section className="panel-section dashboard-panel dashboard-panel-wide">
          <div className="section-heading">
            <div><div className="eyebrow">Communications</div><h2>Recent SMS activity</h2></div>
            <Link className="text-link" href="/communications">Open communications →</Link>
          </div>
          <div className="dashboard-record-list dashboard-sms-list">
            {communications.map((batch: any) => (
              <div className="dashboard-record" key={batch.id}>
                <div className="dashboard-record-copy">
                  <strong>{batch.category || "School message"}</strong>
                  <small>{batch.sender_id || "Sender"} · {batch.recipient_count || 0} recipients · {dateTimeLabel(batch.created_at)}</small>
                </div>
                <span className="tag gray">{batch.status}</span>
              </div>
            ))}
            {!communications.length ? <p className="muted">No SMS batches have been recorded.</p> : null}
          </div>
        </section>
      </div>
    </>
  );
}
