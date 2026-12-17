"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireProfile } from "@/lib/auth";
import { createAdminClient } from "@/lib/supabase/admin";
import { normalizeGhanaPhone, splitGhanaPhoneCandidates } from "@/lib/sms/recipients";

function value(formData: FormData, key: string) {
  return String(formData.get(key) || "").trim();
}

function optionalValue(formData: FormData, key: string) {
  return value(formData, key) || null;
}

function validEmail(email: string | null) {
  return !email || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

export async function updateGuardianAction(formData: FormData) {
  const { supabase, user, profile } = await requireProfile(["admin", "supervisor"]);
  const guardianId = value(formData, "guardian_id");

  if (!guardianId) {
    redirect("/guardians?error=" + encodeURIComponent("Choose a parent or guardian record to update."));
  }

  const additionalPhoneText = value(formData, "additional_mobile_numbers");
  if (additionalPhoneText.length > 1000) {
    redirect("/guardians/" + guardianId + "/edit?error=" + encodeURIComponent("The additional phone-number list is too long."));
  }

  const rawMobileInput = optionalValue(formData, "mobile");
  const phoneInputs = [
    ...splitGhanaPhoneCandidates(rawMobileInput),
    ...splitGhanaPhoneCandidates(additionalPhoneText),
  ];

  let normalizedPhones: string[] = [];
  const invalidPhoneInputs: string[] = [];
  for (const phoneInput of phoneInputs) {
    const normalized = normalizeGhanaPhone(phoneInput);
    if (!normalized) {
      if (!invalidPhoneInputs.includes(phoneInput)) invalidPhoneInputs.push(phoneInput);
      continue;
    }
    if (!normalizedPhones.includes(normalized)) normalizedPhones.push(normalized);
  }

  if (normalizedPhones.length > 10) {
    redirect("/guardians/" + guardianId + "/edit?error=" + encodeURIComponent("A guardian can have up to 10 valid mobile numbers in this form."));
  }

  let primaryMobile = normalizedPhones.length
    ? "0" + normalizedPhones[0].slice(3)
    : null;
  let phoneNumberPayload = normalizedPhones.map((phone, index) => ({
    phone_number: phone,
    label: index === 0 ? "Primary" : "Alternative " + index,
    is_primary: index === 0,
  }));

  const payload = {
    full_name: value(formData, "full_name"),
    email: optionalValue(formData, "email"),
    mobile: primaryMobile,
    whatsapp_number: optionalValue(formData, "whatsapp_number"),
    occupation: optionalValue(formData, "occupation"),
    address: optionalValue(formData, "address"),
    city: optionalValue(formData, "city"),
    country: optionalValue(formData, "country"),
    nationality: optionalValue(formData, "nationality"),
    preferred_language: optionalValue(formData, "preferred_language"),
    preferred_contact_method: optionalValue(formData, "preferred_contact_method"),
    employer: optionalValue(formData, "employer"),
    job_title: optionalValue(formData, "job_title"),
    work_email: optionalValue(formData, "work_email"),
    work_phone: optionalValue(formData, "work_phone"),
  };

  if (!payload.full_name) {
    redirect("/guardians/" + guardianId + "/edit?error=" + encodeURIComponent("Parent or guardian name is required."));
  }

  if (!validEmail(payload.email) || !validEmail(payload.work_email)) {
    redirect("/guardians/" + guardianId + "/edit?error=" + encodeURIComponent("Enter a valid email address or leave the email field blank."));
  }

  const limits: Record<string, number> = {
    full_name: 160,
    email: 254,
    mobile: 40,
    whatsapp_number: 40,
    occupation: 120,
    address: 250,
    city: 100,
    country: 100,
    nationality: 80,
    preferred_language: 50,
    preferred_contact_method: 50,
    employer: 150,
    job_title: 120,
    work_email: 254,
    work_phone: 40,
  };

  for (const [field, limit] of Object.entries(limits)) {
    const fieldValue = (payload as Record<string, string | null>)[field] || "";
    if (fieldValue.length > limit) {
      redirect(
        "/guardians/" + guardianId + "/edit?error=" +
          encodeURIComponent(field.replace(/_/g, " ") + " is too long. Please shorten it and try again."),
      );
    }
  }

  const { data: current, error: loadError } = await supabase
    .from("guardians")
    .select(
      "id,user_id,full_name,email,mobile,whatsapp_number,occupation,address,city,country,nationality,preferred_language,preferred_contact_method,employer,job_title,work_email,work_phone,legacy_payload",
    )
    .eq("id", guardianId)
    .eq("school_id", profile.school_id)
    .maybeSingle();

  if (loadError || !current) {
    redirect("/guardians?error=" + encodeURIComponent("The parent or guardian record could not be found."));
  }

  const currentMobileDigits = String(current.mobile || "").replace(/\D/g, "");
  const currentWhatsAppDigits = String(current.whatsapp_number || "").replace(/\D/g, "");
  const submittedWhatsAppDigits = String(payload.whatsapp_number || "").replace(/\D/g, "");
  const whatsappCandidates = splitGhanaPhoneCandidates(payload.whatsapp_number);
  const normalizedWhatsApp = whatsappCandidates
    .map((candidate) => normalizeGhanaPhone(candidate))
    .find((phone): phone is string => Boolean(phone));
  const invalidWhatsAppInputs = whatsappCandidates.filter((candidate) => !normalizeGhanaPhone(candidate));

  if (normalizedWhatsApp) {
    payload.whatsapp_number = "0" + normalizedWhatsApp.slice(3);
  } else if (
    primaryMobile &&
    currentMobileDigits &&
    currentMobileDigits === currentWhatsAppDigits &&
    submittedWhatsAppDigits &&
    currentMobileDigits.includes(submittedWhatsAppDigits)
  ) {
    // The old mobile and WhatsApp fields held the same combined imported value.
    // If the user has separated only part of that value, keep WhatsApp aligned
    // with the first valid number instead of saving an invalid fragment.
    payload.whatsapp_number = primaryMobile;
  }

  const { data: currentPhoneRows, error: phoneRowsError } = await supabase
    .from("guardian_phone_numbers")
    .select("phone_number,is_primary")
    .eq("school_id", profile.school_id)
    .eq("guardian_id", guardianId)
    .order("is_primary", { ascending: false })
    .order("label", { ascending: true });

  if (phoneRowsError) {
    redirect(
      "/guardians/" + guardianId + "/edit?error=" +
        encodeURIComponent("The separate phone-number list could not be loaded. Please refresh and try again."),
    );
  }

  const currentPhoneValues = (currentPhoneRows || []).map((row: any) => row.phone_number);

  // An invalid entry must not block valid numbers in the same form. If the
  // user supplied no valid mobile at all, preserve the existing phone data
  // rather than accidentally clearing it while the invalid value is reviewed.
  if (invalidPhoneInputs.length > 0 && normalizedPhones.length === 0) {
    normalizedPhones = [...currentPhoneValues];
    primaryMobile = current.mobile;
    phoneNumberPayload = [];
    payload.mobile = current.mobile;
  } else {
    payload.mobile = primaryMobile;
  }

  const invalidReviewValues = [
    ...invalidPhoneInputs,
    ...invalidWhatsAppInputs.map((phone) => "WhatsApp: " + phone),
  ];
  const phoneReviewConfirmed = value(formData, "confirm_phone_review") === "yes";

  if (phoneReviewConfirmed && invalidReviewValues.length) {
    redirect(
      "/guardians/" + guardianId + "/edit?error=" +
        encodeURIComponent("Correct or remove invalid phone entries before marking this contact as verified."),
    );
  }
  if (phoneReviewConfirmed && normalizedPhones.length === 0) {
    redirect(
      "/guardians/" + guardianId + "/edit?error=" +
        encodeURIComponent("Save at least one valid Ghana mobile number before marking this contact as verified."),
    );
  }

  const nextPhoneValues = [...normalizedPhones];
  const phoneNumbersChanged = JSON.stringify(currentPhoneValues) !== JSON.stringify(nextPhoneValues);

  const changedFields = Object.keys(payload).filter((field) => {
    const before = String((current as Record<string, unknown>)[field] ?? "");
    const after = String((payload as Record<string, unknown>)[field] ?? "");
    return before !== after;
  });
  if (phoneNumbersChanged) changedFields.push("phone_numbers");
  if (invalidReviewValues.length || phoneReviewConfirmed) changedFields.push("phone_review");

  const { data: updated, error: updateError } = await supabase
    .from("guardians")
    .update(payload)
    .eq("id", guardianId)
    .eq("school_id", profile.school_id)
    .select("id")
    .maybeSingle();

  if (updateError || !updated) {
    redirect(
      "/guardians/" + guardianId + "/edit?error=" +
        encodeURIComponent(updateError?.message || "The contact details could not be saved."),
    );
  }

  let auditWarning = false;
  let phoneNumbersWarning = false;
  if (changedFields.length) {
    try {
      const admin = createAdminClient();

      if (invalidReviewValues.length || phoneReviewConfirmed) {
        const existingLegacyPayload =
          current.legacy_payload && typeof current.legacy_payload === "object" && !Array.isArray(current.legacy_payload)
            ? { ...(current.legacy_payload as Record<string, unknown>) }
            : {};
        const existingPhoneHistory =
          existingLegacyPayload.contact_phone_migration &&
          typeof existingLegacyPayload.contact_phone_migration === "object" &&
          !Array.isArray(existingLegacyPayload.contact_phone_migration)
            ? { ...(existingLegacyPayload.contact_phone_migration as Record<string, unknown>) }
            : {};
        const previousReviewValues = Array.isArray(existingPhoneHistory.manual_review_values)
          ? existingPhoneHistory.manual_review_values.filter((item): item is string => typeof item === "string")
          : [];
        const nextReviewValues = Array.from(new Set([...previousReviewValues, ...invalidReviewValues]));
        const reviewedAt = new Date().toISOString();
        const { error: historyError } = await admin
          .from("guardians")
          .update({
            legacy_payload: {
              ...existingLegacyPayload,
              contact_phone_migration: {
                ...existingPhoneHistory,
                review_required: !phoneReviewConfirmed,
                review_reason: phoneReviewConfirmed
                  ? null
                  : existingPhoneHistory.review_reason || "manual_phone_value_requires_review",
                manual_review_values: nextReviewValues,
                ...(phoneReviewConfirmed
                  ? { reviewed_at: reviewedAt, reviewed_by: user.id }
                  : { last_manual_review_at: reviewedAt, last_manual_review_by: user.id }),
              },
            },
          })
          .eq("id", guardianId)
          .eq("school_id", profile.school_id);
        if (historyError) auditWarning = true;
      }

      if (phoneNumbersChanged) {
        const { error: phoneSyncError } = await admin.rpc("replace_guardian_phone_numbers", {
          p_school_id: profile.school_id,
          p_guardian_id: guardianId,
          p_phone_numbers: phoneNumberPayload,
        });
        if (phoneSyncError) phoneNumbersWarning = true;
      }

      if (
        current.user_id &&
        (changedFields.includes("full_name") || changedFields.includes("mobile"))
      ) {
        const { error: profileSyncError } = await admin
          .from("profiles")
          .update({ full_name: payload.full_name, mobile: payload.mobile })
          .eq("user_id", current.user_id)
          .eq("school_id", profile.school_id)
          .eq("role", "parent");
        if (profileSyncError) auditWarning = true;
      }

      const { error: auditError } = await admin.from("audit_logs").insert({
        school_id: profile.school_id,
        actor_user_id: user.id,
        action: "Guardian Contact Updated",
        entity_type: "guardian",
        entity_id: guardianId,
        details: { changed_fields: changedFields },
      });
      auditWarning = auditWarning || Boolean(auditError);
    } catch {
      auditWarning = true;
      if (phoneNumbersChanged) phoneNumbersWarning = true;
    }
  }

  revalidatePath("/guardians");
  revalidatePath("/guardians/" + guardianId);
  revalidatePath("/guardians/" + guardianId + "/edit");
  revalidatePath("/communications");

  if (phoneNumbersWarning) {
    redirect(
      "/guardians/" + guardianId + "/edit?warning=" +
        encodeURIComponent("The main guardian details were saved, but the separate phone-number list could not be updated. Please retry saving the phone numbers before sending SMS."),
    );
  }

  if (invalidReviewValues.length) {
    const extraAuditMessage = auditWarning
      ? " The audit history or parent portal profile also needs an administrator's attention."
      : "";
    redirect(
      "/guardians/" + guardianId + "/edit?warning=" +
        encodeURIComponent("Valid mobile numbers were saved. One or more entries were not valid Ghana mobile numbers, so they were retained for later verification and excluded from SMS recipients." + extraAuditMessage),
    );
  }

  if (auditWarning) {
    redirect(
      "/guardians/" + guardianId + "/edit?warning=" +
        encodeURIComponent("The contact details were saved, but the parent portal profile or audit log could not be synchronised. Please notify an administrator."),
    );
  }

  redirect("/guardians/" + guardianId + "?ok=" + encodeURIComponent("Parent or guardian contact details updated."));
}
