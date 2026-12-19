"use server";

import { revalidatePath } from "next/cache";
import type { Result } from "@/lib/core/result";
import { getCalendarService } from "@/lib/services/calendar";

export type EventActionResult =
  | { ok: true }
  | { ok: false; message: string; field?: string };

function finish<T>(result: Result<T>): EventActionResult {
  if (!result.ok) {
    return { ok: false, message: result.error.message, field: result.error.field };
  }
  revalidatePath("/calendar");
  return { ok: true };
}

const INVALID_REQUEST: EventActionResult = {
  ok: false,
  message: "That request wasn't valid.",
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

// Arguments come from the browser, so they are re-checked here. Times are
// UTC ISO 8601 instants: the browser converts the student's local input.

export async function createEventAction(input: {
  title: string;
  start: string;
  end: string;
}): Promise<EventActionResult> {
  if (
    !isRecord(input) ||
    typeof input.title !== "string" ||
    typeof input.start !== "string" ||
    typeof input.end !== "string"
  ) {
    return INVALID_REQUEST;
  }
  return finish(
    await getCalendarService().create({
      title: input.title,
      start: input.start,
      end: input.end,
    })
  );
}

export async function editEventAction(
  id: string,
  patch: { title?: string; start?: string; end?: string }
): Promise<EventActionResult> {
  if (typeof id !== "string" || !isRecord(patch)) return INVALID_REQUEST;

  const clean: { title?: string; start?: string; end?: string } = {};
  for (const key of ["title", "start", "end"] as const) {
    const value = patch[key];
    if (value === undefined) continue;
    if (typeof value !== "string") return INVALID_REQUEST;
    clean[key] = value;
  }
  return finish(await getCalendarService().edit(id, clean));
}

export async function removeEventAction(id: string): Promise<EventActionResult> {
  if (typeof id !== "string") return INVALID_REQUEST;
  return finish(await getCalendarService().remove(id));
}
