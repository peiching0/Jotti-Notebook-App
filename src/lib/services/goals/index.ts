/**
 * Request-scoped Goal_Service wired to Supabase. Call from Server
 * Components, Server Actions and Route Handlers only.
 */

import { ok } from "@/lib/core/result";
import { createClient } from "@/lib/supabase/server";
import { getReminderService } from "@/lib/services/reminders";
import { createGoalService, type GoalService } from "./service";
import { createGoalStore } from "./supabase-store";

export function getGoalService(): GoalService {
  return createGoalService(createGoalStore(createClient()), {
    async createGoalReminder(goalId, at) {
      const created = await getReminderService().create({
        targetType: "goal",
        targetId: goalId,
        timing: { kind: "absolute", at },
      });
      if (!created.ok) return created;
      return ok({ remindAt: created.value.remindAt });
    },
  });
}
