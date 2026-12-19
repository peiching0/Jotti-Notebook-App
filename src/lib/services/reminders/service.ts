/**
 * Reminder_Service: create, edit, cancel and list reminders on tasks, events
 * and goals.
 *
 * Requirements: 13.1-13.7, 20.7-20.9.
 *
 *   - the reminder time must be in the future and an offset needs a due date
 *     or start time; both rules live in the injected `resolveReminderTime`
 *     and its errors are returned unchanged (R13.1, R13.2, R13.4, R20.7, R20.8)
 *   - a rejected create or edit never reaches the store's write methods, so
 *     nothing changes
 *   - a target that is missing, owned by someone else, or addressed with a
 *     malformed id reports `not_authorized` and creates nothing (R13.3)
 *   - an edit of an offset reminder recomputes from the target's current due
 *     or start time (R13.5)
 *   - cancelling deletes the row, so the dispatcher can never deliver it
 *     (R13.6)
 *   - a reminder that is missing, owned by someone else, or addressed with a
 *     malformed id reports the same `not_authorized` error (R13.7)
 *
 * Ownership is enforced by Row Level Security and the `check_target_owner`
 * trigger, so this module is free of I/O. The pure time rules are injected
 * through `deps`.
 */

import { type Result, ok, err } from "@/lib/core/result";
import { isUuid, type StoreError } from "@/lib/services/organization/service";
import {
  REMINDER_TARGET_TYPES,
  isReminderTargetType,
  type Reminder,
  type ReminderStatus,
  type ReminderTargetOption,
  type ReminderTargetType,
  type ReminderTiming,
} from "@/lib/reminders/types";

export type { StoreError, Reminder, ReminderTargetOption };

/** A reminder row as stored; the target title is added by the service. */
export type ReminderRecord = Omit<Reminder, "targetTitle">;

/** A task, event or goal as the store reads it. */
export interface TargetRecord {
  title: string;
  /** Task due date (`YYYY-MM-DD`), event start time (ISO), or null. */
  due: string | null;
}

/** A target row for pickers and title lookups. */
export interface TargetRow extends TargetRecord {
  id: string;
}

export interface NewReminder {
  targetType: ReminderTargetType;
  targetId: string;
  /** ISO instant. */
  remindAt: string;
  offsetMinutes: number | null;
}

export interface ReminderChanges {
  /** ISO instant. */
  remindAt: string;
  offsetMinutes: number | null;
}

/**
 * The persistence port. Every method runs as the signed-in student, so rows
 * owned by anyone else are invisible: a lookup finds nothing and an update or
 * delete affects zero rows.
 */
export interface ReminderStore {
  /** `target` is null when no visible target matches. */
  getTarget(
    targetType: ReminderTargetType,
    targetId: string
  ): Promise<{ target: TargetRecord | null; error: StoreError | null }>;
  /** A target that is missing or not owned arrives as error code 23503 or 42501. */
  insert(
    reminder: NewReminder
  ): Promise<{ reminder: ReminderRecord | null; error: StoreError | null }>;
  /** `reminder` is null when no visible reminder matches. */
  getReminder(
    reminderId: string
  ): Promise<{ reminder: ReminderRecord | null; error: StoreError | null }>;
  /**
   * Only updates a reminder that is still active. `reminder` is null (with no
   * error) when no visible, active reminder matched.
   */
  update(
    reminderId: string,
    changes: ReminderChanges
  ): Promise<{ reminder: ReminderRecord | null; error: StoreError | null }>;
  /** `deleted` is false when no visible reminder matched. */
  delete(reminderId: string): Promise<{ deleted: boolean; error: StoreError | null }>;
  /** Every reminder the student owns, ordered by remind_at then id. */
  listReminders(): Promise<{ data: ReminderRecord[] | null; error: StoreError | null }>;
  /** Titles of the given targets (at most 500 ids); unreadable targets are absent. */
  listTargetTitles(
    targetType: ReminderTargetType,
    ids: readonly string[]
  ): Promise<{ data: { id: string; title: string }[] | null; error: StoreError | null }>;
  /** Every target of a type the student owns (tasks exclude completed ones), any order. */
  listTargets(
    targetType: ReminderTargetType
  ): Promise<{ data: TargetRow[] | null; error: StoreError | null }>;
}

