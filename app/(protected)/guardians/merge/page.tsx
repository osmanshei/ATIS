import Link from "next/link";
import { requireProfile } from "@/lib/auth";
import { prepareGuardianMergeSelectionAction } from "./actions";

function cleanSearch(value: string) {
  return value.replace(/[,%_()'"\\]/g, " ").replace(/\s+/g, " ").trim().slice(0, 100);
}

export default async function GuardianMergePage({
  searchParams,
}: {
  searchParams: Promise<{ q?: string; error?: string }>;
}) {
  const { supabase, profile } = await requireProfile(["admin"]);
  const params = await searchParams;
  const q = cleanSearch(params.q || "");
  const tokens = q.split(" ").filter(Boolean).slice(0, 3);

  let guardians: any[] = [];
  let searchError: string | null = null;
  let linksError: string | null = null;
  let studentsError: string | null = null;

  if (q.length >= 2) {
    const guardianFilters = tokens.flatMap((token) => [
      "full_name.ilike.%" + token + "%",
      "email.ilike.%" + token + "%",
      "mobile.ilike.%" + token + "%",
      "whatsapp_number.ilike.%" + token + "%",
    ]);

    const guardianSearch = await supabase
      .from("guardian_role_directory")
      .select("id,full_name,email,mobile,whatsapp_number,status,user_id")
      .eq("school_id", profile.school_id)
      .or(guardianFilters.join(","))
      .limit(100);

    if (guardianSearch.error) searchError = guardianSearch.error.message;

    const guardianIdSet = new Set<string>(
      (guardianSearch.data || []).map((guardian: any) => guardian.id),
    );

    const digits = q.replace(/\D/g, "");
    if (digits.length >= 4) {
      const phoneSearch = await supabase
        .from("guardian_phone_numbers")
        .select("guardian_id")
        .eq("school_id", profile.school_id)
        .ilike("phone_number", "%" + (digits.length === 10 && digits.startsWith("0") ? "233" + digits.slice(1) : digits) + "%")
        .limit(100);

      if (phoneSearch.error) searchError = searchError || phoneSearch.error.message;
      for (const row of phoneSearch.data || []) guardianIdSet.add(row.guardian_id);
    }

    const studentFilters = tokens.flatMap((token) => [
      "first_name.ilike.%" + token + "%",
      "middle_name.ilike.%" + token + "%",
      "last_name.ilike.%" + token + "%",
      "admission_number.ilike.%" + token + "%",
    ]);

    const studentSearch = await supabase
      .from("student_role_directory")
      .select("id")
      .eq("school_id", profile.school_id)
      .or(studentFilters.join(","))
      .limit(500);

    if (studentSearch.error) searchError = searchError || studentSearch.error.message;

    const matchingStudentIds = (studentSearch.data || []).map((student: any) => student.id);
    if (matchingStudentIds.length) {
      const childLinks = await supabase
        .from("student_guardian_role_directory")
        .select("guardian_id")
        .eq("school_id", profile.school_id)
        .in("student_id", matchingStudentIds);

      if (childLinks.error) {
        searchError = searchError || childLinks.error.message;
      } else {
        for (const link of childLinks.data || []) guardianIdSet.add(link.guardian_id);
      }
    }

    const guardianIds = Array.from(guardianIdSet).slice(0, 100);
    if (guardianIds.length) {
      const result = await supabase
        .from("guardian_role_directory")
        .select("id,full_name,email,mobile,whatsapp_number,status,user_id")
        .eq("school_id", profile.school_id)
        .in("id", guardianIds)
        .order("full_name");

      if (result.error) searchError = searchError || result.error.message;
      guardians = result.data || [];
    }
  }

  const guardianIds = guardians.map((guardian) => guardian.id);
  let links: any[] = [];
  let students: any[] = [];

  if (guardianIds.length) {
    const result = await supabase
      .from("student_guardian_role_directory")
      .select("guardian_id,student_id,relation,is_primary_contact")
      .eq("school_id", profile.school_id)
      .in("guardian_id", guardianIds);

    linksError = result.error?.message || null;
    links = result.data || [];

    const studentIds = Array.from(new Set(links.map((link: any) => link.student_id)));
    if (studentIds.length) {
      const studentResult = await supabase
        .from("student_role_directory")
        .select("id,admission_number,first_name,middle_name,last_name,class_name,section")
        .eq("school_id", profile.school_id)
        .in("id", studentIds);

      studentsError = studentResult.error?.message || null;
      students = studentResult.data || [];
    }
  }

  const studentMap = new Map(
    students.map((student: any) => [
      student.id,
      {
        ...student,
        fullName: [student.first_name, student.middle_name, student.last_name].filter(Boolean).join(" "),
        classLabel: [student.class_name, student.section].filter(Boolean).join(" / "),
      },
    ]),
  );

  const childrenByGuardian = new Map<string, any[]>();
  for (const link of links) {
    const student = studentMap.get(link.student_id);
    if (!student) continue;
    const children = childrenByGuardian.get(link.guardian_id) || [];
    children.push(student);
    childrenByGuardian.set(link.guardian_id, children);
  }

  return (
    <>
      <div className="page-head">
        <div>
          <div className="eyebrow">Parents &amp; Guardians · Admin tool</div>
          <h1>Merge duplicate parent records</h1>
          <p>Find separate records belonging to the same parent, then combine their linked students and contact numbers.</p>
        </div>
        <div className="action-row">
          <Link className="button secondary" href="/guardians">Back to contacts</Link>
        </div>
      </div>

      {params.error ? <div className="notice error">{params.error}</div> : null}

      <div className="notice">
        Search by a parent's name, phone number, email, a student's name or admission number. Select only records you have verified belong to the same parent or guardian.
      </div>

      <form className="form-card roster-search-card" method="get">
        <div className="field">
          <label>Search parent or student</label>
          <input
            name="q"
            defaultValue={q}
            placeholder="Parent name, mobile, email, student or admission no."
          />
        </div>
        <button className="button" type="submit">Search records</button>
        {q ? <Link className="button secondary" href="/guardians/merge">Clear</Link> : null}
      </form>

      {searchError ? <div className="notice error">{searchError}</div> : null}
      {linksError ? <div className="notice error">{linksError}</div> : null}
      {studentsError ? <div className="notice error">{studentsError}</div> : null}

      {q.length < 2 ? (
        <div className="card">
          <p className="muted">Enter at least two characters to search for records to merge.</p>
        </div>
      ) : (
        <form className="card" action={prepareGuardianMergeSelectionAction}>
          <div className="page-head">
            <div>
              <h2 className="section-title">Matching records</h2>
              <p className="muted">Select two or more records. You will review the linked students and choose which profile to retain next.</p>
            </div>
            <span className="tag">{guardians.length} found</span>
          </div>

          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Select</th>
                  <th>Parent / Guardian</th>
                  <th>Mobile</th>
                  <th>Linked students</th>
                  <th>Portal account</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {guardians.map((guardian) => {
                  const children = childrenByGuardian.get(guardian.id) || [];
                  return (
                    <tr key={guardian.id}>
                      <td>
                        <input
                          type="checkbox"
                          name="guardian_ids"
                          value={guardian.id}
                          aria-label={"Select " + guardian.full_name}
                        />
                      </td>
                      <td>
                        <strong>{guardian.full_name}</strong>
                        <div className="muted">{guardian.email || "No email recorded"}</div>
                      </td>
                      <td>{guardian.mobile || guardian.whatsapp_number || "—"}</td>
                      <td>
                        {children.length ? (
                          <div>
                            {children.slice(0, 4).map((child: any) => (
                              <div key={child.id}>
                                {child.fullName}
                                <div className="muted">
                                  {[child.admission_number, child.classLabel].filter(Boolean).join(" · ")}
                                </div>
                              </div>
                            ))}
                            {children.length > 4 ? <div className="muted">+ {children.length - 4} more</div> : null}
                          </div>
                        ) : (
                          <span className="muted">No linked students</span>
                        )}
                      </td>
                      <td>{guardian.user_id ? <span className="tag">Linked</span> : <span className="muted">No login</span>}</td>
                      <td><span className={guardian.status === "active" ? "tag" : "tag gray"}>{guardian.status}</span></td>
                    </tr>
                  );
                })}
                {!guardians.length ? (
                  <tr><td colSpan={6} className="muted">No matching parent or guardian records were found.</td></tr>
                ) : null}
              </tbody>
            </table>
          </div>

          <div className="action-row">
            <button className="button" type="submit" disabled={!guardians.length}>Review selected records</button>
            <span className="muted">Up to 10 records can be merged at once.</span>
          </div>
        </form>
      )}
    </>
  );
}
