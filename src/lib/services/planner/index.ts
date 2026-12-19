/**
 * Request-scoped Planner_Service wired to Supabase and the pure planner
 * modules. Call from Server Components, Server Actions and Route Handlers
 * only.
 */

import { createClient } from "@/lib/supabase/server";
import {
  daysBetween,
  dayRange,
  isFutureExamDate,
  isPlainDate,
  monthRange,
  todayUtc,
  weekRange,
} from "@/lib/planner/dates";
import {
  buildCalendar,
  dailyView,
  itemsInRange,
  progressCounts,
  sortPlanItems,
  weeklyView,
  withDaysRemaining,
} from "@/lib/planner/views";
import { createPlannerService, type PlannerService } from "./service";
import { createPlannerStore } from "./supabase-store";

export function getPlannerService(): PlannerService {
  return createPlannerService(createPlannerStore(createClient()), {
    today: () => todayUtc(),
    isPlainDate,
    daysBetween,
    dayRange,
    weekRange,
    monthRange,
    isFutureExamDate,
    sortPlanItems,
    itemsInRange,
    dailyView,
    weeklyView,
    progressCounts,
    buildCalendar,
    withDaysRemaining,
  });
}
