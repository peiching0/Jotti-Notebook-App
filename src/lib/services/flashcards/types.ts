/**
 * Shared flashcard types. Pure types and constants: safe to import from
 * server code, client components and tests.
 */

export const DECK_NAME_MAX = 100;
export const CARD_TEXT_MAX = 1000;

export type Mark = "known" | "needs_review";

export function isMark(value: unknown): value is Mark {
  return value === "known" || value === "needs_review";
}

/** "all" studies every card; "needs_review" only cards whose latest mark is needs_review. */
export type StudyMode = "all" | "needs_review";

export function isStudyMode(value: unknown): value is StudyMode {
  return value === "all" || value === "needs_review";
}

export interface Deck {
  id: string;
  name: string;
  createdAt: string;
}

export interface DeckWithCount extends Deck {
  cardCount: number;
}

export interface Flashcard {
  id: string;
  deckId: string;
  front: string;
  back: string;
  createdAt: string;
}

/** A card as presented in a study session. */
export interface StudyCard {
  id: string;
  front: string;
  back: string;
}

/** One recorded mark. For a card, the mark with the greatest markedAt is the most recent. */
export interface ReviewMark {
  cardId: string;
  mark: Mark;
  /** ISO timestamp. For equal timestamps, the later entry in the list is the more recent. */
  markedAt: string;
}

/** What flashcard Server Actions return to client components. */
export type FlashcardActionResult<T = undefined> =
  | { ok: true; value: T }
  | { ok: false; message: string; field?: string };

/** Everything the study screen needs to run a session. */
export interface StudyStart {
  deckId: string;
  deckName: string;
  mode: StudyMode;
  /** The cards of this session, in presentation order. Empty only for a needs_review session with nothing to review. */
  cards: StudyCard[];
}
