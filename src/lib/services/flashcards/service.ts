/**
 * Flashcard_Service: decks, flashcards and study sessions.
 *
 * Requirements: 12.1-12.13.
 *
 *   - a deck name is trimmed and must be 1-100 characters (R12.1, R12.2)
 *   - a card front and back are trimmed and must be 1-1000 characters
 *     (R12.3, R12.4)
 *   - a rejected create or edit never reaches the store, so nothing changes
 *   - a deck or card that is missing, owned by someone else, or addressed
 *     with a malformed id reports the same `not_authorized` error (R12.6)
 *   - a deck with no cards does not start a session (R12.12)
 *   - a "needs_review" session with nothing to review is ok and empty (R12.13)
 *
 * Ownership is enforced by Row Level Security and the composite foreign keys,
 * so this module is free of I/O. Card selection for a session is injected
 * (`deps.selectCardsForSession`) so it stays a pure, separately tested rule.
 */

import { type Result, ok, err } from "@/lib/core/result";
import { validateTrimmedLength } from "@/lib/core/validation";
import { isUuid, type StoreError } from "@/lib/services/organization/service";
import {
  CARD_TEXT_MAX,
  DECK_NAME_MAX,
  isMark,
  isStudyMode,
  type Deck,
  type DeckWithCount,
  type Flashcard,
  type Mark,
  type ReviewMark,
  type StudyCard,
  type StudyMode,
  type StudyStart,
} from "./types";

export type { StoreError, Deck, DeckWithCount, Flashcard, StudyCard, StudyStart };

/** Validated values for an edit; only provided fields are present. */
export interface CardChanges {
  front?: string;
  back?: string;
}

/**
 * The persistence port. Every method runs as the signed-in student, so rows
 * owned by anyone else are invisible: a lookup finds nothing and an update or
 * delete affects zero rows.
 */
export interface FlashcardStore {
  /** Every deck the student owns, any order. */
  listDecks(): Promise<{ data: Deck[] | null; error: StoreError | null }>;
  /** The deck reference of every card the student owns, any order. */
  listCardDeckIds(): Promise<{
    data: { deckId: string }[] | null;
    error: StoreError | null;
  }>;
  /** `deck` is null when no visible deck matches. */
  getDeck(deckId: string): Promise<{ deck: Deck | null; error: StoreError | null }>;
  insertDeck(name: string): Promise<{ deck: Deck | null; error: StoreError | null }>;
  /** `deck` is null (with no error) when no visible deck matched. */
  updateDeck(
    deckId: string,
    name: string
  ): Promise<{ deck: Deck | null; error: StoreError | null }>;
  /** `deleted` is false when no visible deck matched. The database removes its cards. */
  deleteDeck(deckId: string): Promise<{ deleted: boolean; error: StoreError | null }>;
  /** The cards of a deck ordered by created_at then id. */
  listCards(deckId: string): Promise<{ data: Flashcard[] | null; error: StoreError | null }>;
  /** A deck that is missing or not owned arrives as error code 23503 or 42501. */
  insertCard(
    deckId: string,
    front: string,
    back: string
  ): Promise<{ card: Flashcard | null; error: StoreError | null }>;
  /** `card` is null (with no error) when no visible card matched. */
  updateCard(
    cardId: string,
    changes: CardChanges
  ): Promise<{ card: Flashcard | null; error: StoreError | null }>;
  /** `deleted` is false when no visible card matched. */
  deleteCard(cardId: string): Promise<{ deleted: boolean; error: StoreError | null }>;
  /** Marks of the given cards ordered by marked_at then id. */
  listReviewMarks(
    cardIds: readonly string[]
  ): Promise<{ data: ReviewMark[] | null; error: StoreError | null }>;
  /** A card that is missing or not owned arrives as error code 23503 or 42501. */
  insertMark(cardId: string, mark: Mark): Promise<{ error: StoreError | null }>;
}

/** Collaborators injected so the pure rules stay separately testable. */
export interface FlashcardServiceDeps {
  selectCardsForSession: (
    cards: readonly StudyCard[],
    history: readonly ReviewMark[],
    mode: StudyMode
  ) => StudyCard[];
}

// PostgreSQL error codes the mapping relies on.
const FOREIGN_KEY_VIOLATION = "23503";
const INSUFFICIENT_PRIVILEGE = "42501";
const CHECK_VIOLATION = "23514";

const deckNotAccessible = <T>() => err<T>("not_authorized", "That deck is not accessible.");

const cardNotAccessible = <T>() =>
  err<T>("not_authorized", "That flashcard is not accessible.");

const unavailable = <T>() =>
  err<T>("service_unavailable", "We couldn't complete that request. Please try again.");

