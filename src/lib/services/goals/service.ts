/**
 * Goal_Service: goals with progress tracking.
 *
 * Requirements: 20.1-20.10.
 *
 *   - titles are trimmed and 1-200 characters, descriptions trimmed and at most
 *     1000 characters (R20.2)
 *   - progress is an integer from 0 to 100 inclusive; anything else is rejected
 *     and the goal is left unchanged (R20.3, R20.4)
 *   - completing a goal sets completed and progress 100 in one update (R20.5)
 *   - a goal that is missing, owned by someone else, or addressed with a
 *     malformed id reports the same `not_authorized` error, so existence is
 *     never revealed (R20.9)
 *
 * Authorization is enforced by Row Level Security: a row the student does not
 * own is invisible, so updating or deleting it affects zero rows. The reminder
 * time rule (R20.7, R20.8) belongs to the Reminder_Service and is reached
 * through an injected dependency.
 */

import { type Result, ok, err } from "@/lib/core/result";
import { validateTrimmedLength } from "@/lib/core/validation";
import { GOAL_DESCRIPTION_MAX, GOAL_TITLE_MAX, type Goal } from "./types";

export type { Goal } from "./types";

export interface StoreError {
  /** PostgreSQL / PostgREST error code, when available. */
  code?: string;
  message: string;
}

/** Untrusted input for a new goal. */
export interface GoalInput {
  title: string;
  description?: string;
}

/** Untrusted partial update. Omitted fields are unchanged. */
export interface GoalPatch {
  title?: string;
  description?: string;
}

/** Validated text changes handed to the store. */
export interface GoalChanges {
  title?: string;
  description?: string;
}

export interface GoalStore {
  create(values: {
    title: string;
    description: string;
  }): Promise<{ goal: Goal | null; error: StoreError | null }>;
  /** `goal` is null when no row is visible (missing or not owned). */
  get(id: string): Promise<{ goal: Goal | null; error: StoreError | null }>;
  /** `goal` is null when no row matched. */
  update(
    id: string,
    changes: GoalChanges
  ): Promise<{ goal: Goal | null; error: StoreError | null }>;
  /**
   * One UPDATE of progress; when `markIncomplete` is true the same statement
   * also sets completed = false.
   */
  updateProgress(
    id: string,
    progress: number,
    markIncomplete: boolean
  ): Promise<{ goal: Goal | null; error: StoreError | null }>;
  /** One UPDATE setting completed = true and progress = 100. */
  complete(id: string): Promise<{ goal: Goal | null; error: StoreError | null }>;
  remove(id: string): Promise<{ deleted: boolean; error: StoreError | null }>;
  list(): Promise<{ data: Goal[] | null; error: StoreError | null }>;
}