export interface ResolvedReminderTime {
  remindAt: Date;
  offsetMinutes: number | null;
}

/** Collaborators injected so the pure time rules stay separately testable. */
export interface ReminderServiceDeps {
  now: () => Date;
  resolveReminderTime: (input: {
    now: Date;
    targetType: ReminderTargetType;
    due: string | null | undefined;
    timing: ReminderTiming;
  }) => Result<ResolvedReminderTime>;
  dueInstant: (targetType: ReminderTargetType, due: string | null | undefined) => Date | null;
  offsetFromDue: (remindAt: Date, due: Date) => number | null;
}

// PostgreSQL error codes the mapping relies on.
const FOREIGN_KEY_VIOLATION = "23503";
const INSUFFICIENT_PRIVILEGE = "42501";
const CHECK_VIOLATION = "23514";

// Keeps the `in (...)` list in the request URL short.
const ID_CHUNK = 500;

const targetNotAccessible = <T>() => err<T>("not_authorized", "That item is not accessible.", "target");

const reminderNotAccessible = <T>() => err<T>("not_authorized", "That reminder is not accessible.");

const unavailable = <T>() =>
  err<T>("service_unavailable", "We couldn't complete that request. Please try again.");

const alreadySent = <T>() =>
  err<T>("validation", "This reminder has already been sent and can't be changed.", "reminder");

const invalidTargetType = <T>() =>
  err<T>("validation", "Choose a task, event or goal.", "target");

const invalidTime = <T>() => err<T>("validation", "The reminder time is not valid.", "timing");

const isId = (value: unknown): value is string => typeof value === "string" && isUuid(value);

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function instantOf(iso: string): number {
  const ms = Date.parse(iso);
  return Number.isNaN(ms) ? 0 : ms;
}

/** Remind time, then id. Pure; returns a new array. */
export function sortReminders<T extends { remindAt: string; id: string }>(
  reminders: readonly T[]
): T[] {
  return [...reminders].sort(
    (a, b) => instantOf(a.remindAt) - instantOf(b.remindAt) || compareText(a.id, b.id)
  );
}

/** Type (task, event, goal), then title case-insensitively, then id. Pure; returns a new array. */
export function sortTargetOptions(
  options: readonly ReminderTargetOption[]
): ReminderTargetOption[] {
  const rank = (type: ReminderTargetType) => REMINDER_TARGET_TYPES.indexOf(type);
  return [...options].sort(
    (a, b) =>
      rank(a.type) - rank(b.type) ||
      compareText(a.title.toLowerCase(), b.title.toLowerCase()) ||
      compareText(a.id, b.id)
  );
}

function withTitle(record: ReminderRecord, targetTitle: string): Reminder {
  return { ...record, targetTitle };
}

function chunks<T>(items: readonly T[], size: number): T[][] {
  const out: T[][] = [];
  for (let start = 0; start < items.length; start += size) {
    out.push(items.slice(start, start + size));
  }
  return out;
}

/** A failed write that is not a not-found case. */
function writeFailure<T>(error: StoreError): Result<T> {
  if (error.code === FOREIGN_KEY_VIOLATION || error.code === INSUFFICIENT_PRIVILEGE) {
    return targetNotAccessible();
  }
  if (error.code === CHECK_VIOLATION) return invalidTime();
  return unavailable();
}

