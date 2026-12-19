"use server";

import { revalidatePath } from "next/cache";
import type { Result } from "@/lib/core/result";
import { getTaskService } from "@/lib/services/tasks";
import type { Task } from "@/lib/services/tasks/service";

/** What the task list needs back from a mutation. Plain and serializable. */
export type TaskActionResult =
  | { ok: true; task?: Task }
  | { ok: false; message: string; field?: string };

const INVALID_REQUEST: TaskActionResult = {
  ok: false,
  message: "That request wasn't valid.",
};

function finish(result: Result<Task | null>): TaskActionResult {
  if (!result.ok) {
    return { ok: false, message: result.error.message, field: result.error.field };
  }
  revalidatePath("/tasks");
  return result.value ? { ok: true, task: result.value } : { ok: true };
}

/** Arguments come from the browser, so their types are re-checked here. */
function isOptionalText(value: unknown): value is string | null | undefined {
  return value === undefined || value === null || typeof value === "string";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export async function createTaskAction(input: {
  title: string;
  dueDate?: string | null;
  priority?: string | null;
}): Promise<TaskActionResult> {
  if (
    !isRecord(input) ||
    typeof input.title !== "string" ||
    !isOptionalText(input.dueDate) ||
    !isOptionalText(input.priority)
  ) {
    return INVALID_REQUEST;
  }
  return finish(
    await getTaskService().create({
      title: input.title,
      dueDate: input.dueDate,
      priority: input.priority,
    })
  );
}

export async function editTaskAction(
  id: string,
  patch: { title?: string; dueDate?: string | null; priority?: string | null }
): Promise<TaskActionResult> {
  if (
    typeof id !== "string" ||
    !isRecord(patch) ||
    !(patch.title === undefined || typeof patch.title === "string") ||
    !isOptionalText(patch.dueDate) ||
    !isOptionalText(patch.priority)
  ) {
    return INVALID_REQUEST;
  }
  return finish(
    await getTaskService().edit(id, {
      title: patch.title,
      dueDate: patch.dueDate,
      priority: patch.priority,
    })
  );
}

export async function completeTaskAction(
  id: string,
  completed: boolean
): Promise<TaskActionResult> {
  if (typeof id !== "string" || typeof completed !== "boolean") return INVALID_REQUEST;
  const service = getTaskService();
  return finish(await (completed ? service.complete(id) : service.markIncomplete(id)));
}

export async function removeTaskAction(id: string): Promise<TaskActionResult> {
  if (typeof id !== "string") return INVALID_REQUEST;
  return finish(await getTaskService().remove(id));
}
