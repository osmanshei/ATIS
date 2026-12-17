import Link from "next/link";
import { redirect } from "next/navigation";
import { requireProfile } from "@/lib/auth";
import { mergeGuardianRecordsAction } from "../actions";

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function localPhone(value: string) {
  return value.startsWith("233") && value.length === 12 ? "0" + value.slice(3) : value;
}

export default async function ReviewGuardianMergePage({
  searchParams,
}: {
  searchParams: Promise<{ ids?: string; error?: string }>;
}) {
  const { supabase, profile } = await requireProfile(["admin"]);
  const params = await searchParams;
  const guardianIds = Array.from(
    new Set((params.ids || "").split(",").map((id) => id.trim()).filter((id) => UUID_PATTERN.test(id))),
  );

  if (guardianIds.length < 2 || guardianIds.length > 10) {
    redirect("/guardians/merge?error=" + encodeURIComponent("Select between two and ten parent records to review."));
  }

  const { data: guardians, error: guardianError } = await supabase
    .from("guardian_role_directory")
    .select("id,full_name,email,mobile,whatsapp_number,status,user_id,occupation,address,city")
    .eq("school_id", profile.school_id)
    .in("id", guardianIds)
    .order("full_name");

  if (guardianError || !guardians || guardians.length !== guardianIds.length) {
    redirect("/guardians/merge?error=" + encodeURIComponent("One or more selected records could not be found. Search and select them again."));
  }

  const [
    { data: phoneRows, error: phoneError },
    { data: links, error: linksError },
  ] = await Promise.all([
    supabase
      .from("guardian_phone_numbers")
      .select("guardian_id,phone_number,label,is_primary")
      .eq("school_id", profile.school_id)
      .in("guardian_id", guardianIds)
      .order("is_primary", { ascending: false })
      .order("label"),
    supabase
      .from("student_guardian_role_directory")
      .select("guardian_id,student_id,relation,is_primary_contact,authorized_pickup")
      .eq("school_id", profile.school_id)
      .in("guardian_id", guardianIds),
  ]);

  const studentIds = Array.from(new Set((links || []).map((link: any) => link.student_id)));
  const { data: students, error: studentError } = studentIds.length
    ? await supabase
        .from("student_role_directory")
        .select("id,admission_number,first_name,middle_name,last_name,class_name,section,status")
        .eq("school_id", profile.school_id)
        .in("id", studentIds)
    : { data: [], error: null };

  const studentMap = new Map(
    (students || []).map((student: any) => [
      student.id,
      {
        ...student,
        fullName: [student.first_name, student.middle_name, student.last_name].filter(Boolean).join(" "),
        classLabel: [student.class_name, student.section].filter(Boolean).join(" / "),
      },
    ]),
  );

  const childrenByGuardian = new Map<string, any[]>();
  for (const link of links || []) {
    const student = studentMap.get(link.student_id);
    if (!student) continue;
    const children = childrenByGuardian.get(link.guardian_id) || [];
    children.push({ ...student, relation: link.relation });
    childrenByGuardian.set(link.guardian_id, children);
  }

  const phonesByGuardian = new Map<string, any[]>();
  for (const phone of phoneRows || []) {
    const rows = phonesByGuardian.get(phone.guardian_id) || [];
    rows.push(phone);
    phonesByGuardian.set(phone.guardian_id, rows);
  }

  const distinctPortalAccounts = new Set(guardians.map((guardian: any) => guardian.user_id).filter(Boolean));
  const hasDataError = Boolean(phoneError || linksError || studentError);
  const canMerge = !hasDataError && distinctPortalAccounts.size <= 1;
  const uniqueStudentCount = new Set((links || []).map((link: any) => link.student_id)).size;

  return (
    <>
      <div className="page-head">
        <div>
          <div className="eyebrow">Parents &amp; Guardians · Review</div>
          <h1>Review parent record merge</h1>
          <p>Check every linked student and contact number before confirming the merge.</p>
        </div>
        <div className="action-row">
          <Link className="button secondary" href="/guardians/merge">Back to search</Link>
        </div>
      </div>

      {params.error ? <div className="notice error">{params.error}</div> : null}
      {phoneError ? <div className="notice error">The phone-number records could not be loaded. Refresh and try again before merging.</div> : null}
      {linksError ? <div className="notice error">The linked-student records could not be loaded. Refresh and try again before merging.</div> : null}
      {studentError ? <div className="notice error">Student details could not be loaded. Refresh and try again before merging.</div> : null}

      <div className="notice">
        The retained record keeps its name and main profile. Student links and distinct mobile numbers from the other records will be transferred. Missing contact details will be filled where possible; conflicting details will be preserved in the retained record's merge history and the audit log. The duplicate parent profiles will then be removed, with their original profile, phone and student-link details retained in the audit history.
      </div>

      {distinctPortalAccounts.size > 1 ? (
        <div className="notice error">
          These records are connected to more than one separate parent portal account. They cannot be merged automatically because that could disrupt a parent's login. Resolve the portal accounts first, then try again.
        </div>
      ) : null}

      <section className="grid-2">
        {guardians.map((guardian: any) => {
          const children = childrenByGuardian.get(guardian.id) || [];
          const phones = phonesByGuardian.get(guardian.id) || [];
          return (
            <div className="card" key={guardian.id}>
              <h2 className="section-title">{guardian.full_name}</h2>
              <div className="muted">{guardian.email || "No email recorded"} · {guardian.status}</div>
              <p>{guardian.address || guardian.city || "No address recorded"}</p>
              <div className="field">
                <label>Mobile number(s)</label>
                {phones.length ? (
                  phones.map((phone: any) => (
                    <div key={phone.phone_number}>
                      {localPhone(phone.phone_number)}
                      <span className="muted"> · {phone.is_primary ? "Primary" : phone.label || "Alternative"}</span>
                    </div>
                  ))
                ) : (
                  <div>{guardian.mobile || "—"}</div>
                )}
                {guardian.whatsapp_number ? <div className="muted">WhatsApp: {guardian.whatsapp_number}</div> : null}
              </div>
              <div className="field">
                <label>Linked students ({children.length})</label>
                {children.length ? (
                  children.map((child: any) => (
                    <div key={child.id}>
                      <strong>{child.fullName}</strong>
                      <div className="muted">
                        {[child.admission_number, child.classLabel, child.relation].filter(Boolean).join(" · ")}
                      </div>
                    </div>
                  ))
                ) : (
                  <div className="muted">No linked students</div>
                )}
              </div>
              <div>
                {guardian.user_id ? <span className="tag">Parent portal account linked</span> : <span className="tag gray">No portal account</span>}
              </div>
            </div>
          );
        })}
      </section>

      <div className="card">
        <h2 className="section-title">Merge summary</h2>
        <div className="cards cards-three">
          <div className="metric-card"><span className="metric-kicker">Records selected</span><strong>{guardians.length}</strong></div>
          <div className="metric-card"><span className="metric-kicker">Unique linked students</span><strong>{uniqueStudentCount}</strong></div>
          <div className="metric-card"><span className="metric-kicker">Distinct mobile numbers</span><strong>{new Set((phoneRows || []).map((phone: any) => phone.phone_number)).size}</strong></div>
        </div>
      </div>

      {canMerge ? (
        <form className="form-card" action={mergeGuardianRecordsAction}>
          <h2 className="section-title">Choose the record to retain</h2>
          {guardianIds.map((id) => <input key={id} type="hidden" name="guardian_ids" value={id} />)}
          <div className="field">
            <label>Retained parent / guardian record</label>
            <select name="keep_guardian_id" defaultValue="" required>
              <option value="" disabled>Select the record to keep</option>
              {guardians.map((guardian: any) => (
                <option key={guardian.id} value={guardian.id}>
                  {guardian.full_name} · {childrenByGuardian.get(guardian.id)?.length || 0} linked student(s)
                </option>
              ))}
            </select>
          </div>
          <div className="notice">
            Student profiles, admission numbers, fee balances, payments, attendance and academic records will not be merged or deleted. Only the duplicate parent profiles and their parent-to-student links are consolidated.
          </div>
          <div className="field">
            <label>
              <input type="checkbox" name="confirm_merge" value="yes" required />
              I confirm these records belong to the same parent or guardian and I have reviewed the students and contact numbers.
            </label>
          </div>
          <button className="button" type="submit">Confirm and merge records</button>
        </form>
      ) : (
        <div className="notice error">The merge is unavailable until all selected records and linked data can be verified.</div>
      )}
    </>
  );
}