export function createReminderService(store: ReminderStore, deps: ReminderServiceDeps) {
  /** The target the caller can see, or the result to return instead. */
  async function readTarget(
    targetType: ReminderTargetType,
    targetId: string
  ): Promise<Result<TargetRecord>> {
    if (!isId(targetId)) return targetNotAccessible();
    const { target, error } = await store.getTarget(targetType, targetId);
    if (error) return unavailable();
    if (!target) return targetNotAccessible();
    return ok(target);
  }

  return {
    /** R13.1-R13.4, R20.7, R20.8. A rejected request creates nothing. */
    async create(input: {
      targetType: ReminderTargetType;
      targetId: string;
      timing: ReminderTiming;
    }): Promise<Result<Reminder>> {
      if (!isReminderTargetType(input.targetType)) return invalidTargetType();

      const target = await readTarget(input.targetType, input.targetId);
      if (!target.ok) return target;

      const resolved = deps.resolveReminderTime({
        now: deps.now(),
        targetType: input.targetType,
        due: target.value.due,
        timing: input.timing,
      });
      if (!resolved.ok) return resolved;

      const { reminder, error } = await store.insert({
        targetType: input.targetType,
        targetId: input.targetId,
        remindAt: resolved.value.remindAt.toISOString(),
        offsetMinutes: resolved.value.offsetMinutes,
      });
      if (error) return writeFailure(error);
      if (!reminder) return unavailable();
      return ok(withTitle(reminder, target.value.title));
    },

    /** R13.5, R13.7. A rejected edit leaves the reminder unchanged. */
    async edit(reminderId: string, timing: ReminderTiming): Promise<Result<Reminder>> {
      if (!isId(reminderId)) return reminderNotAccessible();

      const found = await store.getReminder(reminderId);
      if (found.error) return unavailable();
      const current = found.reminder;
      if (!current) return reminderNotAccessible();
      if (current.status !== "active") return alreadySent();

      const target = await readTarget(current.targetType, current.targetId);
      if (!target.ok) {
        return target.error.code === "not_authorized" ? reminderNotAccessible() : target;
      }

      const resolved = deps.resolveReminderTime({
        now: deps.now(),
        targetType: current.targetType,
        due: target.value.due,
        timing,
      });
      if (!resolved.ok) return resolved;

      const { reminder, error } = await store.update(reminderId, {
        remindAt: resolved.value.remindAt.toISOString(),
        offsetMinutes: resolved.value.offsetMinutes,
      });
      if (error) return writeFailure(error);
      if (!reminder) return reminderNotAccessible();
      return ok(withTitle(reminder, target.value.title));
    },

    /** R13.6, R13.7. Deleting the row means it can never be delivered. */
    async cancel(reminderId: string): Promise<Result<null>> {
      if (!isId(reminderId)) return reminderNotAccessible();

      const { deleted, error } = await store.delete(reminderId);
      if (error) return unavailable();
      if (!deleted) return reminderNotAccessible();
      return ok(null);
    },

    /** The student's reminders by time, with target titles; empty when there are none. */
    async list(): Promise<Result<Reminder[]>> {
      const { data, error } = await store.listReminders();
      if (error || !data) return unavailable();

      const idsByType = new Map<ReminderTargetType, Set<string>>();
      for (const reminder of data) {
        const ids = idsByType.get(reminder.targetType) ?? new Set<string>();
        ids.add(reminder.targetId);
        idsByType.set(reminder.targetType, ids);
      }

      const titles = new Map<string, string>();
      for (const [type, ids] of idsByType) {
        for (const chunk of chunks([...ids], ID_CHUNK)) {
          const found = await store.listTargetTitles(type, chunk);
          // Titles are decoration: an unreadable target shows as "".
          if (found.error || !found.data) continue;
          for (const row of found.data) titles.set(`${type}:${row.id}`, row.title);
        }
      }

      return ok(
        sortReminders(data).map((reminder) =>
          withTitle(reminder, titles.get(`${reminder.targetType}:${reminder.targetId}`) ?? "")
        )
      );
    },

    /** Open tasks, events and goals a reminder can be attached to. */
    async listTargets(): Promise<Result<ReminderTargetOption[]>> {
      const options: ReminderTargetOption[] = [];
      for (const type of REMINDER_TARGET_TYPES) {
        const { data, error } = await store.listTargets(type);
        if (error || !data) {
          // The goals table may not be readable yet; treat it as empty.
          if (type === "goal") continue;
          return unavailable();
        }
        for (const row of data) {
          const due = type === "goal" ? null : deps.dueInstant(type, row.due);
          options.push({ type, id: row.id, title: row.title, dueAt: due ? due.toISOString() : null });
        }
      }
      return ok(sortTargetOptions(options));
    },
  };
}

export type ReminderService = ReturnType<typeof createReminderService>;

export type { ReminderStatus };
