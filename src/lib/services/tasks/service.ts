/**
 * Task_Service: tasks and assignments.
 *
 * Requirements: 5.1-5.10, 19.4, 19.5.
 *
 *   - titles are trimmed and must be 1-200 characters (R5.2)
 *   - an optional due date must be a real calendar date in YYYY-MM-DD form
 *   - an optional priority must be Low, Medium or High (R19.4, R19.5)
 *   - a task that is missing, owned by someone else, or addressed with a
 *     malformed id reports the same `not_authorized` error, so existence is
 *     never revealed (R5.10)
 *
 * Authorization is enforced by Row Level Security: a row the student does not
 * own is invisible, so updating or deleting it affects zero rows. Dates are
 * plain `YYYY-MM-DD` strings and are compared as strings, never through
 * local-time Date objects.
 */

import { type Result, ok, err } from "@/lib/core/result";
import {
  type Priority,
  isValidCalendarDate,
  isValidPriority,
  validateTrimmedLength,
} from "@/lib/core/validation";

export const TITLE_MIN_LENGTH = 1;
export const TITLE_MAX_LENGTH = 200;

export interface Task {
  id: string;
  title: string;
  completed: boolean;
  /** Plain calendar date, `YYYY-MM-DD`. */
  dueDate: string | null;
  priority: Priority | null;
  createdAt: string;
}

/** Untrusted input for a new task. Empty or missing due date/priority means none. */
export interface TaskInput {
  title: string;
  dueDate?: string | null;
  priority?: string | null;
}

/** Untrusted partial update. Omitted fields are unchanged; ""/null clears. */
export interface TaskPatch {
  title?: string;
  dueDate?: string | null;
  priority?: string | null;
}

export interface StoreError {
  /** PostgreSQL / PostgREST error code, when available. */
  code?: string;
  message: string;
}

/** Validated values handed to the store. */
export interface TaskChanges {
  title?: string;
  completed?: boolean;
  dueDate?: string | null;
  priority?: Priority | null;
}

