/**
 * Study-session state machine (Requirement 12.7-12.13).
 *
 * Pure functions only: no I/O, no React, and no input is ever mutated. Every
 * transition returns a new state (or the same state when it is a no-op).
 */
import type { Mark, ReviewMark, StudyCard, StudyMode } from "@/lib/services/flashcards/types";

export interface SessionState {
  /** Fixed at start, in presentation order. */
  readonly cards: readonly StudyCard[];
  /** Index of the current card; equals cards.length when the session is complete. */
  readonly position: number;
  /** Whether the back of the current card is shown. */
  readonly revealed: boolean;
  /** Marks given in this session, in order. */
  readonly marks: readonly { cardId: string; mark: Mark }[];
}

export interface SessionCounts {
  total: number;
  reviewed: number;
  remaining: number;
}

/**
 * Starts a session at the first card with the front shown (R12.7).
 * Zero cards yield a session that is already complete (R12.13).
 */
export function startSession(cards: readonly StudyCard[]): SessionState {
  return { cards: [...cards], position: 0, revealed: false, marks: [] };
}

/** True when every card has been marked. */
export function isComplete(state: SessionState): boolean {
  return state.position >= state.cards.length;
}

/** The card being studied, or null when the session is complete. */
export function currentCard(state: SessionState): StudyCard | null {
  return isComplete(state) ? null : (state.cards[state.position] ?? null);
}

/** Shows the back of the current card (R12.8). No-op when complete or already revealed. */
export function reveal(state: SessionState): SessionState {
  if (isComplete(state) || state.revealed) return state;
  return { ...state, revealed: true };
}

/**
 * Records a mark for the current card and advances to the next one with the
 * front shown (R12.9). Revealing first is not required. No-op when complete.
 */
export function markCurrent(state: SessionState, mark: Mark): SessionState {
  const card = currentCard(state);
  if (card === null) return state;
  return {
    cards: state.cards,
    position: state.position + 1,
    revealed: false,
    marks: [...state.marks, { cardId: card.id, mark }],
  };
}

/** Reviewed and remaining counts; they always sum to the total (R12.10). */
export function counts(state: SessionState): SessionCounts {
  const total = state.cards.length;
  const reviewed = Math.min(state.position, total);
  return { total, reviewed, remaining: total - reviewed };
}

/** Which side of the current card is shown: front first (R12.7), back after reveal (R12.8). */
export function visibleSide(state: SessionState): "front" | "back" | null {
  if (isComplete(state)) return null;
  return state.revealed ? "back" : "front";
}

/**
 * Chooses the cards of a session.
 * - "all": every card in the given order.
 * - "needs_review": cards whose most recent mark is "needs_review" (R12.11), in
 *   the order of `cards`. Cards without marks are excluded; marks for cards not
 *   in `cards` are ignored. Recency compares instants (Date.parse); when two
 *   marks tie, or either timestamp is unparsable, the later history entry wins.
 * An empty result means the session completes immediately (R12.13).
 */
export function selectCardsForSession(
  cards: readonly StudyCard[],
  history: readonly ReviewMark[],
  mode: StudyMode
): StudyCard[] {
  if (mode === "all") return [...cards];

  const latest = new Map<string, { mark: Mark; instant: number }>();
  for (const entry of history) {
    const instant = Date.parse(entry.markedAt);
    const previous = latest.get(entry.cardId);
    const isOlder =
      previous !== undefined &&
      !Number.isNaN(previous.instant) &&
      !Number.isNaN(instant) &&
      instant < previous.instant;
    if (!isOlder) latest.set(entry.cardId, { mark: entry.mark, instant });
  }

  const seen = new Set<string>();
  const selected: StudyCard[] = [];
  for (const card of cards) {
    if (seen.has(card.id)) continue;
    if (latest.get(card.id)?.mark === "needs_review") {
      seen.add(card.id);
      selected.push(card);
    }
  }
  return selected;
}
