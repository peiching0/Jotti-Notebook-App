/**
 * Planner_Service: study plan items, exam countdowns and the planner views.
 *
 * Requirements: 19.1-19.12, 22.5-22.7.
 *
 *   - a plan item needs a trimmed 1-200 character title and a real calendar
 *     date; priority is optional and must be Low, Medium or High (R19.1, R19.2,
 *     R19.4, R19.5)
 *   - a subject that is missing or owned by someone else is "not accessible"
 *     and nothing is created or changed (R19.3)
 *   - an exam countdown must be dated strictly after the current date
 *     (R19.7, R19.8)
 *   - a plan item or countdown that is missing, owned by someone else, or
 *     addressed with a malformed id reports the same `not_authorized` error,
 *     so existence is never revealed (R19.11)
 *
 * Authorization is enforced by Row Level Security: rows the student does not
 * own are invisible, so updating or deleting them affects zero rows. Dates are
 * plain `YYYY-MM-DD` strings. The pure date and view functions are injected
 * through `deps` so this module does not depend on them directly.
 */

import { type Result, ok, err } from "@/lib/core/result";
import { type Priority, isValidPriority, validateTrimmedLength } from "@/lib/core/validation";
import type {
  AssignmentDeadline,
  CalendarDay,
  DateRange,
  ExamCountdown,
  ProgressCounts,
  StudyPlanItem,
} from "@/lib/planner/types";

export const TITLE_MIN_LENGTH = 1;
export const TITLE_MAX_LENGTH = 200;
export const LABEL_MIN_LENGTH = 1;
export const LABEL_MAX_LENGTH = 200;

export interface StoreError {
  /** PostgreSQL / PostgREST error code, when available. */
  code?: string;
  message: string;
}

/** A plan item as stored: without the resolved subject name and color. */
export type PlanItemRecord = Omit<StudyPlanItem, "subjectName" | "subjectColor">;

export interface SubjectRef {
  id: string;
  name: string;
  color: string;
}

/** An exam countdown as stored: without daysRemaining. */
export interface CountdownRecord {
  id: string;
  label: string;
  examDate: string;
}

/** Validated values for an edit; only provided fields are present. */
export interface PlanItemChanges {
  title?: string;
  scheduledDate?: string;
  priority?: Priority | null;
  subjectId?: string | null;
  completed?: boolean;
}

export interface NewPlanItem {
  title: string;
  scheduledDate: string;
  priority: Priority | null;
  subjectId: string | null;
}

export interface PlannerStore {
  /** A foreign or missing subject fails with SQLSTATE 23503 (or 42501). */
  insertItem(
    values: NewPlanItem
  ): Promise<{ item: PlanItemRecord | null; error: StoreError | null }>;
  /** `item` is null when no row matched (missing or not owned). */
  updateItem(
    id: string,
    changes: PlanItemChanges
  ): Promise<{ item: PlanItemRecord | null; error: StoreError | null }>;
  removeItem(id: string): Promise<{ deleted: boolean; error: StoreError | null }>;
  /** The student's items, limited to the range when given, in any order. */
  listItems(range?: DateRange): Promise<{ data: PlanItemRecord[] | null; error: StoreError | null }>;
  /** The subjects with these ids that the student owns. */
  listSubjects(ids: string[]): Promise<{ data: SubjectRef[] | null; error: StoreError | null }>;
  /** The student's tasks that have a due date within the range. */
  listDeadlines(
    range: DateRange
  ): Promise<{ data: AssignmentDeadline[] | null; error: StoreError | null }>;
  insertCountdown(values: {
    label: string;
    examDate: string;
  }): Promise<{ countdown: CountdownRecord | null; error: StoreError | null }>;
  removeCountdown(id: string): Promise<{ deleted: boolean; error: StoreError | null }>;
  /** The student's countdowns, limited to the range when given, in any order. */
  listCountdowns(
    range?: DateRange
  ): Promise<{ data: CountdownRecord[] | null; error: StoreError | null }>;
}

