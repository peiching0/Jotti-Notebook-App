/**
 * Organization_Service: notebooks, sections and pages.
 *
 * Requirements: 2.1-2.10.
 *
 * Authorization is enforced by Row Level Security. The service validates
 * input, calls the store, and translates database outcomes into `Result`s:
 *
 *   - names are trimmed and must be 1-100 characters (R2.8)
 *   - a missing or inaccessible parent -> `not_found` "parent could not be
 *     found" (R2.9)
 *   - an inaccessible item -> `not_authorized`; the response is the same
 *     whether the item exists or not, so existence is not revealed (R2.7)
 *   - a duplicate sibling name (case-sensitive) -> `validation` (R2.10)
 *
 * Every mutation is a single statement, so a rejected request changes nothing.
 */

import { type Result, ok, err } from "@/lib/core/result";
import { validateTrimmedLength } from "@/lib/core/validation";
import type {
  ItemKind,
  NotebookRow,
  NotebookTree,
  PageRow,
  SectionRow,
} from "./tree";
import { buildTree } from "./tree";
import { isPageSortKey, sortPages, type PageSortKey, type PageSummary } from "./sort";

export const NAME_MIN_LENGTH = 1;
export const NAME_MAX_LENGTH = 100;

export interface StoreError {
  /** PostgreSQL / PostgREST error code, when available. */
  code?: string;
  message: string;
}

export const NOT_AUTHENTICATED = "NOT_AUTHENTICATED";

export interface OrganizationStore {
  create(
    kind: ItemKind,
    name: string,
    parentId: string | null
  ): Promise<{ id: string | null; error: StoreError | null }>;
  rename(
    kind: ItemKind,
    id: string,
    name: string
  ): Promise<{ updated: boolean; error: StoreError | null }>;
  remove(
    kind: ItemKind,
    id: string
  ): Promise<{ deleted: boolean; error: StoreError | null }>;
  movePage(
    pageId: string,
    sectionId: string
  ): Promise<{ moved: boolean; error: StoreError | null }>;
  /** All pages the signed-in student owns, with their subject names. */
  listPages(): Promise<{ data: PageSummary[] | null; error: StoreError | null }>;
  /** Everything the signed-in student owns. */
  load(): Promise<{
    data: {
      notebooks: NotebookRow[];
      sections: SectionRow[];
      pages: PageRow[];
    } | null;
    error: StoreError | null;
  }>;
}

const KIND_LABEL: Record<ItemKind, string> = {
  notebook: "notebook",
  section: "section",
  page: "page",
};

