"use server";

import { revalidatePath } from "next/cache";
import type { Result } from "@/lib/core/result";
import type { PlannerActionResult } from "@/lib/planner/types";
import { getPlannerService } from "@/lib/services/planner";

function finish<T>(result: Result<T>): PlannerActionResult {
  if (!result.ok) {
    return { ok: false, message: result.error.message, field: result.error.field };
  }
  revalidatePath("/planner");
  return { ok: true, value: undefined };
}

const INVALID_REQUEST: PlannerActionResult = {
  ok: false,
  message: "That request wasn't valid.",
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

/** A string, or null/undefined/"" meaning "none". Anything else is malformed. */
const isOptionalText = (value: unknown): value is string | null | undefined =>
  value === undefined || value === null || typeof value === "string";

// Arguments come from the browser, so their types are re-checked here. The
// service validates the values themselves.

export async function createPlanItemAction(input: {
  title: string;
  scheduledDate: string;
  priority?: string | null;
  subjectId?: string | null;
}): Promise<PlannerActionResult> {
  if (
    !isRecord(input) ||
    typeof input.title !== "string" ||
    typeof input.scheduledDate !== "string" ||
    !isOptionalText(input.priority) ||
    !isOptionalText(input.subjectId)
  ) {
    return INVALID_REQUEST;
  }
  return finish(
    await getPlannerService().createItem({
      title: input.title,
      scheduledDate: input.scheduledDate,
      priority: input.priority,
      subjectId: input.subjectId,
    })
  );
}

export async function editPlanItemAction(
  id: string,
  patch: {
    title?: string;
    scheduledDate?: string;
    priority?: string | null;
    subjectId?: string | null;
  }
): Promise<PlannerActionResult> {
  if (typeof id !== "string" || !isRecord(patch)) return INVALID_REQUEST;

  const clean: {
    title?: string;
    scheduledDate?: string;
    priority?: string | null;
    subjectId?: string | null;
  } = {};
  for (const key of ["title", "scheduledDate"] as const) {
    const value = patch[key];
    if (value === undefined) continue;
    if (typeof value !== "string") return INVALID_REQUEST;
    clean[key] = value;
  }
  for (const key of ["priority", "subjectId"] as const) {
    const value = patch[key];
    if (value === undefined) continue;
    if (!isOptionalText(value)) return INVALID_REQUEST;
    clean[key] = value;
  }
  return finish(await getPlannerService().editItem(id, clean));
}

export async function togglePlanItemAction(
  id: string,
  completed: boolean
): Promise<PlannerActionResult> {
  if (typeof id !== "string" || typeof completed !== "boolean") return INVALID_REQUEST;
  return finish(await getPlannerService().setCompleted(id, completed));
}

export async function deletePlanItemAction(id: string): Promise<PlannerActionResult> {
  if (typeof id !== "string") return INVALID_REQUEST;
  return finish(await getPlannerService().deleteItem(id));
}

export async function createCountdownAction(input: {
  label: string;
  examDate: string;
  today?: string;
}): Promise<PlannerActionResult> {
  if (
    !isRecord(input) ||
    typeof input.label !== "string" ||
    typeof input.examDate !== "string" ||
    (input.today !== undefined && typeof input.today !== "string")
  ) {
    return INVALID_REQUEST;
  }
  return finish(
    await getPlannerService().createCountdown({
      label: input.label,
      examDate: input.examDate,
      today: input.today,
    })
  );
}

export async function deleteCountdownAction(id: string): Promise<PlannerActionResult> {
  if (typeof id !== "string") return INVALID_REQUEST;
  return finish(await getPlannerService().deleteCountdown(id));
}
