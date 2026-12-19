/**
 * Shared reminder and notification types. Pure types and constants: safe to
 * import from server code, client components and tests.
 */

export const REMINDER_TARGET_TYPES = ["task", "event", "goal"] as const;
export type ReminderTargetType = (typeof REMINDER_TARGET_TYPES)[number];

export function isReminderTargetType(value: unknown): value is ReminderTargetType {
  return (
    typeof value === "string" && (REMINDER_TARGET_TYPES as readonly string[]).includes(value)
  );
}

/** active: waiting for its time. delivered: at least one channel succeeded. failed: gave up. */
export type ReminderStatus = "active" | "delivered" | "failed";

/** When a reminder should fire: a number of minutes before the target's due/start time, or an absolute instant. */
export type ReminderTiming =
  | { kind: "offset"; offsetMinutes: number }
  | { kind: "absolute"; at: string };

export interface Reminder {
  id: string;
  targetType: ReminderTargetType;
  targetId: string;
  /** Title of the task, event or goal (resolved when listing; "" if unavailable). */
  targetTitle: string;
  /** ISO instant (UTC). */
  remindAt: string;
  /** Minutes before the due/start time for an offset reminder; null for an absolute one. */
  offsetMinutes: number | null;
  status: ReminderStatus;
  createdAt: string;
}

/** An in-app notification delivered to the student. */
export interface Notification {
  id: string;
  title: string;
  body: string;
  /** ISO instant. */
  createdAt: string;
  /** ISO instant, or null while unread. */
  readAt: string | null;
}

/** What reminder and notification Server Actions return to client components. */
export type ReminderActionResult<T = undefined> =
  | { ok: true; value: T }
  | { ok: false; message: string; field?: string };

/** A task, event or goal a reminder can be attached to, for pickers. */
export interface ReminderTargetOption {
  type: ReminderTargetType;
  id: string;
  title: string;
  /** ISO instant of the due date (tasks) or start time (events); null for goals and undated tasks. */
  dueAt: string | null;
}

/** A reminder fires within this window after its time to count as delivered on time (R13.8). */
export const DELIVERY_WINDOW_MS = 60_000;

/** Longest offset accepted: one year in minutes. */
export const MAX_OFFSET_MINUTES = 366 * 24 * 60;