export interface TaskStore {
  create(values: {
    title: string;
    dueDate: string | null;
    priority: Priority | null;
  }): Promise<{ task: Task | null; error: StoreError | null }>;
  /** `task` is null when no row matched (missing or not owned). */
  update(
    id: string,
    changes: TaskChanges
  ): Promise<{ task: Task | null; error: StoreError | null }>;
  remove(id: string): Promise<{ deleted: boolean; error: StoreError | null }>;
  list(): Promise<{ data: Task[] | null; error: StoreError | null }>;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE_SHAPE = /^\d{4}-\d{2}-\d{2}$/;

const CHECK_VIOLATION = "23514";

const notAccessible = <T>() => err<T>("not_authorized", "That task is not accessible.");

const unavailable = <T>() =>
  err<T>("service_unavailable", "We couldn't complete that request. Please try again.");

const checkViolation = <T>() =>
  err<T>(
    "validation",
    `Title must be between ${TITLE_MIN_LENGTH} and ${TITLE_MAX_LENGTH} characters and priority must be Low, Medium or High.`
  );

function mapStoreError<T>(error: StoreError): Result<T> {
  return error.code === CHECK_VIOLATION ? checkViolation<T>() : unavailable<T>();
}

function validateTitle(raw: string): Result<string> {
  if (typeof raw !== "string") {
    return err("validation", "Title must be text.", "title");
  }
  const result = validateTrimmedLength(raw, "Title", TITLE_MIN_LENGTH, TITLE_MAX_LENGTH);
  return result.ok ? result : err("validation", result.error.message, "title");
}

/** `""`, null and undefined mean "no due date". */
function validateDueDate(raw: string | null | undefined): Result<string | null> {
  if (raw === undefined || raw === null || raw === "") return ok(null);
  if (typeof raw !== "string" || !DATE_SHAPE.test(raw) || !isValidCalendarDate(raw)) {
    return err("validation", "Due date must be a valid date (YYYY-MM-DD).", "dueDate");
  }
  return ok(raw);
}

/** `""`, null and undefined mean "no priority". */
function validatePriority(raw: string | null | undefined): Result<Priority | null> {
  if (raw === undefined || raw === null || raw === "") return ok(null);
  if (typeof raw !== "string" || !isValidPriority(raw)) {
    return err("validation", "Priority must be Low, Medium or High.", "priority");
  }
  return ok(raw);
}

/**
 * Display order: incomplete before completed, then due date ascending with
 * undated last, then oldest first. Pure; returns a new array.
 */
export function sortTasks(tasks: readonly Task[]): Task[] {
  return [...tasks].sort((a, b) => {
    if (a.completed !== b.completed) return a.completed ? 1 : -1;
    if (a.dueDate !== b.dueDate) {
      if (a.dueDate === null) return 1;
      if (b.dueDate === null) return -1;
      return a.dueDate < b.dueDate ? -1 : 1;
    }
    if (a.createdAt !== b.createdAt) return a.createdAt < b.createdAt ? -1 : 1;
    if (a.id !== b.id) return a.id < b.id ? -1 : 1;
    return 0;
  });
}

export function createTaskService(store: TaskStore) {
  async function update(id: string, changes: TaskChanges): Promise<Result<Task>> {
    if (typeof id !== "string" || !UUID.test(id)) return notAccessible();

    const { task, error } = await store.update(id, changes);
    if (error) return mapStoreError(error);
    if (!task) return notAccessible();
    return ok(task);
  }

  return {
    /** R5.1, R5.2, R19.4, R19.5. A new task is incomplete. */
    async create(input: TaskInput): Promise<Result<Task>> {
      const title = validateTitle(input?.title);
      if (!title.ok) return title;
      const dueDate = validateDueDate(input.dueDate);
      if (!dueDate.ok) return dueDate;
      const priority = validatePriority(input.priority);
      if (!priority.ok) return priority;

      const { task, error } = await store.create({
        title: title.value,
        dueDate: dueDate.value,
        priority: priority.value,
      });
      if (error) return mapStoreError(error);
      if (!task) return unavailable();
      return ok(task);
    },

    /** R5.3. A validation failure changes nothing and never reaches the store. */
    async edit(id: string, patch: TaskPatch): Promise<Result<Task>> {
      const changes: TaskChanges = {};

      if (patch?.title !== undefined) {
        const title = validateTitle(patch.title);
        if (!title.ok) return title;
        changes.title = title.value;
      }
      if (patch?.dueDate !== undefined) {
        const dueDate = validateDueDate(patch.dueDate);
        if (!dueDate.ok) return dueDate;
        changes.dueDate = dueDate.value;
      }
      if (patch?.priority !== undefined) {
        const priority = validatePriority(patch.priority);
        if (!priority.ok) return priority;
        changes.priority = priority.value;
      }

      if (Object.keys(changes).length === 0) {
        return err("validation", "There is nothing to change.");
      }
      return update(id, changes);
    },

    /** R5.4. */
    complete: (id: string) => update(id, { completed: true }),

    /** R5.5. */
    markIncomplete: (id: string) => update(id, { completed: false }),

    /** R5.6. */
    async remove(id: string): Promise<Result<null>> {
      if (typeof id !== "string" || !UUID.test(id)) return notAccessible();

      const { deleted, error } = await store.remove(id);
      if (error) return mapStoreError(error);
      if (!deleted) return notAccessible();
      return ok(null);
    },

    /** R5.7-R5.9. A student with no tasks gets an empty list. */
    async list(): Promise<Result<Task[]>> {
      const { data, error } = await store.list();
      if (error) return mapStoreError(error);
      if (!data) return unavailable();
      return ok(sortTasks(data));
    },
  };
}

export type TaskService = ReturnType<typeof createTaskService>;
