"use server";

import { revalidatePath } from "next/cache";
import { requireProfile } from "@/lib/auth";
import { createAdminClient } from "@/lib/supabase/admin";
import {
  extractTemplateVariables,
  loadSmsRecipients,
  normalizeGhanaPhone,
  renderFeeReminder,
  type SmsCategory,
} from "@/lib/sms/recipients";
import {
  getSmsCreditBalance,
  getSmsDeliveryReport,
  getSmsSender,
  SmsOnlineGhError,
  submitSmsBatch,
} from "@/lib/sms/smsonlinegh";

const SENDER_ROLES = ["admin", "supervisor", "clerk"] as const;
const ALLOWED_FEE_VARIABLES = new Set(["guardian", "students", "balance", "term", "class", "school"]);

function cleanError(error: unknown): string {
  if (error instanceof Error) return error.message.slice(0, 500);
  return "The SMS operation could not be completed.";
}

function providerStatus(label: string | undefined): "submitted" | "delivered" | "failed" {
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

function aggregateBatchStatus(statuses: string[]): "submitted" | "partial" | "delivered" | "failed" | "unknown" {
  if (!statuses.length) return "unknown";
  if (statuses.every((status) => status === "delivered")) return "delivered";
  if (statuses.every((status) => status === "failed")) return "failed";
  if (statuses.some((status) => status === "failed")) return "partial";
  if (statuses.some((status) => status === "unknown")) return "unknown";
  return "submitted";
}

async function updateRecipientRows(
  supabase: any,
  schoolId: string,
  updates: Array<{ id: string; values: Record<string, unknown> }>,
): Promise<void> {
  for (let index = 0; index < updates.length; index += 20) {
    const chunk = updates.slice(index, index + 20);
    const results = await Promise.all(
      chunk.map(async (item) =>
        supabase
          .from("sms_message_recipients")
          .update({ ...item.values, updated_at: new Date().toISOString() })
          .eq("id", item.id)
          .eq("school_id", schoolId),
      ),
    );
    const failed = results.find((result) => result.error);
    if (failed?.error) throw new Error(failed.error.message || "Unable to save SMS recipient status.");
  }
}

export async function loadSmsRecipientsAction(input: {
  category: SmsCategory;
  termId?: string;
  classId?: string;
}) {
  const { supabase, profile } = await requireProfile([...SENDER_ROLES]);

  if (input.category !== "fee" && input.category !== "general") {
    return { ok: false as const, error: "Choose a valid message category." };
  }
  if (input.category === "general" && profile.role === "clerk") {
    return { ok: false as const, error: "General school announcements are restricted to Admin and Supervisor accounts." };
  }

  try {
    const result = await loadSmsRecipients(supabase, {
      schoolId: profile.school_id,
      category: input.category,
      termId: input.termId,
      classId: input.classId,
    });

    return {
      ok: true as const,
      recipients: result.recipients.map((recipient) => ({
        key: recipient.key,
        guardianName: recipient.guardianName,
        phoneMasked: recipient.phoneMasked,
        phoneLabel: recipient.phoneLabel,
        studentNames: recipient.studentNames,
        classNames: recipient.classNames,
        balance: recipient.balance,
      })),
      skippedNoPhone: result.skippedNoPhone,
    };
  } catch (error) {
    return { ok: false as const, error: cleanError(error) };
  }
}

export async function sendSmsBatchAction(input: {
  category: SmsCategory;
  termId?: string;
  classId?: string;
  selectedRecipientKeys: string[];
  template?: string;
  message?: string;
  idempotencyKey: string;
}) {
  const { supabase, user, profile } = await requireProfile([...SENDER_ROLES]);

  if (input.category !== "fee" && input.category !== "general") {
    return { ok: false as const, status: "failed" as const, retryable: true, message: "Choose a valid message category." };
  }
  if (input.category === "general" && profile.role === "clerk") {
    return { ok: false as const, status: "failed" as const, retryable: true, message: "General school announcements are restricted to Admin and Supervisor accounts." };
  }

  if (
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(input.idempotencyKey)
  ) {
    return { ok: false as const, status: "failed" as const, retryable: true, message: "The send request token is invalid. Refresh the page and try again." };
  }

  const selectedKeys = Array.from(new Set(input.selectedRecipientKeys || []));
  if (!selectedKeys.length || selectedKeys.length > 500) {
    return { ok: false as const, status: "failed" as const, retryable: true, message: "Select between 1 and 500 recipients." };
  }

  let audit: ReturnType<typeof createAdminClient>;
  try {
    audit = createAdminClient();
  } catch (error) {
    return { ok: false as const, status: "failed" as const, retryable: true, message: cleanError(error) };
  }

  const { data: existingBatch, error: existingError } = await audit
    .from("sms_message_batches")
    .select("id,status,recipient_count")
    .eq("school_id", profile.school_id)
    .eq("created_by", user.id)
    .eq("idempotency_key", input.idempotencyKey)
    .maybeSingle();

  if (existingError) {
    return { ok: false as const, status: "failed" as const, retryable: true, message: existingError.message };
  }

  if (existingBatch) {
    if (existingBatch.status === "failed") {
      return {
        ok: false as const,
        status: "failed" as const,
        retryable: true,
        message: "This attempt was already marked as failed. Review the history and start a new attempt if appropriate.",
      };
    }
    return {
      ok: true as const,
      duplicate: true,
      batchId: existingBatch.id,
      status: existingBatch.status,
      recipientCount: existingBatch.recipient_count,
    };
  }

  let batchId: string | null = null;
  let providerAccepted = false;

  try {
    const loaded = await loadSmsRecipients(supabase, {
      schoolId: profile.school_id,
      category: input.category,
      termId: input.termId,
      classId: input.classId,
    });
    const selected = loaded.recipients.filter((recipient) => selectedKeys.includes(recipient.key));

    if (selected.length !== selectedKeys.length) {
      return {
        ok: false as const,
        status: "failed" as const,
        retryable: true,
        message: "Some selected recipients no longer meet the current criteria. Refresh the recipient list and review it again.",
      };
    }

    const rawText = input.category === "fee" ? input.template || "" : input.message || "";
    const messageText = rawText.trim();

    if (!messageText || messageText.length > 1000) {
      return {
        ok: false as const,
        status: "failed" as const,
        retryable: true,
        message: "Enter a message between 1 and 1,000 characters.",
      };
    }

    const senderId = getSmsSender(input.category);
    let termName = "";
    let schoolName = "ATIS";

    if (input.category === "fee") {
      if (!input.termId) throw new Error("Select a term for the fee reminder.");
      const { data: term, error: termError } = await supabase
        .from("terms")
        .select("name")
        .eq("school_id", profile.school_id)
        .eq("id", input.termId)
        .maybeSingle();
      if (termError || !term) throw new Error("The selected term could not be verified.");
      termName = term.name;

      const variables = extractTemplateVariables(messageText);
      const unsupported = variables.find((variable) => !ALLOWED_FEE_VARIABLES.has(variable));
      if (unsupported) throw new Error("The template contains an unsupported placeholder: " + unsupported + ".");

      const { data: school } = await supabase
        .from("schools")
        .select("name,short_name")
        .eq("id", profile.school_id)
        .maybeSingle();
      schoolName = school?.short_name || school?.name || "ATIS";
    } else if (extractTemplateVariables(messageText).length) {
      throw new Error("General messages do not support fee-reminder placeholders. Remove the placeholder text.");
    }

    const variables = input.category === "fee" ? extractTemplateVariables(messageText) : [];
    const recipientMessages = selected.map((recipient) => {
      const values = {
        guardian: recipient.values.guardian,
        students: recipient.values.students,
        balance: recipient.values.balance,
        term: termName,
        class: recipient.values.class,
        school: schoolName,
      };
      return {
        recipient,
        body: input.category === "fee" ? renderFeeReminder(messageText, values) : messageText,
        providerDestination: variables.length
          ? {
              number: recipient.phone,
              values: variables.map((variable) => values[variable as keyof typeof values] || ""),
            }
          : recipient.phone,
      };
    });

    const { data: batch, error: batchError } = await audit
      .from("sms_message_batches")
      .insert({
        school_id: profile.school_id,
        category: input.category,
        sender_id: senderId,
        message_template: messageText,
        recipient_count: recipientMessages.length,
        status: "submitting",
        idempotency_key: input.idempotencyKey,
        created_by: user.id,
      })
      .select("id")
      .single();

    if (batchError || !batch) {
      const { data: racedBatch } = await audit
        .from("sms_message_batches")
        .select("id,status,recipient_count")
        .eq("school_id", profile.school_id)
        .eq("created_by", user.id)
        .eq("idempotency_key", input.idempotencyKey)
        .maybeSingle();
      if (racedBatch) {
        return {
          ok: true as const,
          duplicate: true,
          batchId: racedBatch.id,
          status: racedBatch.status,
          recipientCount: racedBatch.recipient_count,
        };
      }
      throw new Error(batchError?.message || "Unable to create the SMS audit record.");
    }

    batchId = batch.id;

    const recipientRows = recipientMessages.map(({ recipient, body }) => ({
      school_id: profile.school_id,
      batch_id: batchId,
      guardian_ids: recipient.guardianIds,
      student_ids: recipient.studentIds,
      guardian_name: recipient.guardianName,
      student_names: recipient.studentNames,
      phone_number: recipient.phone,
      balance: input.category === "fee" ? recipient.balance : null,
      message_body: body,
      status: "queued",
    }));

    const { data: insertedRecipients, error: recipientInsertError } = await audit
      .from("sms_message_recipients")
      .insert(recipientRows)
      .select("id,phone_number");

    if (recipientInsertError || !insertedRecipients?.length) {
      await audit
        .from("sms_message_batches")
        .update({ status: "failed", error_message: recipientInsertError?.message || "No recipient records were saved." })
        .eq("id", batchId)
      .eq("school_id", profile.school_id);
      throw new Error(recipientInsertError?.message || "Unable to save the recipient audit records.");
    }

    const providerResponse = await submitSmsBatch({
      category: input.category,
      text: messageText,
      destinations: recipientMessages.map((item) => item.providerDestination),
    });
    providerAccepted = true;

    const providerByPhone = new Map<string, (typeof providerResponse.destinations)[number]>();
    for (const destination of providerResponse.destinations) {
      const phone = normalizeGhanaPhone(destination.to || destination.number);
      if (phone) providerByPhone.set(phone, destination);
    }

    const now = new Date().toISOString();
    const recipientUpdates = insertedRecipients.map((inserted) => {
      const providerDestination = providerByPhone.get(normalizeGhanaPhone(inserted.phone_number) || "");
      const label = providerDestination?.status?.label || null;
      const status = providerDestination ? providerStatus(label || undefined) : "submitted";
      const statusId = Number(providerDestination?.status?.id);

      return {
        id: inserted.id,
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

    await updateRecipientRows(audit, profile.school_id, recipientUpdates);

    const batchStatus = aggregateBatchStatus(recipientUpdates.map((item) => String(item.values.status)));
    const { error: batchUpdateError } = await audit
      .from("sms_message_batches")
      .update({
        provider_batch_id: providerResponse.batchId,
        status: batchStatus,
        submitted_at: now,
        error_message: null,
      })
      .eq("id", batchId)
      .eq("school_id", profile.school_id);

    if (batchUpdateError) throw new Error(batchUpdateError.message);

    revalidatePath("/communications");
    return {
      ok: true as const,
      duplicate: false,
      batchId,
      status: batchStatus,
      recipientCount: recipientUpdates.length,
    };
  } catch (error) {
    const disposition = error instanceof SmsOnlineGhError
      ? error.disposition
      : providerAccepted
        ? "unknown"
        : "failed";
    const message = cleanError(error);

    if (batchId) {
      try {
        await audit
          .from("sms_message_recipients")
          .update({
            status: disposition,
            error_message: message,
            updated_at: new Date().toISOString(),
          })
          .eq("batch_id", batchId)
          .eq("school_id", profile.school_id);
        await audit
          .from("sms_message_batches")
          .update({ status: disposition, error_message: message })
          .eq("id", batchId)
          .eq("school_id", profile.school_id);
      } catch {
        // Keep the original failure result. The audit row remains available for follow-up.
      }
    }

    revalidatePath("/communications");
    return {
      ok: false as const,
      status: disposition,
      retryable: disposition === "failed",
      message: disposition === "unknown"
        ? message + " Do not resend until the batch history has been checked."
        : message,
    };
  }
}

export async function refreshSmsDeliveryReportAction(batchId: string) {
  const { user, profile } = await requireProfile([...SENDER_ROLES]);
  const audit = createAdminClient();

  const { data: batch, error: batchError } = await audit
    .from("sms_message_batches")
    .select("id,provider_batch_id,created_by")
    .eq("school_id", profile.school_id)
    .eq("id", batchId)
    .maybeSingle();

  if (batchError || !batch) {
    return { ok: false as const, message: batchError?.message || "The SMS batch could not be found." };
  }
  if (profile.role === "clerk" && batch.created_by !== user.id) {
    return { ok: false as const, message: "You can refresh delivery reports only for batches you submitted." };
  }
  if (!batch.provider_batch_id) {
    return { ok: false as const, message: "SMSOnlineGH has not supplied a delivery-report reference for this batch." };
  }

  try {
    const reports = await getSmsDeliveryReport(batch.provider_batch_id);
    if (!reports.length) {
      return { ok: false as const, message: "No delivery details are available yet. Try again later." };
    }

    const { data: recipients, error: recipientError } = await audit
      .from("sms_message_recipients")
      .select("id,phone_number,status")
      .eq("school_id", profile.school_id)
      .eq("batch_id", batch.id);

    if (recipientError) throw new Error(recipientError.message);

    const recipientByPhone = new Map(
      (recipients || []).map((recipient: any) => [
        normalizeGhanaPhone(recipient.phone_number) || recipient.phone_number,
        recipient,
      ]),
    );

    const now = new Date().toISOString();
    const updates = reports.flatMap((report) => {
      const phone = normalizeGhanaPhone(report.to || report.number);
      const recipient = phone ? recipientByPhone.get(phone) : null;
      if (!recipient) return [];

      const reportedStatus = providerStatus(report.status?.label);
      const status = recipient.status === "delivered" && reportedStatus !== "delivered" ? "delivered" : reportedStatus;
      const statusId = Number(report.status?.id);
      return [{
        id: recipient.id,
        values: {
          status,
          provider_destination_id: report.messageId || report.id || null,
          provider_status_id: Number.isFinite(statusId) ? statusId : null,
          provider_status_label: report.status?.label || null,
          message_count: Number(report.messageCount) || null,
          delivered_at: status === "delivered" ? now : null,
          error_message: status === "failed" ? report.status?.label || "Provider reported a delivery failure." : null,
        },
      }];
    });

    if (!updates.length) {
      return { ok: false as const, message: "The report did not contain any destinations matching this batch." };
    }

    await updateRecipientRows(audit, profile.school_id, updates);

    const { data: currentStatuses, error: statusError } = await audit
      .from("sms_message_recipients")
      .select("status")
      .eq("school_id", profile.school_id)
      .eq("batch_id", batch.id);

    if (statusError) throw new Error(statusError.message);

    const status = aggregateBatchStatus((currentStatuses || []).map((row: any) => row.status));
    const { error: updateError } = await audit
      .from("sms_message_batches")
      .update({ status, delivery_checked_at: now })
      .eq("id", batch.id)
      .eq("school_id", profile.school_id);

    if (updateError) throw new Error(updateError.message);

    revalidatePath("/communications");
    return { ok: true as const, status, updatedCount: updates.length };
  } catch (error) {
    return { ok: false as const, message: cleanError(error) };
  }
}


export async function getSmsCreditBalanceAction() {
  await requireProfile(["admin", "supervisor"]);
  try {
    return { ok: true as const, ...(await getSmsCreditBalance()) };
  } catch (error) {
    return { ok: false as const, message: cleanError(error) };
  }
}
