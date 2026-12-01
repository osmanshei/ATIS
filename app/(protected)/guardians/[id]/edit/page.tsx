import Link from "next/link";
import { notFound } from "next/navigation";
import { requireProfile } from "@/lib/auth";
import { updateGuardianAction } from "../../actions";

export default async function EditGuardianPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ error?: string; warning?: string }>;
}) {
  const { id } = await params;
  const query = await searchParams;
  const { supabase, profile } = await requireProfile(["admin", "supervisor"]);

  const [{ data: guardian, error }, { data: links }] = await Promise.all([
    supabase
      .from("guardians")
      .select(
        "id,full_name,email,mobile,whatsapp_number,occupation,address,city,country,nationality,preferred_language,preferred_contact_method,status,employer,job_title,work_email,work_phone",
      )
      .eq("school_id", profile.school_id)
      .eq("id", id)
      .maybeSingle(),
    supabase
      .from("student_guardian_role_directory")
      .select("student_id,relation,is_primary_contact")
      .eq("school_id", profile.school_id)
      .eq("guardian_id", id),
  ]);

  if (error || !guardian) notFound();

  const studentIds = Array.from(new Set((links || []).map((link: any) => link.student_id)));
  const { data: students } = studentIds.length
    ? await supabase
        .from("student_role_directory")
        .select("id,admission_number,first_name,middle_name,last_name,class_name,section")
        .eq("school_id", profile.school_id)
        .in("id", studentIds)
    : { data: [], error: null };

  const studentMap = new Map(
    (students || []).map((student: any) => [
      student.id,
      {
        ...student,
        fullName: [student.first_name, student.middle_name, student.last_name].filter(Boolean).join(" "),
        className: [student.class_name, student.section].filter(Boolean).join(" / "),
      },
    ]),
  );

  const linkedStudents = (links || []).flatMap((link: any) => {
    const student = studentMap.get(link.student_id);
    return student ? [{ ...student, relation: link.relation, isPrimary: link.is_primary_contact }] : [];
  });

  return (
    <>
      <div className="page-head">
        <div>
          <div className="eyebrow">Parents &amp; Guardians</div>
          <h1>Edit Contact Details</h1>
          <p>{guardian.full_name}</p>
        </div>
        <div className="action-row">
          <Link className="button secondary" href={"/guardians/" + id}>View record</Link>
          <Link className="button secondary" href="/guardians">Back to contacts</Link>
        </div>
      </div>

      {query.error ? <div className="notice error">{query.error}</div> : null}
      {query.warning ? <div className="notice error">{query.warning}</div> : null}

      <div className="notice">
        This is one shared guardian record. Updating a phone number or email here updates the contact used for every linked student and future SMS reminders. It does not change the parent's ATIS username or password.
      </div>

      <form className="form-card" action={updateGuardianAction}>
        <input type="hidden" name="guardian_id" value={guardian.id} />

        <h2 className="section-title">Main contact details</h2>
        <div className="form-grid">
          <div className="field">
            <label>Full name *</label>
            <input name="full_name" defaultValue={guardian.full_name || ""} required maxLength={160} />
          </div>
          <div className="field">
            <label>Mobile phone</label>
            <input name="mobile" type="tel" defaultValue={guardian.mobile || ""} maxLength={40} />
            <small className="muted">Example: 024 123 4567 or +233 24 123 4567.</small>
          </div>
          <div className="field">
            <label>WhatsApp number</label>
            <input name="whatsapp_number" type="tel" defaultValue={guardian.whatsapp_number || ""} maxLength={40} />
            <small className="muted">Enter a separate number if WhatsApp is not on the main phone.</small>
          </div>
          <div className="field">
            <label>Email address</label>
            <input name="email" type="email" defaultValue={guardian.email || ""} maxLength={254} />
          </div>
          <div className="field">
            <label>Preferred contact method</label>
            <input
              name="preferred_contact_method"
              defaultValue={guardian.preferred_contact_method || ""}
              placeholder="e.g. SMS, WhatsApp, phone call or email"
              maxLength={50}
            />
          </div>
          <div className="field">
            <label>Preferred language</label>
            <input name="preferred_language" defaultValue={guardian.preferred_language || ""} maxLength={50} />
          </div>
        </div>

        <h2 className="section-title">Address &amp; personal details</h2>
        <div className="form-grid">
          <div className="field">
            <label>Occupation</label>
            <input name="occupation" defaultValue={guardian.occupation || ""} maxLength={120} />
          </div>
          <div className="field">
            <label>Nationality</label>
            <input name="nationality" defaultValue={guardian.nationality || ""} maxLength={80} />
          </div>
          <div className="field">
            <label>Address</label>
            <input name="address" defaultValue={guardian.address || ""} maxLength={250} />
          </div>
          <div className="field">
            <label>City / Town</label>
            <input name="city" defaultValue={guardian.city || ""} maxLength={100} />
          </div>
          <div className="field">
            <label>Country</label>
            <input name="country" defaultValue={guardian.country || "Ghana"} maxLength={100} />
          </div>
          <div className="field">
            <label>Record status</label>
            <input value={guardian.status || "active"} readOnly />
            <small className="muted">Contact editing does not change the parent's account status.</small>
          </div>
        </div>

        <h2 className="section-title">Work contact details</h2>
        <div className="form-grid">
          <div className="field">
            <label>Employer</label>
            <input name="employer" defaultValue={guardian.employer || ""} maxLength={150} />
          </div>
          <div className="field">
            <label>Job title</label>
            <input name="job_title" defaultValue={guardian.job_title || ""} maxLength={120} />
          </div>
          <div className="field">
            <label>Work email</label>
            <input name="work_email" type="email" defaultValue={guardian.work_email || ""} maxLength={254} />
          </div>
          <div className="field">
            <label>Work phone</label>
            <input name="work_phone" type="tel" defaultValue={guardian.work_phone || ""} maxLength={40} />
          </div>
        </div>

        <div className="action-row">
          <button className="button" type="submit">Save Contact Changes</button>
          <Link className="button secondary" href={"/guardians/" + id}>Cancel</Link>
        </div>
      </form>

      <section className="card">
        <div className="page-head">
          <div>
            <h2 className="section-title">Students linked to this guardian</h2>
            <p className="muted">Confirm the linked students before changing shared contact information.</p>
          </div>
          <span className="tag">{linkedStudents.length} students</span>
        </div>
        <div className="table-wrap">
          <table>
            <thead>
              <tr><th>Admission No.</th><th>Student</th><th>Class</th><th>Relationship</th><th>Contact role</th></tr>
            </thead>
            <tbody>
              {linkedStudents.map((student: any) => (
                <tr key={student.id}>
                  <td>{student.admission_number || "—"}</td>
                  <td><strong>{student.fullName}</strong></td>
                  <td>{student.className || "Unassigned"}</td>
                  <td>{student.relation || "Guardian"}</td>
                  <td>{student.isPrimary ? "Primary contact" : "Additional contact"}</td>
                </tr>
              ))}
              {!linkedStudents.length ? (
                <tr><td colSpan={5} className="muted">No students are linked to this contact.</td></tr>
              ) : null}
            </tbody>
          </table>
        </div>
      </section>
    </>
  );
}
