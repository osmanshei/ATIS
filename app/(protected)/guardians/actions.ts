"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireProfile } from "@/lib/auth";
import { createAdminClient } from "@/lib/supabase/admin";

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

  const payload = {
    full_name: value(formData, "full_name"),
    email: optionalValue(formData, "email"),
    mobile: optionalValue(formData, "mobile"),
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

  const changedFields = Object.keys(payload).filter((field) => {
    const before = String((current as Record<string, unknown>)[field] ?? "");
    const after = String((payload as Record<string, unknown>)[field] ?? "");
    return before !== after;
  });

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
  if (changedFields.length) {
    try {
      const admin = createAdminClient();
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
    }
  }

  revalidatePath("/guardians");
  revalidatePath("/guardians/" + guardianId);
  revalidatePath("/guardians/" + guardianId + "/edit");
  revalidatePath("/communications");

  if (auditWarning) {
    redirect(
      "/guardians/" + guardianId + "/edit?warning=" +
        encodeURIComponent("The contact details were saved, but the parent portal profile or audit log could not be synchronised. Please notify an administrator."),
    );
  }

  redirect("/guardians/" + guardianId + "?ok=" + encodeURIComponent("Parent or guardian contact details updated."));
}