/** The pure functions the service needs, injected so they can be faked. */
export interface PlannerDeps {
  /** The server's current date, `YYYY-MM-DD`. */
  today(): string;
  isPlainDate(value: unknown): value is string;
  daysBetween(from: string, to: string): number;
  dayRange(date: string): DateRange;
  weekRange(date: string): DateRange;
  monthRange(date: string): DateRange;
  isFutureExamDate(examDate: string, today: string): boolean;
  sortPlanItems(items: readonly StudyPlanItem[]): StudyPlanItem[];
  itemsInRange(items: readonly StudyPlanItem[], range: DateRange): StudyPlanItem[];
  dailyView(items: readonly StudyPlanItem[], date: string): StudyPlanItem[];
  weeklyView(items: readonly StudyPlanItem[], date: string): StudyPlanItem[];
  progressCounts(items: readonly StudyPlanItem[]): ProgressCounts;
  buildCalendar(input: {
    range: DateRange;
    items: readonly StudyPlanItem[];
    deadlines: readonly AssignmentDeadline[];
    countdowns: readonly ExamCountdown[];
  }): CalendarDay[];
  withDaysRemaining(
    countdowns: readonly { id: string; label: string; examDate: string }[],
    today: string
  ): ExamCountdown[];
}

/** Untrusted input for a new plan item. Empty or missing priority/subject means none. */
export interface PlanItemInput {
  title: string;
  scheduledDate: string;
  priority?: string | null;
  subjectId?: string | null;
}

/** Untrusted partial update. Omitted fields are unchanged; ""/null clears priority and subject. */
export interface PlanItemPatch {
  title?: string;
  scheduledDate?: string;
  priority?: string | null;
  subjectId?: string | null;
  completed?: boolean;
}

export interface CountdownInput {
  label: string;
  examDate: string;
  /** The student's local date; honoured only within one day of the server's date. */
  today?: string;
}

export interface PeriodView {
  date: string;
  range: DateRange;
  items: StudyPlanItem[];
  progress: ProgressCounts;
}

