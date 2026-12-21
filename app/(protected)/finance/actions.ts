"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireProfile } from "@/lib/auth";
import { createAdminClient } from "@/lib/supabase/admin";
import { formatStudentNames, normalizeGhanaPhone } from "@/lib/sms/recipients";
import { getSmsSender, SmsOnlineGhError, submitSmsBatch } from "@/lib/sms/smsonlinegh";

function value(formData: FormData, key: string) {
  return String(formData.get(key) || "").trim();
}


type FeePaymentSmsStatus =
  | "submitted"
  | "delivered"
  | "partial"
  | "failed"
  | "unknown"
  | "skipped"
  | "preview";

function feeSmsProviderStatus(label: string | undefined): "submitted" | "delivered" | "failed" {
  const normalized = String(label || "").toUpperCase();
  if (normalized.includes("DELIVERED")) return "delivered";
  if (
    normalized.includes("FAILED") ||
    normalized.includes("REJECT") ||
    normalized.includes("INVALID") ||
    normalized.includes("EXPIRED")
  ) {
    return "failed";
  }
  return "submitted";
}

function aggregateFeeSmsStatus(
  statuses: string[],
): "submitted" | "partial" | "delivered" | "failed" {
  if (statuses.length && statuses.every((status) => status === "delivered")) return "delivered";
  if (statuses.length && statuses.every((status) => status === "failed")) return "failed";
  if (statuses.some((status) => status === "failed")) return "partial";
  return "submitted";
}

/**
 * Sends a receipt confirmation only after record_fee_payment has committed.
 * The payment UUID is the SMS idempotency key, so a repeated invocation will
 * reuse the existing audit batch instead of sending a second confirmation.
 */
