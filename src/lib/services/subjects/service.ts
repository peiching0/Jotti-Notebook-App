/**
 * Subject_Service: colored subject folders and the pages filed under them.
 *
 * Requirements: 17.1-17.11.
 *
 *   - a name is trimmed and must be 1-100 characters (R17.1, R17.2)
 *   - a color must be a #RGB or #RRGGBB code (R17.3, R17.4)
 *   - a description is trimmed and may be 0-500 characters (R17.5)
 *   - a rejected create or edit never reaches the store, so nothing changes
 *   - a subject that is missing, owned by someone else, or addressed with a
 *     malformed id reports the same `not_authorized` error (R17.10)
 *   - deleting a subject keeps its pages; the database clears their
 *     subject reference (R17.9)
 *
 * Ownership is enforced by Row Level Security and the composite foreign key
 * on pages (subject_id, owner_id), so this module is free of I/O.
 */

import { type Result, ok, err } from "@/lib/core/result";
import { isValidColorCode, validateTrimmedLength } from "@/lib/core/validation";
import { isUuid, type StoreError } from "@/lib/services/organization/service";
import {
  DEFAULT_SUBJECT_COLOR,
  SUBJECT_DESCRIPTION_MAX_LENGTH,
  SUBJECT_NAME_MAX_LENGTH,
  SUBJECT_NAME_MIN_LENGTH,
  type Subject,
  type SubjectPage,
  type SubjectWithCount,
} from "./types";

export type { StoreError, Subject, SubjectPage, SubjectWithCount };

/** Validated values for a new subject. */
export interface NewSubject {
  name: string;
  color: string;
  description: string;
}

/** Validated values for an edit; only provided fields are present. */
export type SubjectChanges = Partial<NewSubject>;

/** What a caller may submit when creating a subject. */
export interface SubjectInput {
  name: string;
  color?: string;
  description?: string;
}

/** What a caller may submit when editing a subject. */
export type SubjectPatch = Partial<SubjectInput>;

/**
 * The persistence port. Every method runs as the signed-in student, so rows
 * owned by anyone else are invisible: a lookup finds nothing and an update or
 * delete affects zero rows.
 */
export interface SubjectStore {
  /** Every subject the student owns, in any order. */
  listSubjects(): Promise<{ data: Subject[] | null; error: StoreError | null }>;
  /** `subject` is null when no visible subject matches. */
  getSubject(subjectId: string): Promise<{ subject: Subject | null; error: StoreError | null }>;
  insertSubject(
    values: NewSubject
  ): Promise<{ subject: Subject | null; error: StoreError | null }>;
  /** `subject` is null (with no error) when no visible subject matched. */
  updateSubject(
    subjectId: string,
    changes: SubjectChanges
  ): Promise<{ subject: Subject | null; error: StoreError | null }>;
  /**
   * `deleted` is false when no visible subject matched. The database clears
   * subject_id on the subject's pages and keeps the pages.
   */
  deleteSubject(subjectId: string): Promise<{ deleted: boolean; error: StoreError | null }>;
  /** The subject reference of every page that has one, any order. */
  listPageSubjectRefs(): Promise<{
    data: { subjectId: string | null }[] | null;
    error: StoreError | null;
  }>;
  /** How many of the student's pages reference the subject. */
  countPages(subjectId: string): Promise<{ count: number | null; error: StoreError | null }>;
  /** The student's pages referencing the subject, any order. */
  listPagesOfSubject(
    subjectId: string
  ): Promise<{ data: SubjectPage[] | null; error: StoreError | null }>;
  /**
   * Sets (or, with null, clears) a page's subject. `assigned` is false when
   * the page is not visible and editable. A subject that is missing or not
   * owned arrives as error code 23503 or 42501.
   */
  assignPage(
    pageId: string,
    subjectId: string | null
  ): Promise<{ assigned: boolean; error: StoreError | null }>;
}

// PostgreSQL error codes the mapping relies on.
const FOREIGN_KEY_VIOLATION = "23503";
const INSUFFICIENT_PRIVILEGE = "42501";
const CHECK_VIOLATION = "23514";