export interface CalendarMonthView {
  range: DateRange;
  days: CalendarDay[];
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const isId = (value: unknown): value is string => typeof value === "string" && UUID.test(value);

// PostgreSQL error codes the mapping relies on.
const CHECK_VIOLATION = "23514";
const FOREIGN_KEY_VIOLATION = "23503";
const INSUFFICIENT_PRIVILEGE = "42501";

const itemNotAccessible = <T>() => err<T>("not_authorized", "That plan item is not accessible.");
const countdownNotAccessible = <T>() =>
  err<T>("not_authorized", "That countdown is not accessible.");
const subjectNotAccessible = <T>() =>
  err<T>("not_authorized", "That subject is not accessible.", "subjectId");

const unavailable = <T>() =>
  err<T>("service_unavailable", "We couldn't complete that request. Please try again.");

function mapStoreError<T>(error: StoreError): Result<T> {
  return error.code === CHECK_VIOLATION
    ? err<T>(
        "validation",
        `Title or label must be between ${TITLE_MIN_LENGTH} and ${TITLE_MAX_LENGTH} characters and priority must be Low, Medium or High.`
      )
    : unavailable<T>();
}

const isSubjectError = (error: StoreError) =>
  error.code === FOREIGN_KEY_VIOLATION || error.code === INSUFFICIENT_PRIVILEGE;

function validateTitle(raw: unknown): Result<string> {
  if (typeof raw !== "string") return err("validation", "Title must be text.", "title");
  const result = validateTrimmedLength(raw, "Title", TITLE_MIN_LENGTH, TITLE_MAX_LENGTH);
  return result.ok ? result : err("validation", result.error.message, "title");
}

function validateLabel(raw: unknown): Result<string> {
  if (typeof raw !== "string") return err("validation", "Label must be text.", "label");
  const result = validateTrimmedLength(raw, "Label", LABEL_MIN_LENGTH, LABEL_MAX_LENGTH);
  return result.ok ? result : err("validation", result.error.message, "label");
}

/** `""`, null and undefined mean "no priority". */
function validatePriority(raw: unknown): Result<Priority | null> {
  if (raw === undefined || raw === null || raw === "") return ok(null);
  if (typeof raw !== "string" || !isValidPriority(raw)) {
    return err("validation", "Priority must be Low, Medium or High.", "priority");
  }
  return ok(raw);
}

/** `""`, null and undefined mean "no subject". */
function validateSubjectId(raw: unknown): Result<string | null> {
  if (raw === undefined || raw === null || raw === "") return ok(null);
  if (!isId(raw)) return err("validation", "Choose a valid subject.", "subjectId");
  return ok(raw);
}

export function createPlannerService(store: PlannerStore, deps: PlannerDeps) {
  function validateDate(raw: unknown, field: string, label: string): Result<string> {
    if (!deps.isPlainDate(raw)) {
      return err("validation", `${label} must be a valid date (YYYY-MM-DD).`, field);
    }
    return ok(raw);
  }

  function validateRange(raw: DateRange | undefined): Result<DateRange | undefined> {
    if (raw === undefined) return ok(undefined);
    if (
      typeof raw !== "object" ||
      raw === null ||
      !deps.isPlainDate(raw.from) ||
      !deps.isPlainDate(raw.to) ||
      raw.from > raw.to
    ) {
      return err("validation", "The date range is not valid.", "range");
    }
    return ok({ from: raw.from, to: raw.to });
  }

  /**
   * The "current date" for countdown math. The student's local date can differ
   * from the server's UTC date by a day, so a supplied date is honoured only
   * when it is within one day of the server's.
   */
  function currentDate(supplied: unknown): string {
    const server = deps.today();
    if (deps.isPlainDate(supplied) && Math.abs(deps.daysBetween(server, supplied)) <= 1) {
      return supplied;
    }
    return server;
  }

  /** Attach subject names and colors. Fails if the lookup fails. */
  async function withSubjects(records: PlanItemRecord[]): Promise<Result<StudyPlanItem[]>> {
    const ids = [
      ...new Set(records.map((r) => r.subjectId).filter((id): id is string => id !== null)),
    ];
    const subjects = new Map<string, SubjectRef>();
    if (ids.length > 0) {
      const { data, error } = await store.listSubjects(ids);
      if (error) return mapStoreError(error);
      if (!data) return unavailable();
      for (const subject of data) subjects.set(subject.id, subject);
    }
    return ok(
      records.map((record) => {
        const subject = record.subjectId ? subjects.get(record.subjectId) : undefined;
        return {
          ...record,
          subjectName: subject ? subject.name : null,
          subjectColor: subject ? subject.color : null,
        };
      })
    );
  }

  async function withSubject(record: PlanItemRecord): Promise<Result<StudyPlanItem>> {
    const resolved = await withSubjects([record]);
    if (!resolved.ok) return resolved;
    return ok(resolved.value[0]);
  }

  async function loadItems(range?: DateRange): Promise<Result<StudyPlanItem[]>> {
    const { data, error } = await store.listItems(range);
    if (error) return mapStoreError(error);
    if (!data) return unavailable();
    const resolved = await withSubjects(data);
    if (!resolved.ok) return resolved;
    return ok(range ? deps.itemsInRange(resolved.value, range) : deps.sortPlanItems(resolved.value));
  }

  async function updateItem(id: string, changes: PlanItemChanges): Promise<Result<StudyPlanItem>> {
    if (!isId(id)) return itemNotAccessible();

    const { item, error } = await store.updateItem(id, changes);
    if (error) {
      if (isSubjectError(error) && typeof changes.subjectId === "string") {
        return subjectNotAccessible();
      }
      return mapStoreError(error);
    }
    if (!item) return itemNotAccessible();
    return withSubject(item);
  }

  async function periodView(
    rawDate: unknown,
    rangeOf: (date: string) => DateRange,
    select: (items: readonly StudyPlanItem[], date: string) => StudyPlanItem[]
  ): Promise<Result<PeriodView>> {
    const date = validateDate(rawDate, "date", "Date");
    if (!date.ok) return date;

    const range = rangeOf(date.value);
    const items = await loadItems(range);
    if (!items.ok) return items;

    const selected = select(items.value, date.value);
    return ok({
      date: date.value,
      range,
      items: selected,
      progress: deps.progressCounts(selected),
    });
  }

  return {
    /** R19.1-R19.4. Validation failures never reach the store. */
    async createItem(input: PlanItemInput): Promise<Result<StudyPlanItem>> {
      const title = validateTitle(input?.title);
      if (!title.ok) return title;
      const scheduledDate = validateDate(input.scheduledDate, "scheduledDate", "Date");
      if (!scheduledDate.ok) return scheduledDate;
      const priority = validatePriority(input.priority);
      if (!priority.ok) return priority;
      const subjectId = validateSubjectId(input.subjectId);
      if (!subjectId.ok) return subjectId;

      const { item, error } = await store.insertItem({
        title: title.value,
        scheduledDate: scheduledDate.value,
        priority: priority.value,
        subjectId: subjectId.value,
      });
      if (error) {
        if (isSubjectError(error) && subjectId.value !== null) return subjectNotAccessible();
        return mapStoreError(error);
      }
      if (!item) return unavailable();
      return withSubject(item);
    },

    /** R19.2, R19.4, R19.5. A validation failure changes nothing and never reaches the store. */
    async editItem(id: string, patch: PlanItemPatch): Promise<Result<StudyPlanItem>> {
      const changes: PlanItemChanges = {};

      if (patch?.title !== undefined) {
        const title = validateTitle(patch.title);
        if (!title.ok) return title;
        changes.title = title.value;
      }
      if (patch?.scheduledDate !== undefined) {
        const scheduledDate = validateDate(patch.scheduledDate, "scheduledDate", "Date");
        if (!scheduledDate.ok) return scheduledDate;
        changes.scheduledDate = scheduledDate.value;
      }
      if (patch?.priority !== undefined) {
        const priority = validatePriority(patch.priority);
        if (!priority.ok) return priority;
        changes.priority = priority.value;
      }
      if (patch?.subjectId !== undefined) {
        const subjectId = validateSubjectId(patch.subjectId);
        if (!subjectId.ok) return subjectId;
        changes.subjectId = subjectId.value;
      }
      if (patch?.completed !== undefined) {
        if (typeof patch.completed !== "boolean") {
          return err("validation", "Completed must be true or false.", "completed");
        }
        changes.completed = patch.completed;
      }

      if (Object.keys(changes).length === 0) {
        return err("validation", "There is nothing to change.");
      }
      return updateItem(id, changes);
    },

    /** R19.5. */
    setCompleted(id: string, completed: boolean): Promise<Result<StudyPlanItem>> {
      if (typeof completed !== "boolean") {
        return Promise.resolve(err("validation", "Completed must be true or false.", "completed"));
      }
      return updateItem(id, { completed });
    },

    async deleteItem(id: string): Promise<Result<null>> {
      if (!isId(id)) return itemNotAccessible();

      const { deleted, error } = await store.removeItem(id);
      if (error) return mapStoreError(error);
      if (!deleted) return itemNotAccessible();
      return ok(null);
    },

    /** R19.12. A student with no items gets an empty list. */
    async listItems(range?: DateRange): Promise<Result<StudyPlanItem[]>> {
      const valid = validateRange(range);
      if (!valid.ok) return valid;
      return loadItems(valid.value);
    },

    /** R19.6, R19.10. */
    dayView(date: string): Promise<Result<PeriodView>> {
      return periodView(date, deps.dayRange, deps.dailyView);
    },

    /** R19.6, R19.10. The week runs Monday to Sunday. */
    weekView(date: string): Promise<Result<PeriodView>> {
      return periodView(date, deps.weekRange, deps.weeklyView);
    },

    /** R19.9. `today` follows the same rule as for countdowns. */
    async calendarView(monthDate: string, today?: string): Promise<Result<CalendarMonthView>> {
      const date = validateDate(monthDate, "date", "Date");
      if (!date.ok) return date;

      const range = deps.monthRange(date.value);
      const items = await loadItems(range);
      if (!items.ok) return items;

      const deadlines = await store.listDeadlines(range);
      if (deadlines.error) return mapStoreError(deadlines.error);
      if (!deadlines.data) return unavailable();

      const countdowns = await store.listCountdowns(range);
      if (countdowns.error) return mapStoreError(countdowns.error);
      if (!countdowns.data) return unavailable();

      const days = deps.buildCalendar({
        range,
        items: items.value,
        deadlines: deadlines.data,
        countdowns: deps.withDaysRemaining(countdowns.data, currentDate(today)),
      });
      return ok({ range, days });
    },

    /** R19.7, R19.8. Nothing is created unless the exam date is after the current date. */
    async createCountdown(input: CountdownInput): Promise<Result<ExamCountdown>> {
      const label = validateLabel(input?.label);
      if (!label.ok) return label;
      const examDate = validateDate(input.examDate, "examDate", "Exam date");
      if (!examDate.ok) return examDate;

      const today = currentDate(input.today);
      if (!deps.isFutureExamDate(examDate.value, today)) {
        return err("validation", "The exam date must be in the future.", "examDate");
      }

      const { countdown, error } = await store.insertCountdown({
        label: label.value,
        examDate: examDate.value,
      });
      if (error) return mapStoreError(error);
      if (!countdown) return unavailable();
      return ok(deps.withDaysRemaining([countdown], today)[0]);
    },

    async deleteCountdown(id: string): Promise<Result<null>> {
      if (!isId(id)) return countdownNotAccessible();

      const { deleted, error } = await store.removeCountdown(id);
      if (error) return mapStoreError(error);
      if (!deleted) return countdownNotAccessible();
      return ok(null);
    },

    /** R19.7, R19.12. Sorted by exam date; empty when there are none. */
    async listCountdowns(today?: string): Promise<Result<ExamCountdown[]>> {
      const { data, error } = await store.listCountdowns();
      if (error) return mapStoreError(error);
      if (!data) return unavailable();
      return ok(deps.withDaysRemaining(data, currentDate(today)));
    },
  };
}

export type PlannerService = ReturnType<typeof createPlannerService>;
