/**
 * Pure reminder time rules. No I/O, no clock access: callers pass `now`.
 *
 * Requirements: 13.1 (offset or absolute reminder, future only), 13.2 (past or
 * present time rejected), 13.4 (offset needs a due date or start time),
 * 13.5 (nothing is created on rejection), 20.7 and 20.8 (goal reminders are
 * absolute and must be in the future).
 */

import { err, ok, type Result } from "@/lib/core/result";
import {
  MAX_OFFSET_MINUTES,
  type ReminderTargetType,
  type ReminderTiming,
} from "@/lib/reminders/types";

const MS_PER_MINUTE = 60_000;

const INSTANT_PATTERN =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?(Z|[+-]\d{2}:\d{2})$/;
const DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;

const NO_DUE_MESSAGE =
  "This item has no due date or start time, so a reminder can't be set before it.";
const FUTURE_MESSAGE = "The reminder time must be in the future.";

/** True when year/month/day denote a real calendar date in years 0100-9999. */
function isRealDate(year: number, month: number, day: number): boolean {
  if (year < 100 || year > 9999) return false;
  if (month < 1 || month > 12) return false;
  if (day < 1 || day > 31) return false;
  const d = new Date(Date.UTC(year, month - 1, day));
  return (
    d.getUTCFullYear() === year && d.getUTCMonth() === month - 1 && d.getUTCDate() === day
  );
}

/** Parse an ISO 8601 instant strictly; returns null when invalid (R13.1). */
export function parseReminderInstant(value: string): Date | null {
  if (typeof value !== "string") return null;
  const m = INSTANT_PATTERN.exec(value);
  if (!m) return null;

  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  const hour = Number(m[4]);
  const minute = Number(m[5]);
  const second = m[6] === undefined ? 0 : Number(m[6]);
  const milli = m[7] === undefined ? 0 : Number(m[7].padEnd(3, "0"));
  const zone = m[8];

  if (!isRealDate(year, month, day)) return null;
  if (hour > 23 || minute > 59 || second > 59) return null;

  let zoneMinutes = 0;
  if (zone !== "Z") {
    const zoneHour = Number(zone.slice(1, 3));
    const zoneMinute = Number(zone.slice(4, 6));
    if (zoneHour > 23 || zoneMinute > 59) return null;
    zoneMinutes = (zone[0] === "-" ? -1 : 1) * (zoneHour * 60 + zoneMinute);
  }

  const ms =
    Date.UTC(year, month - 1, day, hour, minute, second, milli) - zoneMinutes * MS_PER_MINUTE;
  const result = new Date(ms);
  return Number.isNaN(result.getTime()) ? null : result;
}

/**
 * The moment a target is "due": a task's due date (YYYY-MM-DD) is the start of
 * that day in UTC; an event's start is its start instant; a goal has none
 * (R13.4, R20.7). A task value that is a full ISO instant is also accepted.
 * Returns null if absent or invalid.
 */
export function dueInstant(
  targetType: ReminderTargetType,
  due: string | null | undefined
): Date | null {
  if (typeof due !== "string") return null;
  if (targetType === "goal") return null;
  if (targetType === "task") {
    const m = DATE_PATTERN.exec(due);
    if (m) {
      const year = Number(m[1]);
      const month = Number(m[2]);
      const day = Number(m[3]);
      if (!isRealDate(year, month, day)) return null;
      return new Date(Date.UTC(year, month - 1, day));
    }
    return parseReminderInstant(due);
  }
  if (targetType === "event") return parseReminderInstant(due);
  return null;
}

export interface ResolvedReminder {
  remindAt: Date;
  offsetMinutes: number | null;
}

/** True iff the reminder time is strictly after now (R13.1, R13.2). */
export function isFutureTime(remindAt: Date, now: Date): boolean {
  if (!(remindAt instanceof Date) || !(now instanceof Date)) return false;
  const r = remindAt.getTime();
  const n = now.getTime();
  if (Number.isNaN(r) || Number.isNaN(n)) return false;
  return r > n;
}

/**
 * Resolve a requested timing into the reminder instant and check the
 * future-time rule (R13.1, R13.2, R13.4, R13.5, R20.7, R20.8).
 *
 * Checks run in order: timing shape, due/start presence (offset only), then
 * the future rule. On any failure nothing is resolved.
 */
export function resolveReminderTime(input: {
  now: Date;
  targetType: ReminderTargetType;
  /** The task's due date (YYYY-MM-DD), the event's start (ISO), or null/undefined. */
  due: string | null | undefined;
  timing: ReminderTiming;
}): Result<ResolvedReminder> {
  const { now, targetType, due } = input;
  const timing: unknown = input.timing;

  if (typeof timing !== "object" || timing === null) {
    return err("validation", "Choose when to be reminded.", "timing");
  }
  const t = timing as { kind?: unknown; offsetMinutes?: unknown; at?: unknown };

  let remindAt: Date;
  let offsetMinutes: number | null;

  if (t.kind === "offset") {
    const offset = t.offsetMinutes;
    if (
      typeof offset !== "number" ||
      !Number.isFinite(offset) ||
      !Number.isInteger(offset) ||
      offset < 0 ||
      offset > MAX_OFFSET_MINUTES
    ) {
      return err(
        "validation",
        `The offset must be a whole number of minutes from 0 to ${MAX_OFFSET_MINUTES}.`,
        "offsetMinutes"
      );
    }
    const dueAt = dueInstant(targetType, due);
    if (dueAt === null) return err("validation", NO_DUE_MESSAGE, "timing");
    remindAt = new Date(dueAt.getTime() - offset * MS_PER_MINUTE);
    offsetMinutes = offset;
  } else if (t.kind === "absolute") {
    const parsed = typeof t.at === "string" ? parseReminderInstant(t.at) : null;
    if (parsed === null) {
      return err("validation", "Enter a valid date and time for the reminder.", "at");
    }
    remindAt = parsed;
    offsetMinutes = null;
  } else {
    return err("validation", "Choose when to be reminded.", "timing");
  }

  if (Number.isNaN(remindAt.getTime()) || !isFutureTime(remindAt, now)) {
    return err("validation", FUTURE_MESSAGE, "timing");
  }
  return ok({ remindAt, offsetMinutes });
}

/**
 * Whole-minute offset between a due instant and a reminder instant, when the
 * reminder is at or before the due instant and exactly on a minute boundary;
 * otherwise null. Used to show an existing reminder as "N minutes before".
 */
export function offsetFromDue(remindAt: Date, due: Date): number | null {
  if (!(remindAt instanceof Date) || !(due instanceof Date)) return null;
  const diff = due.getTime() - remindAt.getTime();
  if (!Number.isFinite(diff) || diff < 0 || diff % MS_PER_MINUTE !== 0) return null;
  return diff / MS_PER_MINUTE;
}
