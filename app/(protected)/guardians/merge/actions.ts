"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireProfile } from "@/lib/auth";

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function selectedGuardianIds(formData: FormData) {
  return Array.from(
    new Set(
      formData
        .getAll("guardian_ids")
        .map((value) => String(value).trim())
        .filter((value) => UUID_PATTERN.test(value)),
    ),
  );
}

function reviewUrl(ids: string[]) {
  return "/guardians/merge/review?ids=" + encodeURIComponent(ids.join(","));
}

export async function prepareGuardianMergeSelectionAction(formData: FormData) {
  await requireProfile(["admin"]);
  const ids = selectedGuardianIds(formData);

  if (ids.length < 2) {
    redirect("/guardians/merge?error=" + encodeURIComponent("Select at least two parent or guardian records to review."));
  }

  if (ids.length > 10) {
    redirect("/guardians/merge?error=" + encodeURIComponent("You can merge up to 10 records at a time. Please split larger groups into separate merges."));
  }

  redirect(reviewUrl(ids));
}

export async function mergeGuardianRecordsAction(formData: FormData) {
  const { supabase } = await requireProfile(["admin"]);
  const ids = selectedGuardianIds(formData);
  const keepGuardianId = String(formData.get("keep_guardian_id") || "").trim();

  if (ids.length < 2 || ids.length > 10 || !UUID_PATTERN.test(keepGuardianId) || !ids.includes(keepGuardianId)) {
    redirect("/guardians/merge?error=" + encodeURIComponent("The selected records are invalid. Please start the merge again."));
  }

  if (String(formData.get("confirm_merge") || "") !== "yes") {
    redirect(reviewUrl(ids) + "&error=" + encodeURIComponent("Confirm that the selected records belong to the same parent or guardian."));
  }

  const mergeIds = ids.filter((id) => id !== keepGuardianId);
  const { data, error } = await supabase.rpc("merge_guardian_records", {
    p_keep_guardian_id: keepGuardianId,
    p_merge_guardian_ids: mergeIds,
  });

  if (error) {
    redirect(reviewUrl(ids) + "&error=" + encodeURIComponent(error.message));
  }

  const result = (data || {}) as {
    merged_guardian_count?: number;
    linked_student_count?: number;
  };
  const mergedCount = Number(result.merged_guardian_count || mergeIds.length);
  const studentCount = Number(result.linked_student_count || 0);

  revalidatePath("/guardians");
  revalidatePath("/guardians/merge");
  revalidatePath("/guardians/" + keepGuardianId);
  revalidatePath("/communications");
  revalidatePath("/portal");

  redirect(
    "/guardians/" +
      keepGuardianId +
      "?ok=" +
      encodeURIComponent(
        mergedCount +
          " duplicate parent record(s) merged. " +
          studentCount +
          " active or inactive student record(s) are now linked to the retained parent profile.",
      ),
  );
}