const emptyDeck = <T>() =>
  err<T>("validation", "This deck is empty. Add some flashcards before studying.", "deck");

const nameLength = <T>() =>
  err<T>("validation", `Name must be between 1 and ${DECK_NAME_MAX} characters.`, "name");

const frontLength = <T>() =>
  err<T>("validation", `Front must be between 1 and ${CARD_TEXT_MAX} characters.`, "front");

const backLength = <T>() =>
  err<T>("validation", `Back must be between 1 and ${CARD_TEXT_MAX} characters.`, "back");

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Name (case-insensitive), then id. Pure; returns a new array. */
export function sortDecks<T extends Deck>(decks: readonly T[]): T[] {
  return [...decks].sort(
    (a, b) => compareText(a.name.toLowerCase(), b.name.toLowerCase()) || compareText(a.id, b.id)
  );
}

/** Creation time, then id. Pure; returns a new array. */
function sortCards(cards: readonly Flashcard[]): Flashcard[] {
  return [...cards].sort(
    (a, b) => compareText(a.createdAt, b.createdAt) || compareText(a.id, b.id)
  );
}

/** How many cards each deck holds. Decks with no cards are absent from the map. */
export function countCardsByDeck(
  cards: readonly { deckId: string }[]
): Map<string, number> {
  const counts = new Map<string, number>();
  for (const card of cards) {
    counts.set(card.deckId, (counts.get(card.deckId) ?? 0) + 1);
  }
  return counts;
}

function validateName(raw: unknown): Result<string> {
  if (typeof raw !== "string") return nameLength();
  const result = validateTrimmedLength(raw, "name", 1, DECK_NAME_MAX);
  return result.ok ? result : nameLength();
}

function validateFront(raw: unknown): Result<string> {
  if (typeof raw !== "string") return frontLength();
  const result = validateTrimmedLength(raw, "front", 1, CARD_TEXT_MAX);
  return result.ok ? result : frontLength();
}

function validateBack(raw: unknown): Result<string> {
  if (typeof raw !== "string") return backLength();
  const result = validateTrimmedLength(raw, "back", 1, CARD_TEXT_MAX);
  return result.ok ? result : backLength();
}

function validateChanges(patch: unknown): Result<CardChanges> {
  if (typeof patch !== "object" || patch === null) {
    return err("validation", "Provide at least one field to change.");
  }
  const raw = patch as Partial<Record<keyof CardChanges, unknown>>;
  const changes: CardChanges = {};

  if (raw.front !== undefined) {
    const front = validateFront(raw.front);
    if (!front.ok) return front;
    changes.front = front.value;
  }
  if (raw.back !== undefined) {
    const back = validateBack(raw.back);
    if (!back.ok) return back;
    changes.back = back.value;
  }

  if (Object.keys(changes).length === 0) {
    return err("validation", "Provide at least one field to change.");
  }
  return ok(changes);
}

const isId = (value: unknown): value is string => typeof value === "string" && isUuid(value);

function toStudyCard(card: Flashcard): StudyCard {
  return { id: card.id, front: card.front, back: card.back };
}

/** A failed write that is not a not-found case. */
function writeFailure<T>(error: StoreError, invalidMessage: string): Result<T> {
  if (error.code === CHECK_VIOLATION) return err("validation", invalidMessage);
  return unavailable();
}