export interface GoalServiceDeps {
  /** Creates a reminder for an owned goal through the Reminder_Service. */
  createGoalReminder: (
    goalId: string,
    at: string
  ) => Promise<Result<{ remindAt: string }>>;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const CHECK_VIOLATION = "23514";

const notAccessible = <T>() => err<T>("not_authorized", "That goal is not accessible.");

const unavailable = <T>() =>
  err<T>("service_unavailable", "We couldn't complete that request. Please try again.");

const checkViolation = <T>() =>
  err<T>(
    "validation",
    `Title must be between 1 and ${GOAL_TITLE_MAX} characters, the description at most ${GOAL_DESCRIPTION_MAX} characters, and progress a whole number from 0 to 100.`
  );

function mapStoreError<T>(error: StoreError): Result<T> {
  return error.code === CHECK_VIOLATION ? checkViolation<T>() : unavailable<T>();
}

function isId(id: unknown): id is string {
  return typeof id === "string" && UUID.test(id);
}

function validateTitle(raw: unknown): Result<string> {
  if (typeof raw !== "string") {
    return err("validation", "Title must be text.", "title");
  }
  const result = validateTrimmedLength(raw, "Title", 1, GOAL_TITLE_MAX);
  return result.ok ? result : err("validation", result.error.message, "title");
}

function validateDescription(raw: unknown): Result<string> {
  if (typeof raw !== "string") {
    return err("validation", "Description must be text.", "description");
  }
  const result = validateTrimmedLength(raw, "Description", 0, GOAL_DESCRIPTION_MAX);
  return result.ok ? result : err("validation", result.error.message, "description");
}

/** R20.3, R20.4: a whole number from 0 to 100 inclusive. */
function validateProgress(raw: unknown): Result<number> {
  if (
    typeof raw !== "number" ||
    !Number.isInteger(raw) ||
    raw < 0 ||
    raw > 100
  ) {
    return err("validation", "Progress must be a whole number from 0 to 100.", "progress");
  }
  return ok(raw);
}

/**
 * Display order (R20.10): incomplete goals before completed ones, then newest
 * first, then id. Pure; returns a new array.
 */
export function sortGoals(goals: readonly Goal[]): Goal[] {
  return [...goals].sort((a, b) => {
    if (a.completed !== b.completed) return a.completed ? 1 : -1;
    if (a.createdAt !== b.createdAt) return a.createdAt > b.createdAt ? -1 : 1;
    if (a.id !== b.id) return a.id < b.id ? -1 : 1;
    return 0;
  });
}

export function createGoalService(store: GoalStore, deps: GoalServiceDeps) {
  async function finish(
    pending: Promise<{ goal: Goal | null; error: StoreError | null }>
  ): Promise<Result<Goal>> {
    const { goal, error } = await pending;
    if (error) return mapStoreError(error);
    if (!goal) return notAccessible();
    return ok(goal);
  }

  return {
    /** R20.1, R20.2. A new goal has progress 0 and is not completed. */
    async create(input: GoalInput): Promise<Result<Goal>> {
      const title = validateTitle(input?.title);
      if (!title.ok) return title;
      const description = validateDescription(input.description ?? "");
      if (!description.ok) return description;

      const { goal, error } = await store.create({
        title: title.value,
        description: description.value,
      });
      if (error) return mapStoreError(error);
      if (!goal) return unavailable();
      return ok(goal);
    },

    /** R20.2. A validation failure changes nothing and never reaches the store. */
    async edit(id: string, patch: GoalPatch): Promise<Result<Goal>> {
      const changes: GoalChanges = {};

      if (patch?.title !== undefined) {
        const title = validateTitle(patch.title);
        if (!title.ok) return title;
        changes.title = title.value;
      }
      if (patch?.description !== undefined) {
        const description = validateDescription(patch.description);
        if (!description.ok) return description;
        changes.description = description.value;
      }

      if (Object.keys(changes).length === 0) {
        return err("validation", "There is nothing to change.");
      }
      if (!isId(id)) return notAccessible();
      return finish(store.update(id, changes));
    },

    async remove(id: string): Promise<Result<null>> {
      if (!isId(id)) return notAccessible();

      const { deleted, error } = await store.remove(id);
      if (error) return mapStoreError(error);
      if (!deleted) return notAccessible();
      return ok(null);
    },

    /**
     * R20.3, R20.4. A rejected value never reaches the store.
     *
     * Consistency rule: a goal with progress below 100 is not completed. When
     * a completed goal's progress is lowered, `completed` is cleared in the
     * same update so the database invariant (completed implies progress 100)
     * holds. Setting progress to 100 does not complete a goal; only `complete`
     * does (R20.5).
     */
    async updateProgress(id: string, progress: unknown): Promise<Result<Goal>> {
      const checked = validateProgress(progress);
      if (!checked.ok) return checked;
      if (!isId(id)) return notAccessible();

      return finish(store.updateProgress(id, checked.value, checked.value < 100));
    },

    /** R20.5. Sets completed and progress 100 in one update; idempotent. */
    async complete(id: string): Promise<Result<Goal>> {
      if (!isId(id)) return notAccessible();
      return finish(store.complete(id));
    },

    /** R20.6, R20.10. A student with no goals gets an empty list. */
    async list(): Promise<Result<Goal[]>> {
      const { data, error } = await store.list();
      if (error) return mapStoreError(error);
      if (!data) return unavailable();
      return ok(sortGoals(data));
    },

    /**
     * R20.7, R20.8, R20.9. The goal must be visible to the student before the
     * Reminder_Service is called. The future-time rule is the Reminder_Service's
     * and its error is returned unchanged.
     */
    async setReminder(goalId: string, at: string): Promise<Result<{ remindAt: string }>> {
      if (!isId(goalId)) return notAccessible();

      const { goal, error } = await store.get(goalId);
      if (error) return mapStoreError(error);
      if (!goal) return notAccessible();

      return deps.createGoalReminder(goalId, at);
    },
  };
}

export type GoalService = ReturnType<typeof createGoalService>;