async function sendFeePaymentConfirmation(args: {
  paymentId: string;
  schoolId: string;
  userId: string;
}): Promise<{ status: FeePaymentSmsStatus; recipientCount: number }> {
  // Preview and local deployments must never send real messages to parents.
  if (process.env.VERCEL_ENV !== "production") {
    return { status: "preview", recipientCount: 0 };
  }

  let audit: ReturnType<typeof createAdminClient>;
  try {
    audit = createAdminClient();
  } catch {
    return { status: "failed", recipientCount: 0 };
  }

  let batchId: string | null = null;
  let providerAccepted = false;
  let recipientCount = 0;

  try {
    const { data: existingBatch, error: existingError } = await audit
      .from("sms_message_batches")
      .select("id,status,recipient_count")
      .eq("school_id", args.schoolId)
      .eq("created_by", args.userId)
      .eq("idempotency_key", args.paymentId)
      .maybeSingle();

    if (existingError) throw new Error(existingError.message);
    if (existingBatch) {
      return {
        status: existingBatch.status === "submitting"
          ? "unknown"
          : (existingBatch.status as FeePaymentSmsStatus),
        recipientCount: Number(existingBatch.recipient_count) || 0,
      };
    }

    const { data: payment, error: paymentError } = await audit
      .from("fee_payments")
      .select("id,student_id,amount,payment_date,receipt_no")
      .eq("school_id", args.schoolId)
      .eq("id", args.paymentId)
      .maybeSingle();

    if (paymentError || !payment) {
      throw new Error(paymentError?.message || "The saved payment could not be verified for SMS confirmation.");
    }

    const [
      { data: student, error: studentError },
      { data: links, error: linksError },
    ] = await Promise.all([
      audit
        .from("students")
        .select("first_name,middle_name,last_name")
        .eq("school_id", args.schoolId)
        .eq("id", payment.student_id)
        .maybeSingle(),
      audit
        .from("student_guardians")
        .select("guardian_id")
        .eq("school_id", args.schoolId)
        .eq("student_id", payment.student_id),
    ]);

    if (studentError) throw new Error(studentError.message);
    if (linksError) throw new Error(linksError.message);

    const guardianIds = Array.from(
      new Set((links || []).map((link: { guardian_id: string }) => link.guardian_id)),
    );
    if (!guardianIds.length) return { status: "skipped", recipientCount: 0 };

    const { data: guardians, error: guardiansError } = await audit
      .from("guardians")
      .select("id,full_name,mobile,whatsapp_number")
      .eq("school_id", args.schoolId)
      .eq("status", "active")
      .in("id", guardianIds);

    if (guardiansError) throw new Error(guardiansError.message);
    if (!guardians?.length) return { status: "skipped", recipientCount: 0 };

    const activeGuardianIds = guardians.map((guardian: { id: string }) => guardian.id);
    const { data: phoneRows, error: phoneError } = await audit
      .from("guardian_phone_numbers")
      .select("guardian_id,phone_number,label,is_primary")
      .eq("school_id", args.schoolId)
      .in("guardian_id", activeGuardianIds)
      .order("is_primary", { ascending: false })
      .order("label", { ascending: true });

    if (phoneError) throw new Error(phoneError.message);

    const recipientMap = new Map<
      string,
      { guardianIds: Set<string>; guardianNames: Set<string> }
    >();

    for (const guardian of guardians as Array<{
      id: string;
      full_name: string | null;
      mobile: string | null;
      whatsapp_number: string | null;
    }>) {
      const storedNumbers = (phoneRows || [])
        .filter((row: { guardian_id: string }) => row.guardian_id === guardian.id)
        .map((row: { phone_number: string }) => normalizeGhanaPhone(row.phone_number))
        .filter((phone: string | null): phone is string => Boolean(phone));

      // Older guardian records may not yet have rows in the separate phone table.
      // Use both valid legacy contacts in that case, without sending duplicates.
      const fallbackNumbers = [
        normalizeGhanaPhone(guardian.mobile),
        normalizeGhanaPhone(guardian.whatsapp_number),
      ].filter((phone): phone is string => Boolean(phone));

      const numbers = Array.from(new Set(storedNumbers.length ? storedNumbers : fallbackNumbers));
      for (const phone of numbers) {
        let recipient = recipientMap.get(phone);
        if (!recipient) {
          recipient = { guardianIds: new Set<string>(), guardianNames: new Set<string>() };
          recipientMap.set(phone, recipient);
        }
        recipient.guardianIds.add(guardian.id);
        if (guardian.full_name?.trim()) recipient.guardianNames.add(guardian.full_name.trim());
      }
    }

    if (!recipientMap.size) return { status: "skipped", recipientCount: 0 };

    const studentName = [
      student?.first_name,
      student?.middle_name,
      student?.last_name,
    ].filter(Boolean).join(" ").trim() || "your ward";
    const message =
      "Dear Parent/Guardian, ATIS confirms receipt of GHS " +
      Number(payment.amount).toFixed(2) +
      " for " + studentName +
      ". Receipt No: " + payment.receipt_no +
      ". Date: " + payment.payment_date +
      ". Thank you.";

    if (message.length > 1000) throw new Error("The payment confirmation message is too long.");

    const senderId = getSmsSender("fee");
    const recipientMessages = Array.from(recipientMap.entries()).map(([phone, details]) => ({
      phone,
      guardianIds: Array.from(details.guardianIds),
      guardianName: details.guardianNames.size
        ? formatStudentNames(Array.from(details.guardianNames))
        : "Parent/Guardian",
    }));

    recipientCount = recipientMessages.length;

    const { data: batch, error: batchError } = await audit
      .from("sms_message_batches")
      .insert({
        school_id: args.schoolId,
        category: "fee",
        sender_id: senderId,
        message_template: "Automatic fee payment confirmation",
        recipient_count: recipientCount,
        status: "submitting",
        idempotency_key: args.paymentId,
        created_by: args.userId,
      })
      .select("id")
      .single();

    if (batchError || !batch) {
      const { data: racedBatch } = await audit
        .from("sms_message_batches")
        .select("id,status,recipient_count")
        .eq("school_id", args.schoolId)
        .eq("created_by", args.userId)
        .eq("idempotency_key", args.paymentId)
        .maybeSingle();

      if (racedBatch) {
        return {
          status: racedBatch.status === "submitting"
            ? "unknown"
            : (racedBatch.status as FeePaymentSmsStatus),
          recipientCount: Number(racedBatch.recipient_count) || 0,
        };
      }
      throw new Error(batchError?.message || "The SMS audit batch could not be created.");
    }

    batchId = batch.id;

    const recipientRows = recipientMessages.map((recipient) => ({
      school_id: args.schoolId,
      batch_id: batchId,
      guardian_ids: recipient.guardianIds,
      student_ids: [payment.student_id],
      guardian_name: recipient.guardianName,
      student_names: studentName,
      phone_number: recipient.phone,
      balance: null,
      message_body: message,
      status: "queued",
    }));

    const { data: insertedRecipients, error: recipientInsertError } = await audit
      .from("sms_message_recipients")
      .insert(recipientRows)
      .select("id,phone_number");

    if (recipientInsertError || !insertedRecipients?.length) {
      throw new Error(recipientInsertError?.message || "The SMS recipient audit records could not be saved.");
    }

    const providerResponse = await submitSmsBatch({
      category: "fee",
      text: message,
      destinations: recipientMessages.map((recipient) => recipient.phone),
    });
    providerAccepted = true;

    const providerByPhone = new Map<string, (typeof providerResponse.destinations)[number]>();
    for (const destination of providerResponse.destinations) {
      const phone = normalizeGhanaPhone(destination.to || destination.number);
      if (phone) providerByPhone.set(phone, destination);
    }

    const now = new Date().toISOString();
    const recipientUpdates = insertedRecipients.map((inserted: { id: string; phone_number: string }) => {
      const providerDestination = providerByPhone.get(
        normalizeGhanaPhone(inserted.phone_number) || "",
      );
      const label = providerDestination?.status?.label || null;
      const status = feeSmsProviderStatus(label || undefined);
      const statusId = Number(providerDestination?.status?.id);

      return {
        id: inserted.id,
        status,
        values: {
          status,
          provider_destination_id:
            providerDestination?.messageId || providerDestination?.id || null,
          provider_status_id: Number.isFinite(statusId) ? statusId : null,
          provider_status_label: label,
          message_count: Number(providerDestination?.messageCount) || null,
          submitted_at: status === "failed" ? null : now,
          delivered_at: status === "delivered" ? now : null,
          error_message: status === "failed" ? label || "Provider rejected this destination." : null,
        },
      };
    });

    const recipientUpdateResults = await Promise.all(
      recipientUpdates.map((item) =>
        audit
          .from("sms_message_recipients")
          .update({ ...item.values, updated_at: now })
          .eq("id", item.id)
          .eq("school_id", args.schoolId),
      ),
    );
    const failedRecipientUpdate = recipientUpdateResults.find((result) => result.error);
    if (failedRecipientUpdate?.error) throw new Error(failedRecipientUpdate.error.message);

    const batchStatus = aggregateFeeSmsStatus(
      recipientUpdates.map((item) => item.status),
    );
    const { error: batchUpdateError } = await audit
      .from("sms_message_batches")
      .update({
        provider_batch_id: providerResponse.batchId,
        status: batchStatus,
        submitted_at: now,
        error_message: null,
      })
      .eq("id", batchId)
      .eq("school_id", args.schoolId);

    if (batchUpdateError) throw new Error(batchUpdateError.message);

    return { status: batchStatus, recipientCount };
  } catch (error) {
    const disposition = error instanceof SmsOnlineGhError
      ? error.disposition
      : providerAccepted
        ? "unknown"
        : "failed";
    const errorMessage = error instanceof Error
      ? error.message.slice(0, 500)
      : "The confirmation SMS could not be submitted.";

    if (batchId) {
      try {
        await audit
          .from("sms_message_recipients")
          .update({
            status: disposition,
            error_message: errorMessage,
            updated_at: new Date().toISOString(),
          })
          .eq("batch_id", batchId)
          .eq("school_id", args.schoolId);
        await audit
          .from("sms_message_batches")
          .update({ status: disposition, error_message: errorMessage })
          .eq("id", batchId)
          .eq("school_id", args.schoolId);
      } catch {
        // Preserve the payment result even if the SMS audit update also fails.
      }
    }

    return { status: disposition, recipientCount };
  }
}

