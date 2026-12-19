/**
 * Shared planner types. Pure types: safe to import from server code, client
 * components and tests.
 *
 * Dates are plain calendar dates as `YYYY-MM-DD` strings. They are compared as
 * strings and never converted through local-time Date objects.
 */

export type PlannerPriority = "Low" | "Medium" | "High";

export interface StudyPlanItem {
  id: string;
  title: string;
  /** YYYY-MM-DD */
  scheduledDate: string;
  priority: PlannerPriority | null;
  completed: boolean;
  subjectId: string | null;
  /** Resolved when listing; null when there is no subject. */
  subjectName: string | null;
  subjectColor: string | null;
}

export interface ExamCountdown {
  id: string;
  label: string;
  /** YYYY-MM-DD */
  examDate: string;
  /** Whole days from "today" to the exam date, computed when listing. 0 means the exam is today; negative values mean it has passed. */
  daysRemaining: number;
}

/** An assignment deadline: an incomplete or complete task with a due date. */
export interface AssignmentDeadline {
  id: string;
  title: string;
  /** YYYY-MM-DD */
  dueDate: string;
  priority: PlannerPriority | null;
  completed: boolean;
}

/** An inclusive date range. Both ends are YYYY-MM-DD and from <= to. */
export interface DateRange {
  from: string;
  to: string;
}

export interface ProgressCounts {
  completed: number;
  total: number;
}

/** What the calendar view shows on one date (R19.9). */
export interface CalendarDay {
  /** YYYY-MM-DD */
  date: string;
  items: StudyPlanItem[];
  deadlines: AssignmentDeadline[];
  countdowns: ExamCountdown[];
}

/** What planner Server Actions return to client components. */
export type PlannerActionResult<T = undefined> =
  | { ok: true; value: T }
  | { ok: false; message: string; field?: string };

export const PLANNER_VIEWS = ["day", "week", "calendar"] as const;
export type PlannerView = (typeof PLANNER_VIEWS)[number];

export function isPlannerView(value: unknown): value is PlannerView {
  return typeof value === "string" && (PLANNER_VIEWS as readonly string[]).includes(value);
}
