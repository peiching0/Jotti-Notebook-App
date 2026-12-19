/**
 * Pure selection and grouping for the study planner (R19.6-R19.10).
 * No function mutates its inputs.
 */
import { daysRemaining, dayRange, eachDate, isWithin, weekRange } from "./dates";
import type {
  AssignmentDeadline,
  CalendarDay,
  DateRange,
  ExamCountdown,
  PlannerPriority,
  ProgressCounts,
  StudyPlanItem,
} from "./types";

const PRIORITY_RANK: Record<PlannerPriority, number> = { High: 0, Medium: 1, Low: 2 };

function priorityRank(priority: PlannerPriority | null): number {
  return priority === null ? 3 : PRIORITY_RANK[priority];
}

function cmp(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function cmpCaseInsensitive(a: string, b: string): number {
  return cmp(a.toLowerCase(), b.toLowerCase());
}

function comparePlanItems(a: StudyPlanItem, b: StudyPlanItem): number {
  return (
    cmp(a.scheduledDate, b.scheduledDate) ||
    priorityRank(a.priority) - priorityRank(b.priority) ||
    Number(a.completed) - Number(b.completed) ||
    cmpCaseInsensitive(a.title, b.title) ||
    cmp(a.id, b.id)
  );
}

/** Sort: scheduledDate asc, priority High > Medium > Low > none, incomplete first, title (case-insensitive), id. */
export function sortPlanItems(items: readonly StudyPlanItem[]): StudyPlanItem[] {
  return [...items].sort(comparePlanItems);
}

/** R19.6: items whose scheduledDate is within the range (inclusive), sorted; a new array. */
export function itemsInRange(items: readonly StudyPlanItem[], range: DateRange): StudyPlanItem[] {
  return sortPlanItems(items.filter((item) => isWithin(item.scheduledDate, range)));
}

/** R19.6: the plan items scheduled on `date`. */
export function dailyView(items: readonly StudyPlanItem[], date: string): StudyPlanItem[] {
  return itemsInRange(items, dayRange(date));
}

/** R19.6: the plan items scheduled in the Monday-Sunday week containing `date`. */
export function weeklyView(items: readonly StudyPlanItem[], date: string): StudyPlanItem[] {
  return itemsInRange(items, weekRange(date));
}

/** R19.10: completed count and total count of the given items. */
export function progressCounts(items: readonly StudyPlanItem[]): ProgressCounts {
  let completed = 0;
  for (const item of items) if (item.completed) completed++;
  return { completed, total: items.length };
}

/**
 * R19.9: one CalendarDay per date from range.from to range.to inclusive. Plan
 * items, deadlines and countdowns appear only on their own date; anything
 * outside the range is omitted. Throws RangeError for invalid or oversized ranges.
 */
export function buildCalendar(input: {
  range: DateRange;
  items: readonly StudyPlanItem[];
  deadlines: readonly AssignmentDeadline[];
  countdowns: readonly ExamCountdown[];
}): CalendarDay[] {
  const dates = eachDate(input.range);
  const days = new Map<string, CalendarDay>();
  for (const date of dates) {
    days.set(date, { date, items: [], deadlines: [], countdowns: [] });
  }

  for (const item of sortPlanItems(input.items)) {
    days.get(item.scheduledDate)?.items.push(item);
  }

  const deadlines = [...input.deadlines].sort(
    (a, b) =>
      priorityRank(a.priority) - priorityRank(b.priority) ||
      cmpCaseInsensitive(a.title, b.title) ||
      cmp(a.id, b.id)
  );
  for (const deadline of deadlines) {
    days.get(deadline.dueDate)?.deadlines.push(deadline);
  }

  const countdowns = [...input.countdowns].sort(
    (a, b) => cmpCaseInsensitive(a.label, b.label) || cmp(a.id, b.id)
  );
  for (const countdown of countdowns) {
    days.get(countdown.examDate)?.countdowns.push(countdown);
  }

  return dates.map((date) => days.get(date) as CalendarDay);
}

/** R19.7: attach daysRemaining (relative to `today`) to raw countdowns, sorted by examDate, label, id. */
export function withDaysRemaining(
  countdowns: readonly { id: string; label: string; examDate: string }[],
  today: string
): ExamCountdown[] {
  return countdowns
    .map((c) => ({
      id: c.id,
      label: c.label,
      examDate: c.examDate,
      daysRemaining: daysRemaining(c.examDate, today),
    }))
    .sort(
      (a, b) =>
        cmp(a.examDate, b.examDate) || cmpCaseInsensitive(a.label, b.label) || cmp(a.id, b.id)
    );
}
