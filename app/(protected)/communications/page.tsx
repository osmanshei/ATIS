import { requireProfile } from "@/lib/auth";
import { CommunicationsClient } from "./communications-client";

export default async function CommunicationsPage() {
  const { supabase, profile } = await requireProfile([
    "admin",
    "supervisor",
    "accountant",
    "clerk",
  ]);

  const [{ data: terms }, { data: classes }, { data: school }] = await Promise.all([
    supabase
      .from("terms")
      .select("id,name,is_current,starts_on")
      .order("starts_on", { ascending: false }),
    supabase
      .from("classes")
      .select("id,class_name,section,grade_level")
      .eq("is_active", true)
      .order("grade_level", { nullsFirst: true })
      .order("class_name"),
    supabase
      .from("schools")
      .select("name,short_name")
      .eq("id", profile.school_id)
      .maybeSingle(),
  ]);

  const { data: batches, error: batchError } = await supabase
    .from("sms_message_batches")
    .select("id,category,sender_id,message_template,recipient_count,status,provider_batch_id,created_by,error_message,created_at,submitted_at,delivery_checked_at")
    .eq("school_id", profile.school_id)
    .order("created_at", { ascending: false })
    .limit(25);

  const historyRows = batches || [];
  let phoneNumbersError: { message: string } | null = null;
  if (["admin", "supervisor", "clerk"].includes(profile.role)) {
    const phoneCheck = await supabase
      .from("guardian_phone_numbers")
      .select("id")
      .eq("school_id", profile.school_id)
      .limit(1);
    phoneNumbersError = phoneCheck.error;
  }

  let recipientStatusRows: Array<{ batch_id: string; status: string }> = [];
  let recipientError: { message: string } | null = null;

  if (historyRows.length && profile.role !== "accountant") {
    const result = await supabase
      .from("sms_message_recipients")
      .select("batch_id,status")
      .eq("school_id", profile.school_id)
      .in("batch_id", historyRows.map((batch: any) => batch.id));
    recipientStatusRows = result.data || [];
    recipientError = result.error;
  }

  const statusCounts = new Map<string, Record<string, number>>();
  for (const row of recipientStatusRows) {
    const current = statusCounts.get(row.batch_id) || {};
    current[row.status] = (current[row.status] || 0) + 1;
    statusCounts.set(row.batch_id, current);
  }

  const history = historyRows.map((batch: any) => ({
    ...batch,
    statusCounts: statusCounts.get(batch.id) || {},
    canRefresh:
      profile.role === "admin" ||
      profile.role === "supervisor" ||
      (profile.role === "clerk" && batch.created_by === profile.user_id),
  }));

  const databaseReady = !batchError && !recipientError && !phoneNumbersError;
  const databaseError = batchError?.message || recipientError?.message || phoneNumbersError?.message || "";
  const currentTerm =
    (terms || []).find((term: any) => term.is_current) ||
    (terms || [])[0] ||
    null;

  return (
    <CommunicationsClient
      terms={(terms || []).map((term: any) => ({
        id: term.id,
        name: term.name,
        isCurrent: term.is_current,
      }))}
      classes={(classes || []).map((item: any) => ({
        id: item.id,
        name: item.class_name + (item.section ? " / " + item.section : ""),
      }))}
      initialTermId={currentTerm?.id || ""}
      schoolName={school?.short_name || school?.name || "ATIS"}
      history={history}
      databaseReady={databaseReady}
      databaseError={databaseError}
      canSendFee={["admin", "supervisor", "clerk"].includes(profile.role)}
      canSendGeneral={["admin", "supervisor"].includes(profile.role)}
    />
  );
}
