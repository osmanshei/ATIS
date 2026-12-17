import "server-only";

import { createHash } from "node:crypto";

export type SmsCategory = "fee" | "general";

export type SmsRecipientPreview = {
  key: string;
  guardianName: string;
  phoneMasked: string;
  phoneLabel: string;
  studentNames: string;
  classNames: string;
  balance: number;
};

export type SmsRecipientRecord = SmsRecipientPreview & {
  phone: string;
  guardianIds: string[];
  studentIds: string[];
  values: {
    guardian: string;
    students: string;
    balance: string;
    class: string;
  };
};

export type SmsRecipientLoadResult = {
  recipients: SmsRecipientRecord[];
  skippedNoPhone: number;
};

export const DEFAULT_FEE_REMINDER_TEMPLATE =
  "Dear {$guardian}, our records show that {$students} have outstanding fees of GHS {$balance} for {$term}. Kindly contact the ATIS office to arrange payment. Thank you.";

type StudentRow = {
  id: string;
  first_name: string;
  middle_name: string | null;
  last_name: string;
  class_id: string | null;
  class_name: string | null;
  section: string | null;
  status: string;
};

type LinkRow = {
  student_id: string;
  guardian_id: string;
};

type GuardianRow = {
  id: string;
  full_name: string;
  mobile: string | null;
  whatsapp_number: string | null;
};

type GuardianPhoneRow = {
  guardian_id: string;
  phone_number: string;
  label: string;
  is_primary: boolean;
};

type FeeRow = {
  student_id: string;
  class_id: string | null;
  outstanding_balance: number | string | null;
};

type ArrearsRow = {
  student_id: string;
  class_id: string | null;
  remaining_arrears: number | string | null;
};

type QueryPage<T> = {
  data: T[] | null;
  error: { message: string } | null;
};

async function fetchPaged<T>(
  queryPage: (from: number, to: number) => PromiseLike<QueryPage<T>>,
): Promise<T[]> {
  const pageSize = 500;
  const rows: T[] = [];

  for (let from = 0; from < 20000; from += pageSize) {
    const { data, error } = await queryPage(from, from + pageSize - 1);
    if (error) throw new Error(error.message || "Unable to load SMS recipients.");
    const page = data || [];
    rows.push(...page);
    if (page.length < pageSize) return rows;
  }

  throw new Error("The recipient list is larger than the supported first-release limit.");
}

export function normalizeGhanaPhone(value: string | null | undefined): string | null {
  const digits = String(value || "").replace(/\D/g, "");

  if (digits.length === 12 && digits.startsWith("233") && /^[25]/.test(digits.slice(3))) {
    return digits;
  }
  if (digits.length === 10 && /^0[25]/.test(digits)) {
    return "233" + digits.slice(1);
  }
  if (digits.length === 9 && /^[25]/.test(digits)) {
    return "233" + digits;
  }

  return null;
}

/**
 * Splits manually entered or imported contact text without splitting the
 * spaces commonly used inside a formatted Ghana mobile number.
 */
export function splitGhanaPhoneCandidates(value: string | null | undefined): string[] {
  return String(value || "")
    .split(/\s*\b(?:or|and)\b\s*|[,;\r\n/|&]+/i)
    .map((candidate) => candidate.trim())
    .filter(Boolean);
}

export function maskGhanaPhone(value: string): string {
  const local = value.startsWith("233") ? "0" + value.slice(3) : value;
  if (local.length !== 10) return "••••" + local.slice(-4);
  return local.slice(0, 3) + "•••" + local.slice(-3);
}

export function smsRecipientKey(phone: string): string {
  return createHash("sha256").update(phone).digest("hex").slice(0, 32);
}

export function formatStudentNames(names: string[]): string {
  const unique = Array.from(new Set(names.map((name) => name.trim()).filter(Boolean)));
  if (unique.length <= 1) return unique[0] || "your ward";
  if (unique.length === 2) return unique[0] + " and " + unique[1];
  return unique.slice(0, -1).join(", ") + " and " + unique[unique.length - 1];
}

export function extractTemplateVariables(template: string): string[] {
  return Array.from(template.matchAll(/\{\$([A-Za-z_][A-Za-z0-9_]*)\}/g)).map((match) => match[1]);
}

export function renderFeeReminder(template: string, values: Record<string, string>): string {
  return template.replace(/\{\$([A-Za-z_][A-Za-z0-9_]*)\}/g, (_match, name: string) => values[name] || "");
}