export function createFlashcardService(store: FlashcardStore, deps: FlashcardServiceDeps) {
  /** The deck if the caller can see it, or the result to return instead. */
  async function visibleDeck(deckId: string): Promise<Result<Deck>> {
    if (!isId(deckId)) return deckNotAccessible();
    const { deck, error } = await store.getDeck(deckId);
    if (error) return unavailable();
    if (!deck) return deckNotAccessible();
    return ok(deck);
  }

  return {
    /** R12.1, R12.2, R12.5. A rejected name changes nothing. */
    async createDeck(name: string): Promise<Result<Deck>> {
      const valid = validateName(name);
      if (!valid.ok) return valid;

      const { deck, error } = await store.insertDeck(valid.value);
      if (error) return writeFailure(error, "The deck details are not valid.");
      if (!deck) return unavailable();
      return ok(deck);
    },

    /** R12.2, R12.5, R12.6. */
    async renameDeck(deckId: string, name: string): Promise<Result<Deck>> {
      if (!isId(deckId)) return deckNotAccessible();
      const valid = validateName(name);
      if (!valid.ok) return valid;

      const { deck, error } = await store.updateDeck(deckId, valid.value);
      if (error) return writeFailure(error, "The deck details are not valid.");
      if (!deck) return deckNotAccessible();
      return ok(deck);
    },

    /** R12.5, R12.6. The database removes the deck's cards with it. */
    async deleteDeck(deckId: string): Promise<Result<null>> {
      if (!isId(deckId)) return deckNotAccessible();

      const { deleted, error } = await store.deleteDeck(deckId);
      if (error) return unavailable();
      if (!deleted) return deckNotAccessible();
      return ok(null);
    },

    /** The student's decks with card counts; empty when there are none. */
    async listDecks(): Promise<Result<DeckWithCount[]>> {
      const [decks, cards] = await Promise.all([store.listDecks(), store.listCardDeckIds()]);
      if (decks.error || !decks.data) return unavailable();
      if (cards.error || !cards.data) return unavailable();

      const counts = countCardsByDeck(cards.data);
      return ok(
        sortDecks(decks.data).map((deck) => ({
          ...deck,
          cardCount: counts.get(deck.id) ?? 0,
        }))
      );
    },

    /** R12.6. The cards of an owned deck, oldest first. */
    async listCards(deckId: string): Promise<Result<Flashcard[]>> {
      const deck = await visibleDeck(deckId);
      if (!deck.ok) return deck;

      const { data, error } = await store.listCards(deckId);
      if (error || !data) return unavailable();
      return ok(sortCards(data));
    },

    /** R12.3, R12.4, R12.6. */
    async createCard(deckId: string, front: string, back: string): Promise<Result<Flashcard>> {
      if (!isId(deckId)) return deckNotAccessible();
      const validFront = validateFront(front);
      if (!validFront.ok) return validFront;
      const validBack = validateBack(back);
      if (!validBack.ok) return validBack;

      const { card, error } = await store.insertCard(deckId, validFront.value, validBack.value);
      if (error) {
        if (error.code === FOREIGN_KEY_VIOLATION || error.code === INSUFFICIENT_PRIVILEGE) {
          return deckNotAccessible();
        }
        return writeFailure(error, "The flashcard details are not valid.");
      }
      if (!card) return unavailable();
      return ok(card);
    },

    /** R12.4-R12.6. Only the provided fields change. */
    async editCard(cardId: string, patch: CardChanges): Promise<Result<Flashcard>> {
      if (!isId(cardId)) return cardNotAccessible();
      const changes = validateChanges(patch);
      if (!changes.ok) return changes;

      const { card, error } = await store.updateCard(cardId, changes.value);
      if (error) return writeFailure(error, "The flashcard details are not valid.");
      if (!card) return cardNotAccessible();
      return ok(card);
    },

    /** R12.5, R12.6. */
    async deleteCard(cardId: string): Promise<Result<null>> {
      if (!isId(cardId)) return cardNotAccessible();

      const { deleted, error } = await store.deleteCard(cardId);
      if (error) return unavailable();
      if (!deleted) return cardNotAccessible();
      return ok(null);
    },

    /**
     * R12.6, R12.7, R12.11-R12.13. An empty deck gives no session; a
     * needs_review session with nothing to review is ok with no cards.
     */
    async startStudy(deckId: string, mode: StudyMode): Promise<Result<StudyStart>> {
      if (!isStudyMode(mode)) {
        return err("validation", "Choose a valid study mode.", "mode");
      }
      const deck = await visibleDeck(deckId);
      if (!deck.ok) return deck;

      const loaded = await store.listCards(deckId);
      if (loaded.error || !loaded.data) return unavailable();
      if (loaded.data.length === 0) return emptyDeck();

      const cards = sortCards(loaded.data).map(toStudyCard);

      let history: ReviewMark[] = [];
      if (mode === "needs_review") {
        const marks = await store.listReviewMarks(cards.map((card) => card.id));
        if (marks.error || !marks.data) return unavailable();
        history = marks.data;
      }

      return ok({
        deckId: deck.value.id,
        deckName: deck.value.name,
        mode,
        cards: deps.selectCardsForSession(cards, history, mode),
      });
    },

    /** R12.9. Records one mark; the study screen advances on its own. */
    async recordMark(cardId: string, mark: Mark): Promise<Result<null>> {
      if (!isMark(mark)) {
        return err("validation", "Choose known or needs review.", "mark");
      }
      if (!isId(cardId)) return cardNotAccessible();

      const { error } = await store.insertMark(cardId, mark);
      if (error) {
        if (error.code === FOREIGN_KEY_VIOLATION || error.code === INSUFFICIENT_PRIVILEGE) {
          return cardNotAccessible();
        }
        return unavailable();
      }
      return ok(null);
    },
  };
}

export type FlashcardService = ReturnType<typeof createFlashcardService>;