const subjectNotAccessible = <T>() =>
  err<T>("not_authorized", "That subject is not accessible.");

const pageNotAccessible = <T>() => err<T>("not_authorized", "That page is not accessible.");

const unavailable = <T>() =>
  err<T>("service_unavailable", "We couldn't complete that request. Please try again.");

const nameLength = <T>() =>
  err<T>(
    "validation",
    `Name must be between ${SUBJECT_NAME_MIN_LENGTH} and ${SUBJECT_NAME_MAX_LENGTH} characters.`,
    "name"
  );

const colorInvalid = <T>() =>
  err<T>("validation", "Color must be a hex code such as #A5D8FF.", "color");

const descriptionLength = <T>() =>
  err<T>(
    "validation",
    `Description must be at most ${SUBJECT_DESCRIPTION_MAX_LENGTH} characters.`,
    "description"
  );

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Name (case-insensitive), then id. Pure; returns a new array. */
export function sortSubjects<T extends Subject>(subjects: readonly T[]): T[] {
  return [...subjects].sort(
    (a, b) => compareText(a.name.toLowerCase(), b.name.toLowerCase()) || compareText(a.id, b.id)
  );
}

/** Title (case-insensitive), then id. Pure; returns a new array. */
export function sortSubjectPages(pages: readonly SubjectPage[]): SubjectPage[] {
  return [...pages].sort(
    (a, b) => compareText(a.title.toLowerCase(), b.title.toLowerCase()) || compareText(a.id, b.id)
  );
}

/**
 * How many pages reference each subject. Pages without a subject are
 * ignored. Subjects with no pages are absent from the map.
 */
export function countPagesBySubject(
  pages: readonly { subjectId: string | null }[]
): Map<string, number> {
  const counts = new Map<string, number>();
  for (const page of pages) {
    if (page.subjectId === null) continue;
    counts.set(page.subjectId, (counts.get(page.subjectId) ?? 0) + 1);
  }
  return counts;
}

function validateName(raw: unknown): Result<string> {
  if (typeof raw !== "string") return nameLength();
  const result = validateTrimmedLength(
    raw,
    "Name",
    SUBJECT_NAME_MIN_LENGTH,
    SUBJECT_NAME_MAX_LENGTH
  );
  return result.ok ? result : nameLength();
}

function validateColor(raw: unknown): Result<string> {
  if (typeof raw !== "string" || !isValidColorCode(raw)) return colorInvalid();
  return ok(raw.trim());
}

function validateDescription(raw: unknown): Result<string> {
  if (typeof raw !== "string") return descriptionLength();
  const result = validateTrimmedLength(raw, "Description", 0, SUBJECT_DESCRIPTION_MAX_LENGTH);
  return result.ok ? result : descriptionLength();
}

function validateNew(input: unknown): Result<NewSubject> {
  if (typeof input !== "object" || input === null) return nameLength();
  const raw = input as Partial<Record<keyof SubjectInput, unknown>>;

  const name = validateName(raw.name);
  if (!name.ok) return name;
  const color = raw.color === undefined ? ok(DEFAULT_SUBJECT_COLOR) : validateColor(raw.color);
  if (!color.ok) return color;
  const description = raw.description === undefined ? ok("") : validateDescription(raw.description);
  if (!description.ok) return description;

  return ok({ name: name.value, color: color.value, description: description.value });
}

function validateChanges(patch: unknown): Result<SubjectChanges> {
  if (typeof patch !== "object" || patch === null) {
    return err("validation", "Provide at least one field to change.");
  }
  const raw = patch as Partial<Record<keyof SubjectInput, unknown>>;
  const changes: SubjectChanges = {};

  if (raw.name !== undefined) {
    const name = validateName(raw.name);
    if (!name.ok) return name;
    changes.name = name.value;
  }
  if (raw.color !== undefined) {
    const color = validateColor(raw.color);
    if (!color.ok) return color;
    changes.color = color.value;
  }
  if (raw.description !== undefined) {
    const description = validateDescription(raw.description);
    if (!description.ok) return description;
    changes.description = description.value;
  }

  if (Object.keys(changes).length === 0) {
    return err("validation", "Provide at least one field to change.");
  }
  return ok(changes);
}