export async function saveFeeItemAction(formData: FormData) {
  const { supabase } = await requireProfile(["admin", "supervisor", "accountant"]);

  const payload = {
    term_id: value(formData, "term_id"),
    class_id: value(formData, "class_id"),
    applies_to_all_students: formData.get("applies_to_all_students") === "on",
    fee_name: value(formData, "fee_name"),
    fee_category: value(formData, "fee_category") || "school_fee",
    amount: value(formData, "amount"),
    due_date: value(formData, "due_date"),
    is_concession_eligible: formData.get("is_concession_eligible") === "on",
    is_active: true,
    notes: value(formData, "notes"),
  };

  const { error } = await supabase.rpc("save_fee_item", { p_payload: payload });
  if (error) redirect("/finance/fees?error=" + encodeURIComponent(error.message));

  revalidatePath("/finance");
  revalidatePath("/finance/fees");
  revalidatePath("/finance/balances");
  redirect("/finance/fees?ok=Fee+item+saved.");
}

export async function recordFeePaymentAction(formData: FormData) {
  const { supabase, user, profile } = await requireProfile(["admin", "supervisor", "accountant", "clerk"]);

  const studentId = value(formData, "student_id");
  const termId = value(formData, "term_id");
  const amount = Number(value(formData, "amount"));
  const feeItemId = value(formData, "fee_item_id");

  const { error: allocationReadyError } = await supabase
    .from("student_fee_arrears_summary")
    .select("student_id")
    .eq("student_id", studentId)
    .maybeSingle();

  if (allocationReadyError) {
    redirect(
      "/finance/payments?error=" +
        encodeURIComponent("Payment posting is disabled until the historical arrears allocation migration is applied and balances can be verified."),
    );
  }

  const { data, error } = await supabase.rpc("record_fee_payment", {
    p_student_id: studentId,
    p_term_id: termId,
    p_amount: amount,
    p_payment_method: value(formData, "payment_method") || null,
    p_reference: value(formData, "reference") || null,
    p_remarks: value(formData, "remarks") || null,
    p_fee_item_id: feeItemId || null,
  });

  if (error) {
    redirect("/finance/payments?error=" + encodeURIComponent(error.message));
  }

  const paymentId = String(data || "");
  const smsResult = paymentId
    ? await sendFeePaymentConfirmation({
        paymentId,
        schoolId: profile.school_id,
        userId: user.id,
      })
    : { status: "failed" as const, recipientCount: 0 };

  revalidatePath("/finance");
  revalidatePath("/finance/payments");
  revalidatePath("/finance/balances");
  revalidatePath("/finance/student/" + studentId);
  revalidatePath("/communications");
  revalidatePath("/results");

  const smsQuery =
    "&sms=" + encodeURIComponent(smsResult.status) +
    (smsResult.recipientCount ? "&smsCount=" + smsResult.recipientCount : "");
  redirect("/finance/receipt/" + paymentId + "?ok=Payment+recorded." + smsQuery);
}

