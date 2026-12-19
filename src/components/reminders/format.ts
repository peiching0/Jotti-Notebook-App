/**
 * Pure helpers for the reminders UI. Times shown to the student are always local;
 * times sent to the server are always UTC ISO strings.
 */
import { localInputToIso, toLocalInput } from "@/components/calendar/month";
import {
  MAX_OFFSET_MINUTES,
  type Reminder,
  type ReminderTargetType,
  type ReminderTiming,
} from "@/lib/reminders/types";

export type OffsetUnit = "minutes" | "hours" | "days";

export const UNIT_MINUTES: Record<OffsetUnit, number> = {
  minutes: 1,
  hours: 60,
  days: 1440,
};

export const TARGET_TYPE_LABEL: Record<ReminderTargetType, string> = {
  task: "Task",
  event: "Event",
  goal: "Goal",
};

export const TARGET_GROUP_LABEL: Record<ReminderTargetType, string> = {
  task: "Tasks",
  event: "Events",
  goal: "Goals",
};

/** "Mar 10, 2027, 9:00 AM" in the browser's time zone. */
export function formatLocal(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" }).format(
    date
  );
}

/** Long local form including the time zone name, for tooltips. */
export function formatLocalLong(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return new Intl.DateTimeFormat(undefined, { dateStyle: "full", timeStyle: "long" }).format(date);
}

/** Largest unit that divides the offset exactly. */
export function bestUnit(minutes: number): { amount: number; unit: OffsetUnit } {
  if (minutes > 0 && minutes % UNIT_MINUTES.days === 0) {
    return { amount: minutes / UNIT_MINUTES.days, unit: "days" };
  }
  if (minutes > 0 && minutes % UNIT_MINUTES.hours === 0) {
    return { amount: minutes / UNIT_MINUTES.hours, unit: "hours" };
  }
  return { amount: minutes, unit: "minutes" };
}

function plural(amount: number, singular: string): string {
  return `${amount} ${amount === 1 ? singular : `${singular}s`}`;
}

/** "1 day before", "90 minutes before", "At the due time". */
export function offsetText(minutes: number, targetType: ReminderTargetType): string {
  const anchor = targetType === "event" ? "start time" : "due time";
  if (minutes === 0) return `At the ${anchor}`;
  const { amount, unit } = bestUnit(minutes);
  const noun = unit === "days" ? "day" : unit === "hours" ? "hour" : "minute";
  return `${plural(amount, noun)} before`;
}

export interface TimingDraft {
  mode: "offset" | "absolute";
  amount: string;
  unit: OffsetUnit;
  /** `datetime-local` value (local time). */
  at: string;
}

export function emptyDraft(offsetAllowed: boolean): TimingDraft {
  return { mode: offsetAllowed ? "offset" : "absolute", amount: "1", unit: "days", at: "" };
}

export function draftFromReminder(reminder: Reminder): TimingDraft {
  const at = toLocalInput(new Date(reminder.remindAt));
  if (reminder.offsetMinutes !== null) {
    const { amount, unit } = bestUnit(reminder.offsetMinutes);
    return { mode: "offset", amount: String(amount), unit, at };
  }
  return { mode: "absolute", amount: "1", unit: "days", at };
}

export type TimingBuild =
  | { ok: true; timing: ReminderTiming }
  | { ok: false; message: string; field: "timing" };

/** Convert the form draft to the timing sent to the server (absolute instants as UTC ISO). */
export function buildTiming(draft: TimingDraft, offsetAllowed: boolean): TimingBuild {
  if (draft.mode === "offset") {
    if (!offsetAllowed) {
      return {
        ok: false,
        field: "timing",
        message: "This item has no due date or start time. Choose a specific time instead.",
      };
    }
    const text = draft.amount.trim();
    if (!/^\d+$/.test(text)) {
      return {
        ok: false,
        field: "timing",
        message: "Enter a whole number of minutes, hours or days.",
      };
    }
    const offsetMinutes = Number(text) * UNIT_MINUTES[draft.unit];
    if (!Number.isSafeInteger(offsetMinutes) || offsetMinutes > MAX_OFFSET_MINUTES) {
      return {
        ok: false,
        field: "timing",
        message: "That is too far ahead. Choose up to 366 days before.",
      };
    }
    return { ok: true, timing: { kind: "offset", offsetMinutes } };
  }
  const at = localInputToIso(draft.at);
  if (at === null) {
    return { ok: false, field: "timing", message: "Choose a date and time for the reminder." };
  }
  return { ok: true, timing: { kind: "absolute", at } };
}

/** Current local time rounded up to the next full minute, as a `datetime-local` value. */
export function nextMinuteLocalInput(now: Date): string {
  const next = new Date(now);
  if (next.getSeconds() > 0 || next.getMilliseconds() > 0) {
    next.setMinutes(next.getMinutes() + 1, 0, 0);
  }
  return toLocalInput(next);
}

export const TIMING_FIELDS = ["timing", "offsetMinutes", "at"] as const;

export function isTimingField(field: string | undefined): boolean {
  return field !== undefined && (TIMING_FIELDS as readonly string[]).includes(field);
}
