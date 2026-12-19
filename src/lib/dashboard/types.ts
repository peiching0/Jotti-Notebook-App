/**
 * Shared dashboard types. Pure types and constants: safe to import from
 * server code, client components and tests.
 */

import type { ProgressCounts } from "@/lib/planner/types";

export type { ProgressCounts };

/** R14.5: the dashboard shows the 5 most recently edited pages. */
export const RECENT_PAGES_LIMIT = 5;
/** Upcoming deadlines are capped so the card stays readable. */
export const UPCOMING_LIMIT = 8;
/** Daily goals shown on the dashboard. */
export const DAILY_GOALS_LIMIT = 5;

/** A deadline that has not passed yet: a task due on or after today, or an event starting at or after now (R14.4). */
export interface UpcomingItem {
  type: "task" | "event";
  id: string;
  title: string;
  /** Tasks: the due date as YYYY-MM-DD. Events: the start as an ISO instant. */
  when: string;
  /** Tasks only; events are always false. */
  completed: boolean;
}

/** R14.5 */
export interface RecentPage {
  id: string;
  title: string;
  /** ISO instant. */
  lastEditedAt: string;
}

/** R14.7: completed and total counts per kind of work. `overallPercent` is null when there is nothing to measure. */
export interface StudyProgress {
  tasks: ProgressCounts;
  goals: ProgressCounts;
  planItems: ProgressCounts;
  /** Whole percent 0 to 100 of completed over total across the three kinds; null when the total is 0. */
  overallPercent: number | null;
}

/** R14.8: a goal that is not finished yet, shown as a daily goal. */
export interface DailyGoal {
  id: string;
  title: string;
  /** Integer 0 to 100. */
  progress: number;
}

/** Study plan item scheduled for today. */
export interface TodayPlanItem {
  id: string;
  title: string;
  completed: boolean;
}

export interface DashboardData {
  /** R14.1 */
  displayName: string;
  /** R14.2 */
  pageCount: number;
  /** R14.3 */
  subjectCount: number;
  /** R14.4: ascending by due date / start time. */
  upcoming: UpcomingItem[];
  /** R14.5: newest edit first, at most RECENT_PAGES_LIMIT. */
  recentPages: RecentPage[];
  /** R14.7 */
  progress: StudyProgress;
  /** R14.8 */
  dailyGoals: DailyGoal[];
  todayPlan: TodayPlanItem[];
  /** R14.8 */
  motivationalMessage: string;
  /** R14.9: the student owns no pages, subjects, tasks, events or goals. */
  isEmpty: boolean;
  /** The UTC calendar date the dashboard was assembled for (YYYY-MM-DD). */
  today: string;
}

/** What the dashboard Server Actions return to client components. */
export type DashboardActionResult<T = undefined> =
  | { ok: true; value: T }
  | { ok: false; message: string; field?: string };
