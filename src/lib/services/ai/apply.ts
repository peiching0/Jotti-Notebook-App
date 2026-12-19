/**
 * Accepting AI results: applying organizer suggestions to a page and saving
 * generated flashcards as a deck.
 *
 * Requirements: 18.3, 18.5.
 *
 *   - organizer suggestions are applied only to a page the student owns; the
 *     page is checked first and a rejected request applies nothing (R18.3)
 *   - each accepted part (subject, tags, content) is applied on its own, so
 *     one failure never undoes another; the outcome reports every part
 *   - flashcards are validated with the flashcard rules before anything is
 *     created; invalid cards are reported and never saved; a deck is created
 *     only when at least one card is valid, and a deck that cannot be filled
 *     is deleted again (R18.5)
 *
 * Every change goes through the existing services, which are injected as
 * ports, so this module has no I/O of its own.
 */

import { type Result, type AppError, ok, err } from "@/lib/core/result";
import { type DocNode } from "@/lib/core/doc";
import type {
  ApplyOrganizationOutcome,
  ApplyOrganizationRequest,
  GeneratedCard,
  PartOutcome,
  SaveFlashcardsOutcome,
  SaveFlashcardsRequest,
} from "@/lib/ai/types";
import { isUuid } from "@/lib/services/organization/service";
import { CARD_TEXT_MAX, DECK_NAME_MAX } from "@/lib/services/flashcards/types";
import { SUBJECT_NAME_MAX_LENGTH } from "@/lib/services/subjects/types";
import { TAG_NAME_MAX_LENGTH } from "@/lib/services/tags/service";

/** Most tags applied by one request. */
export const MAX_APPLY_TAGS = 10;
/** Most cards saved by one request. */
export const MAX_SAVE_CARDS = 200;

// ---------------------------------------------------------------------------
// Ports (structural subsets of the real services)
// ---------------------------------------------------------------------------

export interface ApplySubjectsPort {
  list(): Promise<Result<{ id: string; name: string }[]>>;
  create(input: { name: string }): Promise<Result<{ id: string; name: string }>>;
  assignPage(pageId: string, subjectId: string | null): Promise<Result<unknown>>;
}

export interface ApplyTagsPort {
  listTags(): Promise<Result<{ id: string; name: string }[]>>;
  createTag(name: string): Promise<Result<{ id: string; name: string }>>;
  associate(tagId: string, targetType: "page", targetId: string): Promise<Result<unknown>>;
}

export interface ApplyEditorPort {
  loadContent(pageId: string): Promise<Result<{ ownerId: string; version: number }>>;
  saveContent(pageId: string, content: unknown, expectedVersion?: number): Promise<Result<unknown>>;
}

export interface ApplyFlashcardsPort {
  createDeck(name: string): Promise<Result<{ id: string; name: string }>>;
  createCard(deckId: string, front: string, back: string): Promise<Result<unknown>>;
  deleteDeck(deckId: string): Promise<Result<unknown>>;
}

export interface ApplyPorts {
  subjects: ApplySubjectsPort;
  tags: ApplyTagsPort;
  editor: ApplyEditorPort;
  flashcards: ApplyFlashcardsPort;
  markdownToDoc(markdown: string): Result<DocNode>;
  /**
   * The signed-in student's id. When given, the page must be owned by that
   * student (an edit or view recipient is not enough, R18.3).
   */
  currentUserId?(): Promise<string | null>;
}

// ---------------------------------------------------------------------------
// Messages
// ---------------------------------------------------------------------------

const NOT_ACCESSIBLE_MESSAGE = "That page is not accessible.";
const GENERIC_FAILURE_MESSAGE = "This change could not be applied. Please try again.";
const SAVE_FAILURE_MESSAGE = "The flashcards could not be saved. Please try again.";

const notAccessible = <T>() => err<T>("not_authorized", NOT_ACCESSIBLE_MESSAGE, "pageId");

const failed = (message: string): PartOutcome => ({ status: "failed", message });

const deckNameMessage = `Deck name must be between 1 and ${DECK_NAME_MAX} characters.`;
const frontMessage = `Front must be between 1 and ${CARD_TEXT_MAX} characters.`;
const backMessage = `Back must be between 1 and ${CARD_TEXT_MAX} characters.`;
const tagNameMessage = `Tag names must be between 1 and ${TAG_NAME_MAX_LENGTH} characters.`;
const tooManyTagsMessage = `Only ${MAX_APPLY_TAGS} tags can be applied at once.`;

