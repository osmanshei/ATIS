"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireProfile } from "@/lib/auth";
import { createAdminClient } from "@/lib/supabase/admin";
import { normalizeGhanaPhone } from "@/lib/sms/recipients";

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
    rawMobileInput,
    ...additionalPhoneText.split(/[\r\n,;]+/).map((phone) => phone.trim()).filter(Boolean),
  ].filter((phone): phone is string => Boolean(phone));

  let normalizedPhones: string[] = [];
  let phoneInputError = false;
  for (const phoneInput of phoneInputs) {
    const normalized = normalizeGhanaPhone(phoneInput);
    if (!normalized) {
      phoneInputError = true;
      break;
    }
    if (!normalizedPhones.includes(normalized)) normalizedPhones.push(normalized);
  }

  if (!phoneInputError && normalizedPhones.length > 10) {
    redirect("/guardians/" + guardianId + "/edit?error=" + encodeURIComponent("A guardian can have up to 10 mobile numbers in this form."));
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
      "id,user_id,full_name,email,mobile,whatsapp_number,occupation,address,city,country,nationality,preferred_language,preferred_contact_method,employer,job_title,work_email,work_phone",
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
  if (
    primaryMobile &&
    currentMobileDigits &&
    currentMobileDigits === currentWhatsAppDigits &&
    submittedWhatsAppDigits === currentWhatsAppDigits
  ) {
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

  if (phoneInputError) {
    if (rawMobileInput === String(current.mobile || "").trim() && !additionalPhoneText) {
      normalizedPhones = (currentPhoneRows || []).map((row: any) => row.phone_number);
      primaryMobile = current.mobile;
      phoneNumberPayload = [];
      payload.mobile = current.mobile;
    } else {
      redirect(
        "/guardians/" + guardianId + "/edit?error=" +
          encodeURIComponent("Enter one valid Ghana mobile number in each phone field. If this imported number is unchanged, you can leave it as-is while updating other contact details."),
      );
    }
  }

  const currentPhoneValues = (currentPhoneRows || []).map((row: any) => row.phone_number);
  const nextPhoneValues = [...normalizedPhones];
  const phoneNumbersChanged = JSON.stringify(currentPhoneValues) !== JSON.stringify(nextPhoneValues);

  const changedFields = Object.keys(payload).filter((field) => {
    const before = String((current as Record<string, unknown>)[field] ?? "");
    const after = String((payload as Record<string, unknown>)[field] ?? "");
    return before !== after;
  });
  if (phoneNumbersChanged) changedFields.push("phone_numbers");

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

  if (auditWarning) {
    redirect(
      "/guardians/" + guardianId + "/edit?warning=" +
        encodeURIComponent("The contact details were saved, but the parent portal profile or audit log could not be synchronised. Please notify an administrator."),
    );
  }

  redirect("/guardians/" + guardianId + "?ok=" + encodeURIComponent("Parent or guardian contact details updated."));
}
