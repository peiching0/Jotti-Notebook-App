"use server";

import { revalidatePath } from "next/cache";
import type { DashboardActionResult } from "@/lib/dashboard/types";
import { getDashboardService } from "@/lib/services/dashboard";

/**
 * R14.6: create an untitled note and return its id. The client navigates to
 * it, so errors can be shown on the dashboard instead of redirecting here.
 */
export async function quickCreateNoteAction(): Promise<DashboardActionResult<{ pageId: string }>> {
  const result = await getDashboardService().quickCreateNote();
  if (!result.ok) {
    return { ok: false, message: result.error.message, field: result.error.field };
  }
  revalidatePath("/notes", "layout");
  return { ok: true, value: { pageId: result.value.pageId } };
}
