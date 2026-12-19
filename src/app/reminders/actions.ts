"use server";

import { revalidatePath } from "next/cache";
import type { Result } from "@/lib/core/result";
import { getReminderService } from "@/lib/services/reminders";
import type {
  Reminder,
  ReminderActionResult,
  ReminderTiming,
} from "@/lib/reminders/types";

const INVALID_REQUEST = {
  ok: false,
  message: "That request wasn't valid.",
} as const;

function failure(result: { ok: false; error: { message: string; field?: string } }) {
  return { ok: false, message: result.error.message, field: result.error.field } as const;
}

/** Arguments come from the browser, so the timing shape is re-checked here. */
function parseTiming(raw: unknown): ReminderTiming | null {
  if (typeof raw !== "object" || raw === null) return null;
  const value = raw as { kind?: unknown; offsetMinutes?: unknown; at?: unknown };
  if (value.kind === "offset" && typeof value.offsetMinutes === "number") {
    return { kind: "offset", offsetMinutes: value.offsetMinutes };
  }
  if (value.kind === "absolute" && typeof value.at === "string") {
    return { kind: "absolute", at: value.at };
  }
  return null;
}

function finish(result: Result<Reminder>): ReminderActionResult<Reminder> {
  if (!result.ok) return failure(result);
  revalidatePath("/reminders");
  return { ok: true, value: result.value };
}

export async function createReminderAction(input: {
  targetType: string;
  targetId: string;
  timing: ReminderTiming;
}): Promise<ReminderActionResult<Reminder>> {
  if (typeof input !== "object" || input === null) return INVALID_REQUEST;
  const { targetType, targetId } = input;
  const timing = parseTiming(input.timing);
  if (typeof targetType !== "string" || typeof targetId !== "string" || !timing) {
    return INVALID_REQUEST;
  }
  const service = getReminderService();
  // The service re-validates the target type; an unknown string is rejected there.
  return finish(
    await service.create({
      targetType: targetType as Reminder["targetType"],
      targetId,
      timing,
    })
  );
}

export async function editReminderAction(
  reminderId: string,
  timing: ReminderTiming
): Promise<ReminderActionResult<Reminder>> {
  const parsed = parseTiming(timing);
  if (typeof reminderId !== "string" || !parsed) return INVALID_REQUEST;
  return finish(await getReminderService().edit(reminderId, parsed));
}

export async function cancelReminderAction(reminderId: string): Promise<ReminderActionResult> {
  if (typeof reminderId !== "string") return INVALID_REQUEST;
  const result = await getReminderService().cancel(reminderId);
  if (!result.ok) return failure(result);
  revalidatePath("/reminders");
  return { ok: true, value: undefined };
}
