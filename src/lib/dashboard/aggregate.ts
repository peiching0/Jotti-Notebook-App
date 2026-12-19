/**
 * Pure dashboard assembly (R14.1-R14.10). No I/O and no clock: the caller
 * passes `now`. Every row carries its owner id and rows of other students are
 * dropped first, so nothing of another student contributes to any aggregate
 * (R14.10).
 */

import { compareDates, isPlainDate, todayUtc } from "@/lib/planner/dates";
import {
  DAILY_GOALS_LIMIT,
  RECENT_PAGES_LIMIT,
  UPCOMING_LIMIT,
  type DailyGoal,
  type DashboardData,
  type ProgressCounts,
  type RecentPage,
  type StudyProgress,
  type TodayPlanItem,
  type UpcomingItem,
} from "./types";
import { FIRST_NOTE_MESSAGE, pickMotivationalMessage } from "./messages";

export interface OwnedRows {
  profile: { ownerId: string; displayName: string } | null;
  pages: { ownerId: string; id: string; title: string; lastEditedAt: string }[];
  subjects: { ownerId: string; id: string }[];
  tasks: { ownerId: string; id: string; title: string; completed: boolean; dueDate: string | null }[];
  events: { ownerId: string; id: string; title: string; startTime: string }[];
  goals: {
    ownerId: string;
    id: string;
    title: string;
    progress: number;
    completed: boolean;
    createdAt: string;
  }[];
  planItems: {
    ownerId: string;
    id: string;
    title: string;
    scheduledDate: string;
    completed: boolean;
  }[];
}

const DEFAULT_NAME = "Student";

/** Whole percent of `done` over `total`; null when there is nothing to measure. */
export function progressPercent(done: number, total: number): number | null {
  if (!(total > 0)) return null;
  return Math.round((done / total) * 100);
}

const compareText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** Instant of an ISO string in ms; -Infinity when unparsable so it sorts last in descending order. */
function instantOrFloor(value: string): number {
  const ms = Date.parse(value);
  return Number.isNaN(ms) ? Number.NEGATIVE_INFINITY : ms;
}

function counts(rows: readonly { completed: boolean }[]): ProgressCounts {
  let completed = 0;
  for (const row of rows) if (row.completed) completed++;
  return { completed, total: rows.length };
}

interface UpcomingEntry {
  item: UpcomingItem;
  instant: number;
}

function upcomingItems(
  tasks: OwnedRows["tasks"],
  events: OwnedRows["events"],
  today: string,
  nowMs: number
): UpcomingItem[] {
  const entries: UpcomingEntry[] = [];
  for (const task of tasks) {
    const due = task.dueDate;
    if (due === null || !isPlainDate(due) || compareDates(due, today) < 0) continue;
    entries.push({
      item: { type: "task", id: task.id, title: task.title, when: due, completed: task.completed },
      instant: Date.parse(`${due}T00:00:00.000Z`),
    });
  }
  for (const event of events) {
    const instant = Date.parse(event.startTime);
    if (Number.isNaN(instant) || instant < nowMs) continue;
    entries.push({
      item: { type: "event", id: event.id, title: event.title, when: event.startTime, completed: false },
      instant,
    });
  }
  entries.sort((a, b) => {
    if (a.instant !== b.instant) return a.instant < b.instant ? -1 : 1;
    if (a.item.type !== b.item.type) return a.item.type === "task" ? -1 : 1;
    return (
      compareText(a.item.title.toLowerCase(), b.item.title.toLowerCase()) ||
      compareText(a.item.id, b.item.id)
    );
  });
  return entries.slice(0, UPCOMING_LIMIT).map((entry) => entry.item);
}

export function assembleDashboard(input: {
  userId: string;
  now: Date;
  rows: OwnedRows;
}): DashboardData {
  const { userId, now, rows } = input;
  const mine = <T extends { ownerId: string }>(list: readonly T[]): T[] =>
    list.filter((row) => row.ownerId === userId);

  const pages = mine(rows.pages);
  const subjects = mine(rows.subjects);
  const tasks = mine(rows.tasks);
  const events = mine(rows.events);
  const goals = mine(rows.goals);
  const planItems = mine(rows.planItems);
  const profile = rows.profile && rows.profile.ownerId === userId ? rows.profile : null;

  const today = todayUtc(now);
  const displayName = profile && profile.displayName.trim() ? profile.displayName.trim() : DEFAULT_NAME;

  const recentPages: RecentPage[] = [...pages]
    .sort((a, b) => {
      const diff = instantOrFloor(b.lastEditedAt) - instantOrFloor(a.lastEditedAt);
      if (diff !== 0 && !Number.isNaN(diff)) return diff < 0 ? -1 : 1;
      return compareText(a.id, b.id);
    })
    .slice(0, RECENT_PAGES_LIMIT)
    .map((page) => ({ id: page.id, title: page.title, lastEditedAt: page.lastEditedAt }));

  const taskCounts = counts(tasks);
  const goalCounts = counts(goals);
  const planCounts = counts(planItems);
  const done = taskCounts.completed + goalCounts.completed + planCounts.completed;
  const total = taskCounts.total + goalCounts.total + planCounts.total;
  const overallPercent = progressPercent(done, total);
  const progress: StudyProgress = {
    tasks: taskCounts,
    goals: goalCounts,
    planItems: planCounts,
    overallPercent,
  };

  const dailyGoals: DailyGoal[] = goals
    .filter((goal) => !goal.completed)
    .sort((a, b) => {
      const diff = instantOrFloor(b.createdAt) - instantOrFloor(a.createdAt);
      if (diff !== 0 && !Number.isNaN(diff)) return diff < 0 ? -1 : 1;
      return compareText(a.id, b.id);
    })
    .slice(0, DAILY_GOALS_LIMIT)
    .map((goal) => ({ id: goal.id, title: goal.title, progress: goal.progress }));

  const todayPlan: TodayPlanItem[] = planItems
    .filter((item) => item.scheduledDate === today)
    .sort(
      (a, b) =>
        Number(a.completed) - Number(b.completed) ||
        compareText(a.title.toLowerCase(), b.title.toLowerCase()) ||
        compareText(a.id, b.id)
    )
    .map((item) => ({ id: item.id, title: item.title, completed: item.completed }));

  const isEmpty =
    pages.length === 0 &&
    subjects.length === 0 &&
    tasks.length === 0 &&
    events.length === 0 &&
    goals.length === 0;

  return {
    displayName,
    pageCount: pages.length,
    subjectCount: subjects.length,
    upcoming: upcomingItems(tasks, events, today, now.getTime()),
    recentPages,
    progress,
    dailyGoals,
    todayPlan,
    motivationalMessage: isEmpty ? FIRST_NOTE_MESSAGE : pickMotivationalMessage(today, overallPercent),
    isEmpty,
    today,
  };
}