function studentName(student: StudentRow): string {
  return [student.first_name, student.middle_name, student.last_name].filter(Boolean).join(" ").trim();
}

export async function loadSmsRecipients(
  supabase: any,
  args: {
    schoolId: string;
    category: SmsCategory;
    termId?: string;
    classId?: string;
  },
): Promise<SmsRecipientLoadResult> {
  if (args.category === "fee" && !args.termId) {
    throw new Error("Select a term before loading fee reminder recipients.");
  }

  const activeStudents = await fetchPaged<StudentRow>((from, to) => {
    let query = supabase
      .from("student_role_directory")
      .select("id,first_name,middle_name,last_name,class_id,class_name,section,status")
      .eq("school_id", args.schoolId)
      .eq("status", "active")
      .order("first_name")
      .range(from, to);

    if (args.classId) query = query.eq("class_id", args.classId);
    return query;
  });

  const studentMap = new Map(activeStudents.map((student) => [student.id, student]));
  const dueByStudent = new Map<string, number>();

  if (args.category === "fee") {
    const feeRows = await fetchPaged<FeeRow>((from, to) => {
      let query = supabase
        .from("finance_student_summary")
        .select("student_id,class_id,outstanding_balance")
        .eq("school_id", args.schoolId)
        .eq("term_id", args.termId)
        .range(from, to);

      if (args.classId) query = query.eq("class_id", args.classId);
      return query;
    });

    const arrearsRows = await fetchPaged<ArrearsRow>((from, to) => {
      let query = supabase
        .from("student_fee_arrears_summary")
        .select("student_id,class_id,remaining_arrears")
        .eq("school_id", args.schoolId)
        .gt("remaining_arrears", 0)
        .range(from, to);

      if (args.classId) query = query.eq("class_id", args.classId);
      return query;
    });

    for (const row of feeRows) {
      const amount = Number(row.outstanding_balance || 0);
      if (amount > 0 && studentMap.has(row.student_id)) {
        dueByStudent.set(row.student_id, (dueByStudent.get(row.student_id) || 0) + amount);
      }
    }

    for (const row of arrearsRows) {
      const amount = Number(row.remaining_arrears || 0);
      if (amount > 0 && studentMap.has(row.student_id)) {
        dueByStudent.set(row.student_id, (dueByStudent.get(row.student_id) || 0) + amount);
      }
    }
  }

  const targetStudents = args.category === "fee"
    ? activeStudents.filter((student) => (dueByStudent.get(student.id) || 0) > 0)
    : activeStudents;

  if (!targetStudents.length) return { recipients: [], skippedNoPhone: 0 };

  const targetStudentIds = new Set(targetStudents.map((student) => student.id));
  const links = await fetchPaged<LinkRow>((from, to) =>
    supabase
      .from("student_guardian_role_directory")
      .select("student_id,guardian_id")
      .eq("school_id", args.schoolId)
      .range(from, to),
  );

  const relevantLinks = links.filter((link) => targetStudentIds.has(link.student_id));
  const guardianIds = Array.from(new Set(relevantLinks.map((link) => link.guardian_id)));

  if (!guardianIds.length) return { recipients: [], skippedNoPhone: 0 };

  const guardianRows: GuardianRow[] = [];
  for (let index = 0; index < guardianIds.length; index += 150) {
    const chunk = guardianIds.slice(index, index + 150);
    const page = await fetchPaged<GuardianRow>((from, to) =>
      supabase
        .from("guardian_role_directory")
        .select("id,full_name,mobile,whatsapp_number")
        .eq("school_id", args.schoolId)
        .eq("status", "active")
        .in("id", chunk)
        .range(from, to),
    );
    guardianRows.push(...page);
  }

  const guardianMap = new Map(guardianRows.map((guardian) => [guardian.id, guardian]));
  const storedPhoneRows: GuardianPhoneRow[] = [];

  for (let index = 0; index < guardianIds.length; index += 150) {
    const chunk = guardianIds.slice(index, index + 150);
    const page = await fetchPaged<GuardianPhoneRow>((from, to) =>
      supabase
        .from("guardian_phone_numbers")
        .select("guardian_id,phone_number,label,is_primary")
        .eq("school_id", args.schoolId)
        .in("guardian_id", chunk)
        .order("is_primary", { ascending: false })
        .order("label", { ascending: true })
        .range(from, to),
    );
    storedPhoneRows.push(...page);
  }

  const phoneNumbersByGuardian = new Map<
    string,
    Array<{ phone: string; label: string }>
  >();

  for (const row of storedPhoneRows) {
    const phone = normalizeGhanaPhone(row.phone_number);
    if (!phone) continue;

    const current = phoneNumbersByGuardian.get(row.guardian_id) || [];
    if (!current.some((item) => item.phone === phone)) {
      current.push({
        phone,
        label: row.is_primary ? "Primary" : row.label || "Alternative",
      });
      phoneNumbersByGuardian.set(row.guardian_id, current);
    }
  }

  // Keep older or manually entered guardian records eligible while their
  // phone-number rows are being completed. WhatsApp remains a fallback only.
  for (const guardian of guardianRows) {
    if (phoneNumbersByGuardian.has(guardian.id)) continue;

    const mobile = normalizeGhanaPhone(guardian.mobile);
    const whatsapp = normalizeGhanaPhone(guardian.whatsapp_number);
    const fallback = mobile
      ? { phone: mobile, label: "Mobile" }
      : whatsapp
        ? { phone: whatsapp, label: "WhatsApp" }
        : null;

    if (fallback) phoneNumbersByGuardian.set(guardian.id, [fallback]);
  }

  const relevantGuardianIds = new Set(relevantLinks.map((link) => link.guardian_id));
  const skippedNoPhone = Array.from(relevantGuardianIds).filter(
    (id) => guardianMap.has(id) && !phoneNumbersByGuardian.has(id),
  ).length;

  const grouped = new Map<
    string,
    {
      phone: string;
      phoneLabels: Set<string>;
      guardianIds: Set<string>;
      guardianNames: Set<string>;
      students: Map<string, { name: string; className: string; balance: number }>;
    }
  >();

  for (const link of relevantLinks) {
    const guardian = guardianMap.get(link.guardian_id);
    const student = studentMap.get(link.student_id);
    const phoneNumbers = phoneNumbersByGuardian.get(link.guardian_id) || [];
    if (!guardian || !student || !phoneNumbers.length) continue;

    const balance = args.category === "fee" ? dueByStudent.get(student.id) || 0 : 0;
    if (args.category === "fee" && balance <= 0) continue;

    for (const contact of phoneNumbers) {
      let recipient = grouped.get(contact.phone);
      if (!recipient) {
        recipient = {
          phone: contact.phone,
          phoneLabels: new Set<string>(),
          guardianIds: new Set<string>(),
          guardianNames: new Set<string>(),
          students: new Map(),
        };
        grouped.set(contact.phone, recipient);
      }

      recipient.phoneLabels.add(contact.label);
      recipient.guardianIds.add(guardian.id);
      if (guardian.full_name.trim()) recipient.guardianNames.add(guardian.full_name.trim());
      recipient.students.set(student.id, {
        name: studentName(student),
        className: [student.class_name, student.section].filter(Boolean).join(" / "),
        balance,
      });
    }
  }

  const recipients: SmsRecipientRecord[] = Array.from(grouped.values()).map((group) => {
    const students = Array.from(group.students.entries());
    const studentNames = formatStudentNames(students.map(([, student]) => student.name));
    const classNames = Array.from(
      new Set(students.map(([, student]) => student.className).filter(Boolean)),
    ).join(", ");
    const guardianName = formatStudentNames(Array.from(group.guardianNames));
    const balance = students.reduce((sum, [, student]) => sum + student.balance, 0);
    const formattedBalance = balance.toFixed(2);
    const phoneLabels = Array.from(group.phoneLabels);

    return {
      key: smsRecipientKey(group.phone),
      guardianName,
      phoneMasked: maskGhanaPhone(group.phone),
      phoneLabel: phoneLabels.length === 1 ? phoneLabels[0] : "Shared number",
      studentNames,
      classNames,
      balance,
      phone: group.phone,
      guardianIds: Array.from(group.guardianIds),
      studentIds: students.map(([studentId]) => studentId),
      values: {
        guardian: guardianName,
        students: studentNames,
        balance: formattedBalance,
        class: classNames || "the school",
      },
    };
  });

  recipients.sort((a, b) => a.guardianName.localeCompare(b.guardianName));
  return { recipients, skippedNoPhone };
}
