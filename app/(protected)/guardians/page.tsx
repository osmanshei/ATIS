import Link from "next/link";
import { requireProfile } from "@/lib/auth";
import { normalizeGhanaPhone } from "@/lib/sms/recipients";

const PAGE_SIZE = 50;

function cleanSearch(value: string) {
  return value.replace(/[,%_()'"\\]/g, " ").replace(/\s+/g, " ").trim();
}

function buildPageHref(args: { page: number; q: string; status: string }) {
  const params = new URLSearchParams();
  if (args.q) params.set("q", args.q);
  if (args.status) params.set("status", args.status);
  params.set("page", String(args.page));
  return "/guardians?" + params.toString();
}

export default async function GuardiansPage({
  searchParams,
}: {
  searchParams: Promise<{
    q?: string;
    status?: string;
    page?: string;
    ok?: string;
    error?: string;
  }>;
}) {
  const { supabase, profile } = await requireProfile(["admin", "supervisor", "clerk"]);
  const params = await searchParams;

  const q = cleanSearch(params.q || "");
  const requestedStatus = params.status || "active";
  const status = ["active", "inactive", "suspended", "all"].includes(requestedStatus)
    ? requestedStatus
    : "active";
  const requestedPage = Math.max(1, Number.parseInt(params.page || "1", 10) || 1);
  const tokens = q.split(" ").filter(Boolean).slice(0, 3);

  let childGuardianIds: string[] = [];
  let childSearchError: { message: string } | null = null;

  if (tokens.length) {
    const childFilters = tokens.flatMap((token) => [
      "first_name.ilike.%" + token + "%",
      "middle_name.ilike.%" + token + "%",
      "last_name.ilike.%" + token + "%",
      "admission_number.ilike.%" + token + "%",
    ]);
    const childSearch = await supabase
      .from("student_role_directory")
      .select("id")
      .eq("school_id", profile.school_id)
      .or(childFilters.join(","))
      .limit(2000);

    childSearchError = childSearch.error;
    const matchingStudentIds = (childSearch.data || []).map((student: any) => student.id);

    if (matchingStudentIds.length) {
      const childLinks = await supabase
        .from("student_guardian_role_directory")
        .select("guardian_id")
        .eq("school_id", profile.school_id)
        .in("student_id", matchingStudentIds);

      if (childLinks.error) {
        childSearchError = childLinks.error;
      } else {
        childGuardianIds = Array.from(
          new Set((childLinks.data || []).map((link: any) => link.guardian_id)),
        );
      }
    }
  }

  let countQuery = supabase
    .from("guardian_role_directory")
    .select("id", { count: "exact", head: true })
    .eq("school_id", profile.school_id);

  let rowsQuery = supabase
    .from("guardian_role_directory")
    .select("id,full_name,email,mobile,whatsapp_number,status")
    .eq("school_id", profile.school_id);

  if (status !== "all") {
    countQuery = countQuery.eq("status", status);
    rowsQuery = rowsQuery.eq("status", status);
  }

  if (tokens.length) {
    const guardianFilters = tokens.flatMap((token) => [
      "full_name.ilike.%" + token + "%",
      "mobile.ilike.%" + token + "%",
      "whatsapp_number.ilike.%" + token + "%",
      "email.ilike.%" + token + "%",
    ]);
    if (childGuardianIds.length) {
      guardianFilters.push("id.in.(" + childGuardianIds.join(",") + ")");
    }
    const filter = guardianFilters.join(",");
    countQuery = countQuery.or(filter);
    rowsQuery = rowsQuery.or(filter);
  }

  const { count, error: countError } = await countQuery;
  const total = count || 0;
  const pageCount = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const page = Math.min(requestedPage, pageCount);
  const { data, error } = await rowsQuery
    .order("full_name")
    .range((page - 1) * PAGE_SIZE, page * PAGE_SIZE - 1);
  const rows = (data || []) as any[];

  const guardianIds = rows.map((row) => row.id);
  let phoneRows: any[] = [];
  let phoneRowsError: { message: string } | null = null;

  if (guardianIds.length) {
    const result = await supabase
      .from("guardian_phone_numbers")
      .select("guardian_id,phone_number,label,is_primary")
      .eq("school_id", profile.school_id)
      .in("guardian_id", guardianIds)
      .order("is_primary", { ascending: false })
      .order("label", { ascending: true });
    phoneRows = result.data || [];
    phoneRowsError = result.error;
  }

  let links: any[] = [];
  let linkError: { message: string } | null = null;

  if (guardianIds.length) {
    const result = await supabase
      .from("student_guardian_role_directory")
      .select("guardian_id,student_id,relation,is_primary_contact")
      .eq("school_id", profile.school_id)
      .in("guardian_id", guardianIds);
    links = result.data || [];
    linkError = result.error;
  }

  const studentIds = Array.from(new Set(links.map((link) => link.student_id)));
  let students: any[] = [];
  let studentError: { message: string } | null = null;

  if (studentIds.length) {
    const result = await supabase
      .from("student_role_directory")
      .select("id,admission_number,first_name,middle_name,last_name,class_name,section")
      .eq("school_id", profile.school_id)
      .in("id", studentIds);
    students = result.data || [];
    studentError = result.error;
  }

  const studentMap = new Map(
    students.map((student) => [
      student.id,
      {
        ...student,
        fullName: [student.first_name, student.middle_name, student.last_name].filter(Boolean).join(" "),
        className: [student.class_name, student.section].filter(Boolean).join(" / "),
      },
    ]),
  );

  const phoneNumbersByGuardian = new Map<string, any[]>();
  for (const phone of phoneRows) {
    const numbers = phoneNumbersByGuardian.get(phone.guardian_id) || [];
    numbers.push(phone);
    phoneNumbersByGuardian.set(phone.guardian_id, numbers);
  }

  const childrenByGuardian = new Map<string, any[]>();
  for (const link of links) {
    const student = studentMap.get(link.student_id);
    if (!student) continue;
    const children = childrenByGuardian.get(link.guardian_id) || [];
    children.push({ ...student, relation: link.relation, isPrimary: link.is_primary_contact });
    childrenByGuardian.set(link.guardian_id, children);
  }

  const firstShown = total ? (page - 1) * PAGE_SIZE + 1 : 0;
  const lastShown = Math.min(page * PAGE_SIZE, total);
  const canEdit = profile.role === "admin" || profile.role === "supervisor";

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Parents &amp; Guardians</h1>
          <p>View parent contact details and the students linked to each contact.</p>
        </div>
        <div className="action-row">
          <span className="tag">{total} records</span>
          {profile.role === "admin" ? (
            <Link className="button secondary" href="/guardians/merge">
              Merge duplicate records
            </Link>
          ) : null}
        </div>
      </div>

      {params.ok ? <div className="notice success">{params.ok}</div> : null}
      {params.error ? <div className="notice error">{params.error}</div> : null}
      {countError ? <div className="notice error">{countError.message}</div> : null}
      {error ? <div className="notice error">{error.message}</div> : null}
      {childSearchError ? <div className="notice error">{childSearchError.message}</div> : null}
      {linkError ? <div className="notice error">{linkError.message}</div> : null}
      {studentError ? <div className="notice error">{studentError.message}</div> : null}
      {phoneRowsError ? <div className="notice error">The separate mobile-number list could not be loaded.</div> : null}

      <form className="form-card roster-search-card" method="get">
        <div className="field">
          <label>Parent, student, phone or email</label>
          <input
            name="q"
            defaultValue={q}
            placeholder="Search parent name, student name, admission no. or phone"
          />
        </div>
        <div className="field">
          <label>Record status</label>
          <select name="status" defaultValue={status}>
            <option value="active">Active</option>
            <option value="inactive">Inactive</option>
            <option value="suspended">Suspended</option>
            <option value="all">All records</option>
          </select>
        </div>
        <button className="button" type="submit">Search</button>
        {(q || status !== "active") ? (
          <Link className="button secondary" href="/guardians">Clear</Link>
        ) : null}
      </form>

      <div className="roster-result-summary">
        <span>Showing <strong>{firstShown}–{lastShown}</strong> of <strong>{total}</strong></span>
        {q ? <span>Search: <strong>{q}</strong></span> : null}
      </div>

      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Parent / Guardian</th>
              <th>Mobile number(s)</th>
              <th>WhatsApp</th>
              <th>Email</th>
              <th>Linked students</th>
              <th>Status</th>
              <th>Action</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((guardian) => {
              const children = childrenByGuardian.get(guardian.id) || [];
              return (
                <tr key={guardian.id}>
                  <td><strong>{guardian.full_name}</strong></td>
                  <td>
                    {(() => {
                      const numbers = phoneNumbersByGuardian.get(guardian.id) || [];
                      return numbers.length ? (
                        numbers.map((phone: any) => (
                          <div key={phone.phone_number}>
                            {phone.phone_number.startsWith("233") && phone.phone_number.length === 12
                              ? "0" + phone.phone_number.slice(3)
                              : phone.phone_number}
                            <span className="muted"> · {phone.is_primary ? "Primary" : phone.label || "Alternative"}</span>
                          </div>
                        ))
                      ) : (
                        <div>{guardian.mobile || "—"}</div>
                      );
                    })()}
                    {guardian.mobile && !normalizeGhanaPhone(guardian.mobile) ? (
                      <div><span className="tag gray">Review phone number</span></div>
                    ) : null}
                  </td>
                  <td>{guardian.whatsapp_number || "—"}</td>
                  <td>{guardian.email || "—"}</td>
                  <td>
                    {children.length ? (
                      <div>
                        {children.slice(0, 3).map((child) => (
                          <div key={child.id}>
                            <Link href={"/students/" + child.id + "/edit"}>{child.fullName}</Link>
                            <div className="muted">
                              {[child.admission_number, child.className, child.relation]
                                .filter(Boolean)
                                .join(" · ")}
                              {child.isPrimary ? " · Primary contact" : ""}
                            </div>
                          </div>
                        ))}
                        {children.length > 3 ? (
                          <div className="muted">+ {children.length - 3} more</div>
                        ) : null}
                      </div>
                    ) : (
                      <span className="muted">No linked students</span>
                    )}
                  </td>
                  <td>
                    <span className={"tag" + (guardian.status === "active" ? "" : " gray")}>
                      {guardian.status}
                    </span>
                  </td>
                  <td>
                    <div className="action-row">
                      <Link className="button secondary compact" href={"/guardians/" + guardian.id}>
                        View
                      </Link>
                      {canEdit ? (
                        <Link className="button secondary compact" href={"/guardians/" + guardian.id + "/edit"}>
                          Edit
                        </Link>
                      ) : null}
                    </div>
                  </td>
                </tr>
              );
            })}
            {!rows.length ? (
              <tr>
                <td colSpan={7} className="muted">No parent or guardian records match this search.</td>
              </tr>
            ) : null}
          </tbody>
        </table>
      </div>

      <div className="pagination-bar">
        <span>Page {page} of {pageCount}</span>
        <div className="action-row">
          {page > 1 ? (
            <Link
              className="button secondary compact"
              href={buildPageHref({ page: page - 1, q, status })}
            >
              Previous
            </Link>
          ) : null}
          {page < pageCount ? (
            <Link
              className="button secondary compact"
              href={buildPageHref({ page: page + 1, q, status })}
            >
              Next
            </Link>
          ) : null}
        </div>
      </div>
    </>
  );
}