export async function reverseFeePaymentAction(formData: FormData) {
  const { supabase } = await requireProfile(["admin", "supervisor", "accountant"]);

  const paymentId = value(formData, "payment_id");
  const reason = value(formData, "reason");
  const { data: payment } = await supabase
    .from("fee_payment_summary")
    .select("student_id")
    .eq("id", paymentId)
    .maybeSingle();

  const { error } = await supabase.rpc("reverse_fee_payment", {
    p_payment_id: paymentId,
    p_reason: reason,
  });

  if (error) {
    redirect("/finance/receipt/" + paymentId + "?error=" + encodeURIComponent(error.message));
  }

  revalidatePath("/finance");
  revalidatePath("/finance/payments");
  revalidatePath("/finance/balances");
  if (payment?.student_id) revalidatePath("/finance/student/" + payment.student_id);
  revalidatePath("/finance/receipt/" + paymentId);
  redirect("/finance/receipt/" + paymentId + "?ok=Payment+reversed.");
}

export async function saveFeeAdjustmentAction(formData: FormData) {
  const { supabase } = await requireProfile(["admin", "supervisor", "accountant"]);

  const studentId = value(formData, "student_id");
  const termId = value(formData, "term_id");

  const payload = {
    student_id: studentId,
    term_id: termId,
    fee_item_id: value(formData, "fee_item_id"),
    adjustment_type: value(formData, "adjustment_type") || "discount",
    calculation_type: value(formData, "calculation_type") || "amount",
    adjustment_value: value(formData, "adjustment_value"),
    reason: value(formData, "reason"),
  };

  const { error } = await supabase.rpc("save_fee_adjustment", { p_payload: payload });
  if (error) {
    redirect(
      "/finance/student/" +
        studentId +
        "?term=" +
        encodeURIComponent(termId) +
        "&error=" +
        encodeURIComponent(error.message),
    );
  }

  revalidatePath("/finance");
  revalidatePath("/finance/balances");
  revalidatePath("/finance/student/" + studentId);
  redirect(
    "/finance/student/" +
      studentId +
      "?term=" +
      encodeURIComponent(termId) +
      "&ok=Adjustment+saved.",
  );
}


export async function updateFeeItemAction(formData: FormData) {
  const { supabase } = await requireProfile(["admin", "supervisor", "accountant"]);
  const feeItemId = value(formData, "fee_item_id");

  const payload = {
    term_id: value(formData, "term_id"),
    class_id: value(formData, "class_id"),
    applies_to_all_students: formData.get("applies_to_all_students") === "on",
    fee_name: value(formData, "fee_name"),
    fee_category: value(formData, "fee_category") || "school_fee",
    amount: value(formData, "amount"),
    due_date: value(formData, "due_date"),
    is_concession_eligible: formData.get("is_concession_eligible") === "on",
    is_active: formData.get("is_active") === "on",
    notes: value(formData, "notes"),
  };

  const { error } = await supabase.rpc("update_fee_item", {
    p_fee_item_id: feeItemId,
    p_payload: payload,
  });

  if (error) {
    redirect(
      "/finance/fees/" + feeItemId + "/edit?error=" + encodeURIComponent(error.message),
    );
  }

  revalidatePath("/finance");
  revalidatePath("/finance/fees");
  revalidatePath("/finance/balances");
  revalidatePath("/results");
  redirect("/finance/fees?ok=" + encodeURIComponent("Fee item updated."));
}
