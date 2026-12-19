"use server";

import { revalidatePath } from "next/cache";
import { getTemplateService } from "@/lib/services/templates";
import type { TemplateActionResult } from "@/lib/services/templates/types";

const INVALID_REQUEST = {
  ok: false,
  message: "That request wasn't valid.",
} as const;

/** Arguments come from the browser, so their types are re-checked here. */
export async function createFromTemplateAction(
  templateId: string,
  sectionId: string
): Promise<TemplateActionResult> {
  if (typeof templateId !== "string" || typeof sectionId !== "string") return INVALID_REQUEST;

  const result = await getTemplateService().createFromTemplate(templateId, sectionId);
  if (!result.ok) {
    return { ok: false, message: result.error.message, field: result.error.field };
  }

  revalidatePath("/notes", "layout");
  return { ok: true, value: { id: result.value.id, title: result.value.title } };
}
