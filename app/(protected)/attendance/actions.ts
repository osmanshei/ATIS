"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireProfile } from "@/lib/auth";

function value(formData: FormData, key: string) {
  return String(formData.get(key) || "").trim();
}

export async function saveAttendanceAction(formData: FormData) {
  const { supabase } = await requireProfile(["admin", "supervisor", "teacher"]);

  const classId = value(formData, "class_id");
  const attendanceDate = value(formData, "attendance_date");
  const notes = value(formData, "notes");
  const raw = value(formData, "records_json");

  let records: unknown;
  try {
    records = JSON.parse(raw);
  } catch {
    redirect(
      `/attendance/register?class=${encodeURIComponent(classId)}&date=${encodeURIComponent(attendanceDate)}&error=Invalid+attendance+payload.`,
    );
  }

  const { error } = await supabase.rpc("save_daily_attendance", {
    p_class_id: classId,
    p_attendance_date: attendanceDate,
    p_records: records,
    p_notes: notes || null,
  });

  if (error) {
    redirect(
      `/attendance/register?class=${encodeURIComponent(classId)}&date=${encodeURIComponent(attendanceDate)}&error=${encodeURIComponent(error.message)}`,
    );
  }

  revalidatePath("/attendance");
  revalidatePath("/attendance/reports");
  revalidatePath("/dashboard");
  redirect(
    `/attendance/register?class=${encodeURIComponent(classId)}&date=${encodeURIComponent(attendanceDate)}&ok=Attendance+saved+successfully.`,
  );
}

export async function setAttendanceLockAction(formData: FormData) {
  const { supabase } = await requireProfile(["admin", "supervisor"]);

  const sessionId = value(formData, "session_id");
  const classId = value(formData, "class_id");
  const attendanceDate = value(formData, "attendance_date");
  const locked = value(formData, "locked") === "true";

  const { error } = await supabase.rpc("set_attendance_lock", {
    p_session_id: sessionId,
    p_locked: locked,
  });

  if (error) {
    redirect(
      `/attendance/register?class=${encodeURIComponent(classId)}&date=${encodeURIComponent(attendanceDate)}&error=${encodeURIComponent(error.message)}`,
    );
  }

  revalidatePath("/attendance");
  revalidatePath("/attendance/reports");
  redirect(
    `/attendance/register?class=${encodeURIComponent(classId)}&date=${encodeURIComponent(attendanceDate)}&ok=${locked ? "Attendance+locked." : "Attendance+unlocked."}`,
  );
}


/**
 * Sync one locally queued attendance submission after the browser reconnects.
 * Authentication, role checks and database permissions are re-evaluated here;
 * the browser never receives a privileged Supabase key.
 */
export async function syncOfflineAttendanceAction(input: {
  classId: string;
  attendanceDate: string;
  notes: string;
  records: unknown;
}) {
  const { supabase } = await requireProfile(["admin", "supervisor", "teacher"]);
  if (!input.classId || !/^\\d{4}-\\d{2}-\\d{2}$/.test(input.attendanceDate) || !Array.isArray(input.records)) {
    return { ok: false, error: "Invalid offline attendance submission." };
  }
  const { error } = await supabase.rpc("save_daily_attendance", {
    p_class_id: input.classId,
    p_attendance_date: input.attendanceDate,
    p_records: input.records,
    p_notes: input.notes || null,
  });
  if (error) return { ok: false, error: error.message };
  revalidatePath("/attendance");
  revalidatePath("/attendance/reports");
  revalidatePath("/dashboard");
  return { ok: true };
}
