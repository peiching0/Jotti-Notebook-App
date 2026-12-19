/**
 * Editor service: page content and note extensions.
 *
 * Requirements: 3.4-3.7, 15.1-15.9, 15.11.
 *
 * Content is validated and canonicalized with `parseDoc` before it is stored,
 * so a rejected save (invalid structure, invalid link, over the length limit)
 * never touches the page. Authorization is enforced by Row Level Security: a
 * page the caller cannot access yields no row, which is reported as
 * `not_authorized` whether or not the page exists (R15.11).
 *
 * Writes can carry the version the client last read. A page whose version has
 * moved on yields `conflict` instead of silently overwriting (R9.7).
 */

import { type Result, ok, err } from "@/lib/core/result";
import { validateTrimmedLength } from "@/lib/core/validation";
import {
  MAX_CONTENT_CHARS,
  appendChecklistItem,
  parseDoc,
  setChecklistItemCompleted,
  visibleLength,
  type DocNode,
} from "@/lib/core/doc";
import { isUuid, type StoreError } from "@/lib/services/organization/service";

export const TITLE_MAX_LENGTH = 100;
export const DESCRIPTION_MAX_LENGTH = 500;

export interface PageRecord {
  id: string;
  ownerId: string;
  sectionId: string;
  title: string;
  description: string;
  /** Raw stored JSON; validated on read. */
  contentDoc: unknown;
  pinned: boolean;
  favorite: boolean;
  version: number;
  lastEditedAt: string;
}

export interface PagePatch {
  title?: string;
  description?: string;
  contentDoc?: DocNode;
  pinned?: boolean;
  favorite?: boolean;
}

export interface PageStore {
  get(pageId: string): Promise<{ page: PageRecord | null; error: StoreError | null }>;
  /**
   * Apply `patch` to the page, only if its version equals `expectedVersion`
   * when given. `page` is null when no row matched.
   */
  update(
    pageId: string,
    patch: PagePatch,
    expectedVersion?: number
  ): Promise<{ page: PageRecord | null; error: StoreError | null }>;
  /**
   * Create a page in `sectionId`. The owner is set by the database. `page` is
   * null on error or when the insert was denied.
   */
  insert(input: {
    sectionId: string;
    title: string;
    contentDoc: DocNode;
  }): Promise<{ page: PageRecord | null; error: StoreError | null }>;
}

export interface LoadedPage {
  id: string;
  ownerId: string;
  title: string;
  description: string;
  doc: DocNode;
  pinned: boolean;
  favorite: boolean;
  version: number;
  lastEditedAt: string;
}

const UNIQUE_VIOLATION = "23505";
const CHECK_VIOLATION = "23514";
const MAX_COPY_ATTEMPTS = 10;

/** `<title> (conflict copy)` or `(conflict copy N)`, at most 100 characters. */
function conflictCopyTitle(original: string, attempt: number): string {
  const suffix = attempt <= 1 ? " (conflict copy)" : ` (conflict copy ${attempt})`;
  const room = Math.max(0, TITLE_MAX_LENGTH - suffix.length);
  return original.length > room ? original.slice(0, room).trimEnd() + suffix : original + suffix;
}

const unavailable = <T>() =>
  err<T>("service_unavailable", "We couldn't complete that request. Please try again.");

const notAccessible = <T>() =>
  err<T>("not_authorized", "That page is not accessible.");

const conflict = <T>() =>
  err<T>(
    "conflict",
    "This page was changed somewhere else. Your version has been kept; reload to see the other changes."
  );

function toLoaded(record: PageRecord, doc: DocNode): LoadedPage {
  return {
    id: record.id,
    ownerId: record.ownerId,
    title: record.title,
    description: record.description,
    doc,
    pinned: record.pinned,
    favorite: record.favorite,
    version: record.version,
    lastEditedAt: record.lastEditedAt,
  };
}

