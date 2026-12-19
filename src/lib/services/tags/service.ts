/**
 * Tag_Service: tags and their associations with pages, tasks and events.
 *
 * Requirements: 7.1-7.9.
 *
 *   - a tag name is trimmed and must be 1-50 characters (R7.3)
 *   - names are unique per student, ignoring case (R7.3)
 *   - an item that is missing, owned by someone else, or addressed with a
 *     malformed id reports the same `not_authorized` error, so existence is
 *     never revealed (R7.2)
 *   - associating an already-associated pair succeeds and leaves exactly one
 *     association (R7.1)
 *   - removing an association never touches the tag or the item (R7.4, R7.5)
 *
 * Authorization is enforced by Row Level Security and a database trigger
 * that checks the target's owner. Joins against pages, tasks and events stay
 * inside the store, so this module is free of I/O.
 */

import { type Result, ok, err } from "@/lib/core/result";
import { validateTrimmedLength } from "@/lib/core/validation";
import { isUuid, type StoreError } from "@/lib/services/organization/service";
import { type Tag, type TaggedItem, type TargetType, TARGET_TYPES, isTargetType } from "./types";

export type { StoreError };

export const TAG_NAME_MIN_LENGTH = 1;
export const TAG_NAME_MAX_LENGTH = 50;

/**
 * The persistence port. Every method runs as the signed-in student, so rows
 * owned by anyone else are invisible: a lookup finds nothing and a delete
 * affects zero rows.
 */
export interface TagStore {
  /** Every tag the student owns, in any order. */
  listTags(): Promise<{ data: Tag[] | null; error: StoreError | null }>;
  /** `tag` is null when no visible tag matches. */
  getTag(tagId: string): Promise<{ tag: Tag | null; error: StoreError | null }>;
  /** Unique violations (23505) arrive as `error.code`. */
  insertTag(name: string): Promise<{ tag: Tag | null; error: StoreError | null }>;
  /**
   * 23503 / 42501 mean the target is missing or not owned. 23505 means the
   * association already exists.
   */
  insertAssociation(
    tagId: string,
    targetType: TargetType,
    targetId: string
  ): Promise<{ error: StoreError | null }>;
  /** `deleted` is false when no such association was visible. */
  deleteAssociation(
    tagId: string,
    targetType: TargetType,
    targetId: string
  ): Promise<{ deleted: boolean; error: StoreError | null }>;
  /** The pages, tasks and events carrying the tag, with titles, any order. */
  itemsForTag(tagId: string): Promise<{ data: TaggedItem[] | null; error: StoreError | null }>;
  /** The tags attached to one item, any order. */
  tagsForTarget(
    targetType: TargetType,
    targetId: string
  ): Promise<{ data: Tag[] | null; error: StoreError | null }>;
  /** Whether the student can see and own the target. */
  targetAccessible(
    targetType: TargetType,
    targetId: string
  ): Promise<{ accessible: boolean; error: StoreError | null }>;
}

// PostgreSQL error codes the mapping relies on.
const UNIQUE_VIOLATION = "23505";
const FOREIGN_KEY_VIOLATION = "23503";
const INSUFFICIENT_PRIVILEGE = "42501";
const CHECK_VIOLATION = "23514";

const notAccessible = <T>() => err<T>("not_authorized", "That item is not accessible.", "target");

const tagNotFound = <T>() => err<T>("not_found", "That tag was not found.", "tag");

const notAttached = <T>() => err<T>("not_found", "That tag is not attached to this item.");

const unavailable = <T>() =>
  err<T>("service_unavailable", "We couldn't complete that request. Please try again.");

const duplicateName = <T>() =>
  err<T>("validation", "A tag with that name already exists.", "name");

const nameLength = <T>() =>
  err<T>(
    "validation",
    `Name must be between ${TAG_NAME_MIN_LENGTH} and ${TAG_NAME_MAX_LENGTH} characters.`,
    "name"
  );

