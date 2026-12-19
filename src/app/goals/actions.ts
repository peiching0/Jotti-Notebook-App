"use server";

import { revalidatePath } from "next/cache";
import type { Result } from "@/lib/core/result";
import { getGoalService } from "@/lib/services/goals";
import type { Goal, GoalActionResult } from "@/lib/services/goals/types";

const INVALID_REQUEST = {
  ok: false,
  message: "That request wasn't valid.",
} as const;

function finish<T>(result: Result<T>, extraPath?: string): GoalActionResult<T> {
  if (!result.ok) {
    return { ok: false, message: result.error.message, field: result.error.field };
  }
  revalidatePath("/goals");
  if (extraPath) revalidatePath(extraPath);
  return { ok: true, value: result.value };
}

/** Arguments come from the browser, so their types are re-checked here. */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isOptionalText(value: unknown): value is string | undefined {
  return value === undefined || typeof value === "string";
}

export async function createGoalAction(input: {
  title: string;
  description?: string;
}): Promise<GoalActionResult<Goal>> {
  if (!isRecord(input) || typeof input.title !== "string" || !isOptionalText(input.description)) {
    return INVALID_REQUEST;
  }
  return finish(
    await getGoalService().create({ title: input.title, description: input.description })
  );
}

export async function editGoalAction(
  id: string,
  patch: { title?: string; description?: string }
): Promise<GoalActionResult<Goal>> {
  if (
    typeof id !== "string" ||
    !isRecord(patch) ||
    !isOptionalText(patch.title) ||
    !isOptionalText(patch.description)
  ) {
    return INVALID_REQUEST;
  }
  return finish(
    await getGoalService().edit(id, { title: patch.title, description: patch.description })
  );
}

export async function deleteGoalAction(id: string): Promise<GoalActionResult<null>> {
  if (typeof id !== "string") return INVALID_REQUEST;
  return finish(await getGoalService().remove(id));
}

export async function updateGoalProgressAction(
  id: string,
  progress: number
): Promise<GoalActionResult<Goal>> {
  if (typeof id !== "string" || typeof progress !== "number") return INVALID_REQUEST;
  return finish(await getGoalService().updateProgress(id, progress));
}

export async function completeGoalAction(id: string): Promise<GoalActionResult<Goal>> {
  if (typeof id !== "string") return INVALID_REQUEST;
  return finish(await getGoalService().complete(id));
}

export async function setGoalReminderAction(
  id: string,
  at: string
): Promise<GoalActionResult<{ remindAt: string }>> {
  if (typeof id !== "string" || typeof at !== "string") return INVALID_REQUEST;
  return finish(await getGoalService().setReminder(id, at), "/reminders");
}