const lower = (text: string) => text.toLowerCase();

function messageOf(error: AppError | undefined): string {
  return error?.message ?? GENERIC_FAILURE_MESSAGE;
}

/** A trimmed non-empty string, or null. */
function nonBlank(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

// ---------------------------------------------------------------------------
// Service
// ---------------------------------------------------------------------------

export function createApplyService(ports: ApplyPorts) {
  async function applyContent(
    pageId: string,
    version: number,
    structuredMarkdown: unknown
  ): Promise<PartOutcome> {
    const markdown = nonBlank(structuredMarkdown);
    if (markdown === null) return { status: "skipped" };
    try {
      const doc = ports.markdownToDoc(markdown);
      if (!doc.ok) return failed(doc.error.message);
      // The version just loaded: a concurrent edit gives a conflict and the
      // page is not overwritten.
      const saved = await ports.editor.saveContent(pageId, doc.value, version);
      return saved.ok ? { status: "applied" } : failed(saved.error.message);
    } catch {
      return failed(GENERIC_FAILURE_MESSAGE);
    }
  }

  async function applySubject(pageId: string, subject: unknown): Promise<PartOutcome> {
    const name = nonBlank(subject);
    if (name === null) return { status: "skipped" };
    try {
      let subjectId: string | null = null;
      if (name.length <= SUBJECT_NAME_MAX_LENGTH) {
        const listed = await ports.subjects.list();
        if (!listed.ok) return failed(listed.error.message);
        const existing = listed.value.find((item) => lower(item.name.trim()) === lower(name));
        if (existing) subjectId = existing.id;
      }
      if (subjectId === null) {
        // The Subject service validates the name (1-100 characters).
        const created = await ports.subjects.create({ name });
        if (!created.ok) return failed(created.error.message);
        subjectId = created.value.id;
      }
      const assigned = await ports.subjects.assignPage(pageId, subjectId);
      return assigned.ok ? { status: "applied" } : failed(assigned.error.message);
    } catch {
      return failed(GENERIC_FAILURE_MESSAGE);
    }
  }

  async function applyTags(
    pageId: string,
    tags: unknown
  ): Promise<ApplyOrganizationOutcome["tags"]> {
    if (!Array.isArray(tags) || tags.length === 0) return [];

    // Trim and de-duplicate case-insensitively, keeping the first spelling.
    const wanted: string[] = [];
    const seen = new Set<string>();
    for (const entry of tags as unknown[]) {
      const name = typeof entry === "string" ? entry.trim() : "";
      const key = lower(name);
      if (seen.has(key)) continue;
      seen.add(key);
      wanted.push(name);
    }
    if (wanted.length === 0) return [];

    const outcome: ApplyOrganizationOutcome["tags"] = [];
    let known: Map<string, string>;
    try {
      const listed = await ports.tags.listTags();
      if (!listed.ok) {
        return wanted.map((name) => ({ name, ok: false, message: listed.error.message }));
      }
      known = new Map(listed.value.map((tag) => [lower(tag.name.trim()), tag.id]));
    } catch {
      return wanted.map((name) => ({ name, ok: false, message: GENERIC_FAILURE_MESSAGE }));
    }

    for (let position = 0; position < wanted.length; position += 1) {
      const name = wanted[position];
      if (position >= MAX_APPLY_TAGS) {
        outcome.push({ name, ok: false, message: tooManyTagsMessage });
        continue;
      }
      if (name.length === 0 || name.length > TAG_NAME_MAX_LENGTH) {
        outcome.push({ name, ok: false, message: tagNameMessage });
        continue;
      }
      try {
        let tagId = known.get(lower(name));
        if (tagId === undefined) {
          const created = await ports.tags.createTag(name);
          if (!created.ok) {
            outcome.push({ name, ok: false, message: created.error.message });
            continue;
          }
          tagId = created.value.id;
          known.set(lower(name), tagId);
        }
        const linked = await ports.tags.associate(tagId, "page", pageId);
        outcome.push(
          linked.ok ? { name, ok: true } : { name, ok: false, message: linked.error.message }
        );
      } catch {
        outcome.push({ name, ok: false, message: GENERIC_FAILURE_MESSAGE });
      }
    }
    return outcome;
  }

  return {
    /**
     * R18.3. Returns an error only when the page is not accessible (nothing
     * is applied then). Otherwise the outcome says which parts were applied,
     * skipped or failed.
     */
    async applyOrganization(
      request: ApplyOrganizationRequest
    ): Promise<Result<ApplyOrganizationOutcome>> {
      const raw: Partial<Record<keyof ApplyOrganizationRequest, unknown>> = isRecord(request)
        ? request
        : {};
      const pageId = raw.pageId;
      if (typeof pageId !== "string" || !isUuid(pageId)) return notAccessible();

      let loaded: Result<{ ownerId: string; version: number }>;
      try {
        loaded = await ports.editor.loadContent(pageId);
        if (loaded.ok && ports.currentUserId) {
          const userId = await ports.currentUserId();
          if (userId === null || loaded.value.ownerId !== userId) return notAccessible();
        }
      } catch {
        return err("service_unavailable", GENERIC_FAILURE_MESSAGE);
      }
      if (!loaded.ok) {
        return loaded.error.code === "not_authorized" || loaded.error.code === "not_found"
          ? notAccessible()
          : loaded;
      }

      // Content first: the page version it was loaded at is still current.
      const content = await applyContent(pageId, loaded.value.version, raw.structuredMarkdown);
      const subject = await applySubject(pageId, raw.subject);
      const tags = await applyTags(pageId, raw.tags);
      return ok({ subject, tags, content });
    },

    /**
     * R18.5. Creates one deck holding exactly the valid cards, or no deck at
     * all. Invalid cards are reported in `rejected` and never saved.
     */
    async saveFlashcardDeck(request: SaveFlashcardsRequest): Promise<Result<SaveFlashcardsOutcome>> {
      const raw: Partial<Record<keyof SaveFlashcardsRequest, unknown>> = isRecord(request)
        ? request
        : {};

      const deckName = typeof raw.deckName === "string" ? raw.deckName.trim() : "";
      if (deckName.length < 1 || deckName.length > DECK_NAME_MAX) {
        return err("validation", deckNameMessage, "deckName");
      }

      if (!Array.isArray(raw.cards)) {
        return err("validation", "There are no valid flashcards to save.", "cards");
      }
      const cards = raw.cards as unknown[];
      if (cards.length > MAX_SAVE_CARDS) {
        return err(
          "validation",
          `At most ${MAX_SAVE_CARDS} flashcards can be saved at once.`,
          "cards"
        );
      }

      const valid: GeneratedCard[] = [];
      const rejected: SaveFlashcardsOutcome["rejected"] = [];
      cards.forEach((card, index) => {
        const front = isRecord(card) && typeof card.front === "string" ? card.front.trim() : "";
        const back = isRecord(card) && typeof card.back === "string" ? card.back.trim() : "";
        if (front.length < 1 || front.length > CARD_TEXT_MAX) {
          rejected.push({ index, message: frontMessage });
        } else if (back.length < 1 || back.length > CARD_TEXT_MAX) {
          rejected.push({ index, message: backMessage });
        } else {
          valid.push({ front, back });
        }
      });

      if (valid.length === 0) {
        return err("validation", "There are no valid flashcards to save.", "cards");
      }

      let deckId: string | null = null;
      try {
        const deck = await ports.flashcards.createDeck(deckName);
        if (!deck.ok) return deck;
        deckId = deck.value.id;

        for (const card of valid) {
          const saved = await ports.flashcards.createCard(deckId, card.front, card.back);
          if (!saved.ok) {
            await discardDeck(deckId);
            return saved;
          }
        }
        return ok({ deckId, deckName: deck.value.name, saved: valid.length, rejected });
      } catch {
        if (deckId !== null) await discardDeck(deckId);
        return err("service_unavailable", SAVE_FAILURE_MESSAGE);
      }
    },
  };

  /** Best effort: the original failure is what the student is told. */
  async function discardDeck(deckId: string): Promise<void> {
    try {
      await ports.flashcards.deleteDeck(deckId);
    } catch {
      // nothing more can be done
    }
  }
}

export type ApplyService = ReturnType<typeof createApplyService>;