/** Whether `candidate` collides with an existing name, ignoring case and outer spaces. */
export function isDuplicateTagName(existingNames: readonly string[], candidate: string): boolean {
  const wanted = candidate.trim().toLowerCase();
  return existingNames.some((name) => name.trim().toLowerCase() === wanted);
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Name (case-insensitive), then id. Pure; returns a new array. */
export function sortTags(tags: readonly Tag[]): Tag[] {
  return [...tags].sort(
    (a, b) =>
      compareText(a.name.toLowerCase(), b.name.toLowerCase()) || compareText(a.id, b.id)
  );
}

/** Type (page, task, event), then title (case-insensitive), then id. */
export function sortTaggedItems(items: readonly TaggedItem[]): TaggedItem[] {
  const rank = (type: TargetType) => TARGET_TYPES.indexOf(type);
  return [...items].sort(
    (a, b) =>
      rank(a.type) - rank(b.type) ||
      compareText(a.title.toLowerCase(), b.title.toLowerCase()) ||
      compareText(a.id, b.id)
  );
}

function validateName(raw: unknown): Result<string> {
  if (typeof raw !== "string") return err("validation", "Name must be text.", "name");
  const result = validateTrimmedLength(raw, "Name", TAG_NAME_MIN_LENGTH, TAG_NAME_MAX_LENGTH);
  return result.ok ? result : nameLength();
}

function isValidTarget(targetType: unknown, targetId: unknown): boolean {
  return isTargetType(targetType) && typeof targetId === "string" && isUuid(targetId);
}

export function createTagService(store: TagStore) {
  /** A tag the caller can see, or the result to return instead. */
  async function visibleTag(tagId: string): Promise<Result<Tag>> {
    if (typeof tagId !== "string" || !isUuid(tagId)) return tagNotFound();
    const { tag, error } = await store.getTag(tagId);
    if (error) return unavailable();
    if (!tag) return tagNotFound();
    return ok(tag);
  }

  return {
    /** R7.9. A student with no tags gets an empty list. */
    async listTags(): Promise<Result<Tag[]>> {
      const { data, error } = await store.listTags();
      if (error || !data) return unavailable();
      return ok(sortTags(data));
    },

    /** R7.3. A rejected create leaves the tag set unchanged. */
    async createTag(rawName: string): Promise<Result<Tag>> {
      const name = validateName(rawName);
      if (!name.ok) return name;

      const existing = await store.listTags();
      if (existing.error || !existing.data) return unavailable();
      if (
        isDuplicateTagName(
          existing.data.map((tag) => tag.name),
          name.value
        )
      ) {
        return duplicateName();
      }

      const { tag, error } = await store.insertTag(name.value);
      if (error) {
        if (error.code === UNIQUE_VIOLATION) return duplicateName();
        if (error.code === CHECK_VIOLATION) return nameLength();
        return unavailable();
      }
      if (!tag) return unavailable();
      return ok(tag);
    },

    /** R7.1, R7.2. Repeating an association is a success. */
    async associate(
      tagId: string,
      targetType: TargetType,
      targetId: string
    ): Promise<Result<null>> {
      if (typeof tagId !== "string" || !isUuid(tagId) || !isValidTarget(targetType, targetId)) {
        return notAccessible();
      }

      const tag = await visibleTag(tagId);
      if (!tag.ok) return tag;

      const { error } = await store.insertAssociation(tagId, targetType, targetId);
      if (error) {
        if (error.code === UNIQUE_VIOLATION) return ok(null);
        if (error.code === FOREIGN_KEY_VIOLATION || error.code === INSUFFICIENT_PRIVILEGE) {
          return notAccessible();
        }
        return unavailable();
      }
      return ok(null);
    },

    /** R7.4, R7.5. Only the association goes; the tag and the item stay. */
    async removeAssociation(
      tagId: string,
      targetType: TargetType,
      targetId: string
    ): Promise<Result<null>> {
      if (typeof tagId !== "string" || !isUuid(tagId) || !isValidTarget(targetType, targetId)) {
        return notAttached();
      }

      const { deleted, error } = await store.deleteAssociation(tagId, targetType, targetId);
      if (error) return unavailable();
      if (!deleted) return notAttached();
      return ok(null);
    },

    /** R7.6, R7.7. A visible tag with no content gives an empty list. */
    async contentForTag(tagId: string): Promise<Result<TaggedItem[]>> {
      const tag = await visibleTag(tagId);
      if (!tag.ok) return tag;

      const { data, error } = await store.itemsForTag(tagId);
      if (error || !data) return unavailable();
      return ok(sortTaggedItems(data));
    },

    /** R7.8. */
    async tagsForTarget(targetType: TargetType, targetId: string): Promise<Result<Tag[]>> {
      if (!isValidTarget(targetType, targetId)) return notAccessible();

      const access = await store.targetAccessible(targetType, targetId);
      if (access.error) return unavailable();
      if (!access.accessible) return notAccessible();

      const { data, error } = await store.tagsForTarget(targetType, targetId);
      if (error || !data) return unavailable();
      return ok(sortTags(data));
    },
  };
}

export type TagService = ReturnType<typeof createTagService>;
