/**
 * Small helpers shared by the planner components. Dates are plain
 * `YYYY-MM-DD` strings; formatting uses a fixed locale and UTC so the server
 * and the browser render the same text.
 */

import { addDays, isPlainDate } from "@/lib/planner/dates";
import type { PlannerPriority, PlannerView } from "@/lib/planner/types";

export interface Feedback {
  /** Which form or row the message belongs to, e.g. "add" or "edit:<id>". */
  scope: string;
  message: string;
  field?: string;
}

export interface SubjectOption {
  id: string;
  name: string;
  color: string;
}

export const PRIORITY_LEVELS: readonly PlannerPriority[] = ["Low", "Medium", "High"];

/** The student's local calendar date as YYYY-MM-DD. */
export function localToday(now: Date = new Date()): string {
  const year = String(now.getFullYear()).padStart(4, "0");
  const month = String(now.getMonth() + 1).padStart(2, "0");
  const day = String(now.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

/** The first day of the month `months` away from `date`, or null when out of range. */
export function shiftMonth(date: string, months: number): string | null {
  if (!isPlainDate(date)) return null;
  const total = Number(date.slice(0, 4)) * 12 + (Number(date.slice(5, 7)) - 1) + months;
  const year = Math.floor(total / 12);
  const month = (total % 12) + 1;
  const result = `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-01`;
  return isPlainDate(result) ? result : null;
}

/** `date` moved by one step of the view (1 day, 7 days or 1 month), or null when out of range. */
export function stepDate(view: PlannerView, date: string, direction: 1 | -1): string | null {
  if (view === "calendar") return shiftMonth(date, direction);
  try {
    return addDays(date, direction * (view === "week" ? 7 : 1));
  } catch {
    return null;
  }
}

export function plannerHref(view: PlannerView, date: string, today: string): string {
  const params = new URLSearchParams({ view, date, today });
  return `/planner?${params.toString()}`;
}

function utcDate(date: string): Date {
  return new Date(Date.UTC(Number(date.slice(0, 4)), Number(date.slice(5, 7)) - 1, Number(date.slice(8, 10))));
}

export function formatDate(
  date: string,
  options: Intl.DateTimeFormatOptions = { weekday: "short", month: "short", day: "numeric", year: "numeric" }
): string {
  if (!isPlainDate(date)) return date;
  return utcDate(date).toLocaleDateString("en-US", { ...options, timeZone: "UTC" });
}

export function formatMonth(date: string): string {
  return formatDate(date, { month: "long", year: "numeric" });
}

/** "Biology exam: 12 days to go", "Today!" or "Passed" style text. */
export function countdownText(daysRemaining: number): string {
  if (daysRemaining === 0) return "Today!";
  if (daysRemaining < 0) return "Passed";
  return `${daysRemaining} ${daysRemaining === 1 ? "day" : "days"} to go`;
}

/** Compact form for calendar cells. */
export function countdownShort(daysRemaining: number): string {
  if (daysRemaining === 0) return "today";
  if (daysRemaining < 0) return "passed";
  return `${daysRemaining} ${daysRemaining === 1 ? "day" : "days"}`;
}
