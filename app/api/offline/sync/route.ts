import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { APP_SESSION_COOKIE, isAppSessionValid } from "@/lib/session";

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const ATTENDANCE_STATUSES = new Set(["present", "absent", "late", "excused", "sick"]);

export async function POST(request: Request) {
  const requestOrigin = new URL(request.url).origin;
  const origin = request.headers.get("origin");
  if (!origin || origin !== requestOrigin) {
    return NextResponse.json({ ok: false, error: "Invalid request origin." }, { status: 403 });
  }

  let body: any;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ ok: false, error: "Invalid synchronisation payload." }, { status: 400 });
  }

  const operationId = String(body?.operationId || "");
  if (!UUID_PATTERN.test(operationId)) {
    return NextResponse.json({ ok: false, error: "The offline operation identifier is invalid." }, { status: 400 });
  }

  if (body?.module !== "attendance" || body?.operation !== "save_daily_attendance") {
    return NextResponse.json({ ok: false, error: "This offline operation is not supported." }, { status: 400 });
  }

  const payload = body?.payload;
  const classId = String(payload?.classId || "");
  const attendanceDate = String(payload?.attendanceDate || "");
  const expectedUpdatedAt =
    payload?.expectedUpdatedAt == null || payload.expectedUpdatedAt === ""
      ? null
      : String(payload.expectedUpdatedAt);
  const notes = payload?.notes == null ? null : String(payload.notes);
  const records = payload?.records;

  if (
    !UUID_PATTERN.test(classId) ||
    !/^\d{4}-\d{2}-\d{2}$/.test(attendanceDate) ||
    !Array.isArray(records) ||
    records.length < 1 ||
    records.length > 1000 ||
    (notes !== null && notes.length > 2000) ||
    (expectedUpdatedAt !== null && !Number.isFinite(Date.parse(expectedUpdatedAt)))
  ) {
    return NextResponse.json({ ok: false, error: "The attendance register is incomplete or invalid." }, { status: 400 });
  }

  const seen = new Set<string>();
  for (const record of records) {
    const studentId = String(record?.student_id || "");
    const status = String(record?.status || "").toLowerCase();
    const remark = record?.remark == null ? "" : String(record.remark);

    if (
      !UUID_PATTERN.test(studentId) ||
      !ATTENDANCE_STATUSES.has(status) ||
      remark.length > 500 ||
      seen.has(studentId)
    ) {
      return NextResponse.json({ ok: false, error: "One or more student attendance entries are invalid." }, { status: 400 });
    }
    seen.add(studentId);
  }

  const cookieStore = await cookies();
  const supabase = await createClient();
  const sessionToken = cookieStore.get(APP_SESSION_COOKIE)?.value;
  const { data: claimsData, error: claimsError } = await supabase.auth.getClaims();
  const claims = claimsData?.claims;
  const sessionId =
    typeof claims?.session_id === "string" ? claims.session_id : null;

  if (
    claimsError ||
    !claims?.sub ||
    !isAppSessionValid(sessionToken, sessionId)
  ) {
    return NextResponse.json({ ok: false, error: "Sign in online before synchronising offline attendance." }, { status: 401 });
  }

  const { data: userData, error: userError } = await supabase.auth.getUser();
  if (userError || !userData.user || userData.user.id !== claims.sub) {
    return NextResponse.json({ ok: false, error: "Your ATIS session is no longer valid. Sign in again." }, { status: 401 });
  }

  const { data: profile, error: profileError } = await supabase
    .from("profiles")
    .select("school_id,role,status")
    .eq("user_id", userData.user.id)
    .maybeSingle();

  if (
    profileError ||
    !profile ||
    profile.status !== "active" ||
    !["admin", "supervisor", "teacher"].includes(profile.role)
  ) {
    return NextResponse.json({ ok: false, error: "Your account is not authorised to synchronise attendance." }, { status: 403 });
  }

  const { data: savedResult, error } = await supabase.rpc("save_daily_attendance_versioned", {
    p_class_id: classId,
    p_attendance_date: attendanceDate,
    p_records: records,
    p_notes: notes,
    p_expected_updated_at: expectedUpdatedAt,
    p_operation_id: operationId,
  });

  if (error) {
    const functionNotInstalled = error.code === "PGRST202" || error.code === "42883";
    return NextResponse.json(
      { ok: false, error: functionNotInstalled ? "The attendance sync database update is not installed yet. Your entries remain saved on this device." : error.message },
      { status: functionNotInstalled ? 503 : 409 },
    );
  }

  const updatedAt =
    typeof savedResult?.updated_at === "string" ? savedResult.updated_at : null;

  if (!updatedAt || !Number.isFinite(Date.parse(updatedAt))) {
    return NextResponse.json({
      ok: false,
      error: "The server could not confirm the saved register version. Reopen the register online before making further changes.",
    }, { status: 409 });
  }

  revalidatePath("/attendance");
  revalidatePath("/attendance/reports");
  revalidatePath("/dashboard");

  return NextResponse.json({
    ok: true,
    operationId,
    updatedAt,
  });
}