const isId = (value: unknown): value is string => typeof value === "string" && isUuid(value);

export function createSubjectService(store: SubjectStore) {
  /** The subject if the caller can see it, or the result to return instead. */
  async function visibleSubject(subjectId: string): Promise<Result<Subject>> {
    if (!isId(subjectId)) return subjectNotAccessible();
    const { subject, error } = await store.getSubject(subjectId);
    if (error) return unavailable();
    if (!subject) return subjectNotAccessible();
    return ok(subject);
  }

  return {
    /** R17.1-R17.5. A rejected create leaves the subjects unchanged. */
    async create(input: SubjectInput): Promise<Result<Subject>> {
      const values = validateNew(input);
      if (!values.ok) return values;

      const { subject, error } = await store.insertSubject(values.value);
      if (error) {
        if (error.code === CHECK_VIOLATION) {
          return err("validation", "The subject details are not valid.");
        }
        return unavailable();
      }
      if (!subject) return unavailable();
      return ok(subject);
    },

    /** R17.2-R17.5, R17.10. Only the provided fields change. */
    async edit(subjectId: string, patch: SubjectPatch): Promise<Result<Subject>> {
      if (!isId(subjectId)) return subjectNotAccessible();
      const changes = validateChanges(patch);
      if (!changes.ok) return changes;

      const { subject, error } = await store.updateSubject(subjectId, changes.value);
      if (error) {
        if (error.code === CHECK_VIOLATION) {
          return err("validation", "The subject details are not valid.");
        }
        return unavailable();
      }
      if (!subject) return subjectNotAccessible();
      return ok(subject);
    },

    /** R17.9, R17.10. The pages stay; the database clears their subject. */
    async remove(subjectId: string): Promise<Result<null>> {
      if (!isId(subjectId)) return subjectNotAccessible();

      const { deleted, error } = await store.deleteSubject(subjectId);
      if (error) return unavailable();
      if (!deleted) return subjectNotAccessible();
      return ok(null);
    },

    /** R17.11. A student with no subjects gets an empty list. */
    async list(): Promise<Result<SubjectWithCount[]>> {
      const [subjects, refs] = await Promise.all([
        store.listSubjects(),
        store.listPageSubjectRefs(),
      ]);
      if (subjects.error || !subjects.data) return unavailable();
      if (refs.error || !refs.data) return unavailable();

      const counts = countPagesBySubject(refs.data);
      return ok(
        sortSubjects(subjects.data).map((subject) => ({
          ...subject,
          pageCount: counts.get(subject.id) ?? 0,
        }))
      );
    },

    /** R17.6, R17.10. Passing null clears the page's subject. */
    async assignPage(pageId: string, subjectId: string | null): Promise<Result<null>> {
      if (!isId(pageId)) return pageNotAccessible();
      if (subjectId !== null && !isId(subjectId)) return subjectNotAccessible();

      const { assigned, error } = await store.assignPage(pageId, subjectId);
      if (error) {
        if (error.code === FOREIGN_KEY_VIOLATION || error.code === INSUFFICIENT_PRIVILEGE) {
          return subjectNotAccessible();
        }
        return unavailable();
      }
      if (!assigned) return pageNotAccessible();
      return ok(null);
    },

    /** R17.7, R17.8. */
    async pageCount(subjectId: string): Promise<Result<number>> {
      const subject = await visibleSubject(subjectId);
      if (!subject.ok) return subject;

      const { count, error } = await store.countPages(subjectId);
      if (error || count === null) return unavailable();
      return ok(count);
    },

    /** R17.8. A visible subject with no pages gives an empty list. */
    async pagesOfSubject(subjectId: string): Promise<Result<SubjectPage[]>> {
      const subject = await visibleSubject(subjectId);
      if (!subject.ok) return subject;

      const { data, error } = await store.listPagesOfSubject(subjectId);
      if (error || !data) return unavailable();
      return ok(sortSubjectPages(data));
    },
  };
}

export type SubjectService = ReturnType<typeof createSubjectService>;
