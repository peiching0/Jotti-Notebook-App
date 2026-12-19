/**
 * Request-scoped Reminder_Service wired to Supabase. Call from Server
 * Components, Server Actions and Route Handlers only.
 */

import { createClient } from "@/lib/supabase/server";
import { dueInstant, offsetFromDue, resolveReminderTime } from "@/lib/reminders/time";
import { createReminderService, type ReminderService } from "./service";
import { createReminderStore } from "./supabase-store";

export function getReminderService(): ReminderService {
  return createReminderService(createReminderStore(createClient()), {
    now: () => new Date(),
    resolveReminderTime,
    dueInstant,
    offsetFromDue,
  });
}
