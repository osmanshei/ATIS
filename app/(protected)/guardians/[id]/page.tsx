import Link from "next/link";
import { notFound } from "next/navigation";
import { requireProfile } from "@/lib/auth";
import { normalizeGhanaPhone } from "@/lib/sms/recipients";

function localPhone(value: string) {
  return value.startsWith("233") && value.length === 12 ? "0" + value.slice(3) : value;
}

function DetailField({ label, value }: { label: string; value?: string | null }) {
  return (
    <div className="field">
      <label>{label}</label>
      <div>{value || "—"}</div>
    </div>
  );
}

export default async function GuardianDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ ok?: string; warning?: string }>;
}) {
  const { id } = await params;
  const query = await searchParams;
  const { supabase, profile } = await requireProfile(["admin", "supervisor", "clerk"]);

  const [
    { data: guardian, error },
    { data: links, error: linkError },
    { data: phoneRows, error: phoneRowsError },
  ] = await Promise.all([
    supabase
      .from("guardian_role_directory")
      .select(
        "id,full_name,email,mobile,whatsapp_number,occupation,address,city,country,nationality,preferred_language,preferred_contact_method,status,employer,job_title,work_email,work_phone",
      )
      .eq("school_id", profile.school_id)
      .eq("id", id)
      .maybeSingle(),
    supabase
      .from("student_guardian_role_directory")
      .select("student_id,relation,is_primary_contact,authorized_pickup")
      .eq("school_id", profile.school_id)
      .eq("guardian_id", id),
    supabase
      .from("guardian_phone_numbers")
      .select("phone_number,label,is_primary")
      .eq("school_id", profile.school_id)
      .eq("guardian_id", id)
      .order("is_primary", { ascending: false })
      .order("created_at", { ascending: true }),
  ]);

  if (error || !guardian) notFound();

  const savedPhoneRows = phoneRows || [];
  const phoneReviewRequired = Boolean(guardian.mobile && !normalizeGhanaPhone(guardian.mobile));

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
        className: [student.class_name, student.section].filter(Boolean).join(" / "),
      },
    ]),
  );

  const linkedStudents = (links || []).flatMap((link: any) => {
    const student = studentMap.get(link.student_id);
    return student ? [{ ...student, relation: link.relation, isPrimary: link.is_primary_contact, authorizedPickup: link.authorized_pickup }] : [];
  });

  const canEdit = profile.role === "admin" || profile.role === "supervisor";

  return (
    <>
      <div className="page-head">
        <div>
          <div className="eyebrow">Parent / guardian record</div>
          <h1>{guardian.full_name}</h1>
          <p>Contact details and the students connected to this parent or guardian.</p>
        </div>
        <div className="action-row">
          {canEdit ? (
            <Link className="button" href={"/guardians/" + id + "/edit"}>Edit Contact</Link>
          ) : null}
          <Link className="button secondary" href="/guardians">Back to contacts</Link>
        </div>
      </div>

      {query.ok ? <div className="notice success">{query.ok}</div> : null}
      {query.warning ? <div className="notice error">{query.warning}</div> : null}
      {linkError ? <div className="notice error">{linkError.message}</div> : null}
      {studentError ? <div className="notice error">{studentError.message}</div> : null}
      {phoneRowsError ? <div className="notice error">The separate mobile-number list could not be loaded.</div> : null}
      {phoneReviewRequired ? (
        <div className="notice error">The imported mobile value needs manual review before it can be used for SMS.</div>
      ) : null}

      <section className="card">
        <h2 className="section-title">Contact information</h2>
        <div className="form-grid">
          <DetailField label="Full name" value={guardian.full_name} />
          <div className="field">
            <label>Mobile phone numbers</label>
            <div>
              {savedPhoneRows.length ? (
                savedPhoneRows.map((phone: any) => (
                  <div key={phone.phone_number}>
                    {localPhone(phone.phone_number)} <span className="muted">· {phone.is_primary ? "Primary" : phone.label || "Alternative"}</span>
                  </div>
                ))
              ) : (
                <div>{guardian.mobile || "—"}</div>
              )}
            </div>
          </div>
          <DetailField label="WhatsApp number" value={guardian.whatsapp_number} />
          <DetailField label="Email address" value={guardian.email} />
          <DetailField label="Preferred contact method" value={guardian.preferred_contact_method} />
          <DetailField label="Preferred language" value={guardian.preferred_language} />
        </div>
      </section>

      <section className="card">
        <h2 className="section-title">Address &amp; personal details</h2>
        <div className="form-grid">
          <DetailField label="Address" value={guardian.address} />
          <DetailField label="City / Town" value={guardian.city} />
          <DetailField label="Country" value={guardian.country} />
          <DetailField label="Nationality" value={guardian.nationality} />
          <DetailField label="Occupation" value={guardian.occupation} />
          <DetailField label="Record status" value={guardian.status} />
        </div>
      </section>

      {(guardian.employer || guardian.job_title || guardian.work_email || guardian.work_phone) ? (
        <section className="card">
          <h2 className="section-title">Work details</h2>
          <div className="form-grid">
            <DetailField label="Employer" value={guardian.employer} />
            <DetailField label="Job title" value={guardian.job_title} />
            <DetailField label="Work email" value={guardian.work_email} />
            <DetailField label="Work phone" value={guardian.work_phone} />
          </div>
        </section>
      ) : null}

      <section className="card">
        <div className="page-head">
          <div>
            <h2 className="section-title">Linked students</h2>
            <p className="muted">
              Changes to this guardian's contact details apply to all students linked to this record. They do not change the parent's ATIS username or password.
            </p>
          </div>
          <span className="tag">{linkedStudents.length} students</span>
        </div>
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Admission No.</th>
                <th>Student</th>
                <th>Class</th>
                <th>Relationship</th>
                <th>Contact / pickup</th>
                <th>Action</th>
              </tr>
            </thead>
            <tbody>
              {linkedStudents.map((student: any) => (
                <tr key={student.id}>
                  <td>{student.admission_number || "—"}</td>
                  <td><strong>{student.fullName}</strong></td>
                  <td>{student.className || "Unassigned"}</td>
                  <td>{student.relation || "Guardian"}</td>
                  <td>
                    {student.isPrimary ? "Primary contact" : "Additional contact"}
                    {student.authorizedPickup ? " · Authorised pickup" : ""}
                  </td>
                  <td>
                    <Link className="button secondary compact" href={"/students/" + student.id + "/edit"}>
                      Student record
                    </Link>
                  </td>
                </tr>
              ))}
              {!linkedStudents.length ? (
                <tr><td colSpan={6} className="muted">No students are linked to this contact.</td></tr>
              ) : null}
            </tbody>
          </table>
        </div>
      </section>
    </>
  );
}
