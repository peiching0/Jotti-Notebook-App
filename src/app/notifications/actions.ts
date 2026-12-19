"use server";

import { revalidatePath } from "next/cache";
import type { Result } from "@/lib/core/result";
import type { ReminderActionResult } from "@/lib/reminders/types";
import { getNotificationService } from "@/lib/services/notifications";

const INVALID_REQUEST = {
  ok: false,
  message: "That request wasn't valid.",
} as const;

function finish(result: Result<null>): ReminderActionResult {
  if (!result.ok) {
    return { ok: false, message: result.error.message, field: result.error.field };
  }
  revalidatePath("/notifications");
  return { ok: true, value: undefined };
}

/** Arguments come from the browser, so their types are re-checked here. */
export async function markNotificationReadAction(id: string): Promise<ReminderActionResult> {
  if (typeof id !== "string") return INVALID_REQUEST;
  return finish(await getNotificationService().markRead(id));
}

export async function markAllNotificationsReadAction(): Promise<ReminderActionResult> {
  return finish(await getNotificationService().markAllRead());
}

export async function deleteNotificationAction(id: string): Promise<ReminderActionResult> {
  if (typeof id !== "string") return INVALID_REQUEST;
  return finish(await getNotificationService().remove(id));
}