export function createEditorService(store: PageStore) {
  /** Why did an update match no row? Distinguish conflict from no access. */
  async function explainNoMatch<T>(
    pageId: string,
    expectedVersion: number | undefined
  ): Promise<Result<T>> {
    if (expectedVersion === undefined) return notAccessible();
    const { page, error } = await store.get(pageId);
    if (error) return unavailable();
    if (page && page.version !== expectedVersion) return conflict();
    return notAccessible();
  }

  async function applyPatch(
    pageId: string,
    patch: PagePatch,
    expectedVersion?: number
  ): Promise<Result<PageRecord>> {
    const { page, error } = await store.update(pageId, patch, expectedVersion);
    if (error) {
      if (error.code === UNIQUE_VIOLATION) {
        return err(
          "validation",
          "A page with that title already exists in this section. Titles must be unique within their parent.",
          "title"
        );
      }
      if (error.code === CHECK_VIOLATION) {
        return err("validation", "That value is not allowed.", "content");
      }
      return unavailable();
    }
    if (!page) return explainNoMatch(pageId, expectedVersion);
    return ok(page);
  }

  async function loadContent(pageId: string): Promise<Result<LoadedPage>> {
    if (!isUuid(pageId)) return notAccessible();
    const { page, error } = await store.get(pageId);
    if (error) return unavailable();
    if (!page) return notAccessible();

    const doc = parseDoc(page.contentDoc, { dropInvalidLinks: true });
    if (!doc.ok) {
      return err("service_unavailable", "This page's content could not be read.");
    }
    return ok(toLoaded(page, doc.value));
  }

  /**
   * R3.5-R3.7. Validates and canonicalizes `content`, rejects more than
   * 100,000 visible characters, then stores it.
   */
  async function saveContent(
    pageId: string,
    content: unknown,
    expectedVersion?: number
  ): Promise<Result<{ version: number; lastEditedAt: string; doc: DocNode }>> {
    if (!isUuid(pageId)) return notAccessible();

    const doc = parseDoc(content);
    if (!doc.ok) return doc;
    if (visibleLength(doc.value) > MAX_CONTENT_CHARS) {
      return err(
        "validation",
        `This page is limited to ${MAX_CONTENT_CHARS.toLocaleString("en-US")} characters.`,
        "content"
      );
    }

    const saved = await applyPatch(pageId, { contentDoc: doc.value }, expectedVersion);
    if (!saved.ok) return saved;
    return ok({
      version: saved.value.version,
      lastEditedAt: saved.value.lastEditedAt,
      doc: doc.value,
    });
  }

  /** R15.1-R15.2. Provided fields are trimmed and validated together. */
  async function updateDetails(
    pageId: string,
    input: { title?: string; description?: string }
  ): Promise<Result<{ title: string; description: string }>> {
    if (!isUuid(pageId)) return notAccessible();

    const patch: PagePatch = {};
    if (input.title !== undefined) {
      const title = validateTrimmedLength(input.title, "Title", 1, TITLE_MAX_LENGTH);
      if (!title.ok) return err("validation", title.error.message, "title");
      patch.title = title.value;
    }
    if (input.description !== undefined) {
      const description = validateTrimmedLength(
        input.description,
        "Description",
        0,
        DESCRIPTION_MAX_LENGTH
      );
      if (!description.ok) return err("validation", description.error.message, "description");
      patch.description = description.value;
    }
    if (Object.keys(patch).length === 0) {
      return err("validation", "Nothing to update.", "title");
    }

    const saved = await applyPatch(pageId, patch);
    if (!saved.ok) return saved;
    return ok({ title: saved.value.title, description: saved.value.description });
  }

  /** R15.8: store exactly the requested value. */
  async function setPinned(pageId: string, pinned: boolean): Promise<Result<boolean>> {
    if (!isUuid(pageId)) return notAccessible();
    if (typeof pinned !== "boolean") return err("validation", "Pinned must be true or false.", "pinned");
    const saved = await applyPatch(pageId, { pinned });
    return saved.ok ? ok(saved.value.pinned) : saved;
  }

  /** R15.9: store exactly the requested value. */
  async function setFavorite(pageId: string, favorite: boolean): Promise<Result<boolean>> {
    if (!isUuid(pageId)) return notAccessible();
    if (typeof favorite !== "boolean") {
      return err("validation", "Favorite must be true or false.", "favorite");
    }
    const saved = await applyPatch(pageId, { favorite });
    return saved.ok ? ok(saved.value.favorite) : saved;
  }

  /** Read the page, change its document, and write it back at that version. */
  async function editDoc(
    pageId: string,
    change: (doc: DocNode) => Result<DocNode>
  ): Promise<Result<{ doc: DocNode; version: number }>> {
    const loaded = await loadContent(pageId);
    if (!loaded.ok) return loaded;

    const next = change(loaded.value.doc);
    if (!next.ok) return next;

    const saved = await saveContent(pageId, next.value, loaded.value.version);
    if (!saved.ok) return saved;
    return ok({ doc: saved.value.doc, version: saved.value.version });
  }

  /** R15.3: label 1-500 trimmed characters; the item starts incomplete. */
  function addChecklistItem(pageId: string, label: string) {
    return editDoc(pageId, (doc) => appendChecklistItem(doc, label));
  }

  /** R15.4: set the item's completion to exactly the requested value. */
  function setChecklistItem(pageId: string, index: number, completed: boolean) {
    if (typeof completed !== "boolean") {
      return Promise.resolve(
        err<{ doc: DocNode; version: number }>(
          "validation",
          "Completed must be true or false.",
          "completed"
        )
      );
    }
    return editDoc(pageId, (doc) => setChecklistItemCompleted(doc, index, completed));
  }

  /**
   * R9.7: keep both versions. Saves `content` (the local, conflicting
   * version) as a new page next to the original, which is left untouched.
   */
  async function createConflictCopy(
    pageId: string,
    content: unknown
  ): Promise<Result<{ id: string; title: string }>> {
    if (!isUuid(pageId)) return notAccessible();

    const doc = parseDoc(content);
    if (!doc.ok) return doc;
    if (visibleLength(doc.value) > MAX_CONTENT_CHARS) {
      return err(
        "validation",
        `This page is limited to ${MAX_CONTENT_CHARS.toLocaleString("en-US")} characters.`,
        "content"
      );
    }

    const source = await store.get(pageId);
    if (source.error) return unavailable();
    if (!source.page) return notAccessible();

    for (let attempt = 1; attempt <= MAX_COPY_ATTEMPTS; attempt++) {
      const title = conflictCopyTitle(source.page.title, attempt);
      const { page, error } = await store.insert({
        sectionId: source.page.sectionId,
        title,
        contentDoc: doc.value,
      });
      if (error) {
        if (error.code === UNIQUE_VIOLATION) continue;
        return unavailable();
      }
      if (!page) return notAccessible();
      return ok({ id: page.id, title: page.title });
    }
    return err("validation", "Could not name the copy", "title");
  }

  return {
    createConflictCopy,
    loadContent,
    saveContent,
    updateDetails,
    setPinned,
    setFavorite,
    addChecklistItem,
    setChecklistItem,
  };
}

export type EditorService = ReturnType<typeof createEditorService>;