const PARENT_KIND: Partial<Record<ItemKind, ItemKind>> = {
  section: "notebook",
  page: "section",
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isUuid = (value: string) => UUID.test(value);

// PostgreSQL error codes the mapping relies on.
const UNIQUE_VIOLATION = "23505";
const FOREIGN_KEY_VIOLATION = "23503";
const CHECK_VIOLATION = "23514";
const INSUFFICIENT_PRIVILEGE = "42501";

/** Validate and trim an item name (page "title"). Error field is `name`. */
export function validateItemName(kind: ItemKind, raw: string): Result<string> {
  const label = kind === "page" ? "Title" : "Name";
  const result = validateTrimmedLength(raw, label, NAME_MIN_LENGTH, NAME_MAX_LENGTH);
  return result.ok ? result : err("validation", result.error.message, "name");
}

/** Backstop when the database's own length constraint rejects a value. */
const nameLengthError = <T>(kind: ItemKind) =>
  err<T>(
    "validation",
    `${kind === "page" ? "Title" : "Name"} must be between ${NAME_MIN_LENGTH} and ${NAME_MAX_LENGTH} characters`,
    "name"
  );

const unavailable = <T>() =>
  err<T>("service_unavailable", "We couldn't complete that request. Please try again.");

const duplicateName = <T>(kind: ItemKind) =>
  err<T>(
    "validation",
    `A ${KIND_LABEL[kind]} with that name already exists here. Names must be unique within their parent.`,
    "name"
  );

const parentNotFound = <T>(kind: ItemKind) => {
  const parent = PARENT_KIND[kind];
  return err<T>(
    "not_found",
    parent
      ? `The parent ${KIND_LABEL[parent]} could not be found.`
      : "The parent could not be found.",
    "parent"
  );
};

const notAccessible = <T>(kind: ItemKind) =>
  err<T>(
    "not_authorized",
    `You don't have access to that ${KIND_LABEL[kind]}.`
  );

export function createOrganizationService(store: OrganizationStore) {
  /** R2.1-R2.3. `parentId` is required for sections and pages. */
  async function create(
    kind: ItemKind,
    rawName: string,
    parentId: string | null
  ): Promise<Result<{ id: string; name: string }>> {
    const name = validateItemName(kind, rawName);
    if (!name.ok) return name;

    if (kind !== "notebook" && (!parentId || !isUuid(parentId))) {
      return parentNotFound(kind);
    }

    const { id, error } = await store.create(
      kind,
      name.value,
      kind === "notebook" ? null : parentId
    );
    if (error) {
      if (error.code === UNIQUE_VIOLATION) return duplicateName(kind);
      if (error.code === CHECK_VIOLATION) return nameLengthError(kind);
      if (
        kind !== "notebook" &&
        (error.code === INSUFFICIENT_PRIVILEGE || error.code === FOREIGN_KEY_VIOLATION)
      ) {
        return parentNotFound(kind);
      }
      return unavailable();
    }
    if (!id) return unavailable();
    return ok({ id, name: name.value });
  }

  return {
    create,
    createNotebook: (name: string) => create("notebook", name, null),
    createSection: (notebookId: string, name: string) =>
      create("section", name, notebookId),
    createPage: (sectionId: string, title: string) => create("page", title, sectionId),

    /** R2.4. */
    async rename(
      kind: ItemKind,
      id: string,
      rawName: string
    ): Promise<Result<{ id: string; name: string }>> {
      const name = validateItemName(kind, rawName);
      if (!name.ok) return name;
      if (!isUuid(id)) return notAccessible(kind);

      const { updated, error } = await store.rename(kind, id, name.value);
      if (error) {
        if (error.code === UNIQUE_VIOLATION) return duplicateName(kind);
        if (error.code === INSUFFICIENT_PRIVILEGE) return notAccessible(kind);
        return unavailable();
      }
      if (!updated) return notAccessible(kind);
      return ok({ id, name: name.value });
    },

    /** R2.5. The database removes every contained item with it. */
    async remove(kind: ItemKind, id: string): Promise<Result<null>> {
      if (!isUuid(id)) return notAccessible(kind);

      const { deleted, error } = await store.remove(kind, id);
      if (error) {
        return error.code === INSUFFICIENT_PRIVILEGE ? notAccessible(kind) : unavailable();
      }
      if (!deleted) return notAccessible(kind);
      return ok(null);
    },

    /** R2.6, R2.9. */
    async movePage(pageId: string, targetSectionId: string): Promise<Result<null>> {
      if (!isUuid(pageId)) return notAccessible("page");
      if (!isUuid(targetSectionId)) return parentNotFound("page");

      const { moved, error } = await store.movePage(pageId, targetSectionId);
      if (error) {
        if (error.code === UNIQUE_VIOLATION) return duplicateName("page");
        if (error.code === INSUFFICIENT_PRIVILEGE || error.code === FOREIGN_KEY_VIOLATION) {
          // The page itself is checked first: an inaccessible page yields no
          // rows rather than an error, so an error here concerns the target.
          return parentNotFound("page");
        }
        return unavailable();
      }
      if (!moved) return notAccessible("page");
      return ok(null);
    },

    /**
     * R15.10, R15.12. The student's pages, pinned first, then ordered by
     * `sortKey`. A student with no pages gets an empty list.
     */
    async listPages(sortKey: PageSortKey): Promise<Result<PageSummary[]>> {
      if (!isPageSortKey(sortKey)) {
        return err(
          "validation",
          "Sort by created, edited, subject or title.",
          "sortKey"
        );
      }
      const { data, error } = await store.listPages();
      if (error) {
        return error.code === NOT_AUTHENTICATED
          ? err("not_authorized", "You need to sign in to see your pages.")
          : unavailable();
      }
      if (!data) return unavailable();
      return ok(sortPages(data, sortKey));
    },

    /** The signed-in student's notebooks, for the sidebar. */
    async loadTree(): Promise<Result<NotebookTree>> {
      const { data, error } = await store.load();
      if (error) {
        return error.code === NOT_AUTHENTICATED
          ? err("not_authorized", "You need to sign in to see your notebooks.")
          : unavailable();
      }
      if (!data) return unavailable();
      return ok(buildTree(data.notebooks, data.sections, data.pages));
    },
  };
}

export type OrganizationService = ReturnType<typeof createOrganizationService>;
