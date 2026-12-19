import { describe, it, expect } from "vitest";
import * as fc from "fast-check";
import type { Mark, ReviewMark, StudyCard } from "@/lib/services/flashcards/types";
import {
  counts,
  currentCard,
  isComplete,
  markCurrent,
  reveal,
  selectCardsForSession,
  startSession,
  visibleSide,
  type SessionState,
} from "./session";

function deepFreeze<T>(value: T): T {
  if (typeof value === "object" && value !== null && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value as Record<string, unknown>)) deepFreeze(child);
  }
  return value;
}

const markArb: fc.Arbitrary<Mark> = fc.constantFrom<Mark>("known", "needs_review");

const deckArb = (minLength: number): fc.Arbitrary<StudyCard[]> =>
  fc.uniqueArray(
    fc.record({
      id: fc.string({ minLength: 1, maxLength: 6 }),
      front: fc.string({ maxLength: 20 }),
      back: fc.string({ maxLength: 20 }),
    }),
    { minLength, maxLength: 8, selector: (c) => c.id }
  );

type Action = "reveal" | Mark;
const actionArb: fc.Arbitrary<Action> = fc.constantFrom<Action>("reveal", "known", "needs_review");

function card(id: string): StudyCard {
  return { id, front: `front ${id}`, back: `back ${id}` };
}

function review(cardId: string, mark: Mark, markedAt: string): ReviewMark {
  return { cardId, mark, markedAt };
}

// Feature: student-digital-notebook, Property 20: Study-session accounting
// Validates: Requirements 12.7, 12.8, 12.9, 12.10
describe("Property 20: Study-session accounting", () => {
  it("keeps accounting, order, reveal and marks consistent at every step", () => {
    fc.assert(
      fc.property(deckArb(1), fc.array(actionArb, { maxLength: 40 }), (deck, actions) => {
        const n = deck.length;
        let state: SessionState = startSession(deck);

        expect(visibleSide(state)).toBe("front");
        expect(currentCard(state)).toEqual(deck[0]);

        const presented: string[] = [];
        const expectedMarks: { cardId: string; mark: Mark }[] = [];
        let expectedPosition = 0;
        let expectedRevealed = false;

        const check = () => {
          const c = counts(state);
          expect(c.total).toBe(n);
          expect(c.reviewed + c.remaining).toBe(n);
          expect(c.reviewed).toBe(expectedPosition);
          expect(isComplete(state)).toBe(c.remaining === 0);
          expect(state.marks).toEqual(expectedMarks);
          if (expectedPosition < n) {
            expect(currentCard(state)).toEqual(deck[expectedPosition]);
            expect(visibleSide(state)).toBe(expectedRevealed ? "back" : "front");
          } else {
            expect(currentCard(state)).toBeNull();
            expect(visibleSide(state)).toBeNull();
          }
        };

        const recordPresented = () => {
          const current = currentCard(state);
          if (current !== null) presented.push(current.id);
        };

        recordPresented();
        check();

        for (const action of actions) {
          const before = state;
          const wasComplete = expectedPosition >= n;
          const currentBefore = currentCard(state);

          if (action === "reveal") {
            state = reveal(state);
            if (!wasComplete) expectedRevealed = true;
          } else {
            state = markCurrent(state, action);
            if (!wasComplete) {
              expectedMarks.push({ cardId: deck[expectedPosition].id, mark: action });
              expect(currentBefore?.id).toBe(deck[expectedPosition].id);
              expectedPosition++;
              expectedRevealed = false;
              recordPresented();
            }
          }

          if (wasComplete) expect(state).toEqual(before);
          check();
        }

        // Each presented card appears at most once, in deck order.
        expect(presented).toEqual(deck.slice(0, presented.length).map((c) => c.id));
        if (expectedPosition >= n) expect(presented).toEqual(deck.map((c) => c.id));
      })
    );
  });

  it("completes after exactly N marks regardless of interleaved reveals", () => {
    fc.assert(
      fc.property(
        deckArb(1),
        fc.array(markArb, { minLength: 8, maxLength: 8 }),
        fc.array(fc.nat({ max: 3 }), { minLength: 8, maxLength: 8 }),
        (deck, marks, revealsBefore) => {
          let state = startSession(deck);
          for (let i = 0; i < deck.length; i++) {
            expect(isComplete(state)).toBe(false);
            for (let r = 0; r < revealsBefore[i]; r++) state = reveal(state);
            state = markCurrent(state, marks[i]);
          }
          expect(isComplete(state)).toBe(true);
          expect(counts(state)).toEqual({ total: deck.length, reviewed: deck.length, remaining: 0 });
          expect(state.marks.map((m) => m.cardId)).toEqual(deck.map((c) => c.id));
        }
      )
    );
  });
});

// Feature: student-digital-notebook, Property 21: Needs-review session selection
// Validates: Requirements 12.11, 12.13
describe("Property 21: Needs-review session selection", () => {
  it("selects exactly the cards whose most recent mark is needs_review, in deck order", () => {
    fc.assert(
      fc.property(
        deckArb(0),
        fc.array(
          fc.record({
            idx: fc.nat({ max: 10 }), // indices beyond the deck are marks for unknown cards
            mark: markArb,
            t: fc.integer({ min: 0, max: 5 }), // small range forces equal timestamps
          }),
          { maxLength: 30 }
        ),
        (deck, rawMarks) => {
          const idFor = (i: number) => (i < deck.length ? deck[i].id : `unknown-${i}`);
          const history: ReviewMark[] = rawMarks.map((m) =>
            review(idFor(m.idx), m.mark, new Date(Date.UTC(2024, 0, 1) + m.t * 1000).toISOString())
          );

          // Independent oracle: sort by (instant, index), take the last mark per card.
          const sorted = history
            .map((h, index) => ({ h, index, instant: Date.parse(h.markedAt) }))
            .sort((a, b) => a.instant - b.instant || a.index - b.index);
          const lastMark = new Map<string, Mark>();
          for (const s of sorted) lastMark.set(s.h.cardId, s.h.mark);
          const expected = deck.filter((c) => lastMark.get(c.id) === "needs_review");

          const selected = selectCardsForSession(deck, history, "needs_review");
          expect(selected).toEqual(expected);
          expect(new Set(selected.map((c) => c.id)).size).toBe(selected.length);

          expect(selectCardsForSession(deck, history, "all")).toEqual(deck);

          const session = startSession(selected);
          if (selected.length === 0) {
            expect(selected).toEqual([]);
            expect(isComplete(session)).toBe(true);
            expect(counts(session)).toEqual({ total: 0, reviewed: 0, remaining: 0 });
            expect(currentCard(session)).toBeNull();
          }
        }
      )
    );
  });

  it("returns [] when nothing qualifies and completes the session immediately", () => {
    const deck = [card("a"), card("b")];
    const cases: ReviewMark[][] = [[], [review("a", "known", "2024-01-01T00:00:00.000Z")]];
    for (const history of cases) {
      expect(selectCardsForSession(deck, history, "needs_review")).toEqual([]);
    }
    expect(selectCardsForSession([], [review("a", "needs_review", "2024-01-01T00:00:00.000Z")], "needs_review")).toEqual([]);

    const empty = startSession([]);
    expect(isComplete(empty)).toBe(true);
    expect(counts(empty)).toEqual({ total: 0, reviewed: 0, remaining: 0 });
    expect(currentCard(empty)).toBeNull();
    expect(visibleSide(empty)).toBeNull();
  });
});

describe("selectCardsForSession examples", () => {
  const deck = [card("a"), card("b"), card("c")];

  it("excludes a card marked needs_review and then known; includes known then needs_review", () => {
    const history = [
      review("a", "needs_review", "2024-01-01T00:00:00.000Z"),
      review("a", "known", "2024-01-02T00:00:00.000Z"),
      review("b", "known", "2024-01-01T00:00:00.000Z"),
      review("b", "needs_review", "2024-01-02T00:00:00.000Z"),
    ];
    expect(selectCardsForSession(deck, history, "needs_review").map((c) => c.id)).toEqual(["b"]);
  });

  it("uses the instant, not array order, when timestamps differ", () => {
    const history = [
      review("a", "known", "2024-01-02T00:00:00.000Z"),
      review("a", "needs_review", "2024-01-01T00:00:00.000Z"),
    ];
    expect(selectCardsForSession(deck, history, "needs_review")).toEqual([]);
  });

  it("compares different formats of the same instant as equal (later entry wins)", () => {
    const history = [
      review("a", "needs_review", "2024-01-01T01:00:00+01:00"),
      review("a", "known", "2024-01-01T00:00:00.000Z"),
      review("b", "known", "2024-01-01T00:00:00.000Z"),
      review("b", "needs_review", "2024-01-01T01:00:00+01:00"),
    ];
    expect(selectCardsForSession(deck, history, "needs_review").map((c) => c.id)).toEqual(["b"]);
  });

  it("lets the later entry win on equal timestamps", () => {
    const t = "2024-01-01T00:00:00.000Z";
    expect(
      selectCardsForSession(deck, [review("a", "known", t), review("a", "needs_review", t)], "needs_review").map((c) => c.id)
    ).toEqual(["a"]);
    expect(
      selectCardsForSession(deck, [review("a", "needs_review", t), review("a", "known", t)], "needs_review")
    ).toEqual([]);
  });

  it("lets the later entry win when a timestamp is unparsable", () => {
    const good = "2024-01-01T00:00:00.000Z";
    expect(
      selectCardsForSession(deck, [review("a", "known", good), review("a", "needs_review", "not a date")], "needs_review").map((c) => c.id)
    ).toEqual(["a"]);
    expect(
      selectCardsForSession(deck, [review("a", "needs_review", "not a date"), review("a", "known", good)], "needs_review")
    ).toEqual([]);
  });

  it("ignores marks for cards not in the deck and keeps deck order", () => {
    const history = [
      review("zzz", "needs_review", "2024-01-01T00:00:00.000Z"),
      review("c", "needs_review", "2024-01-01T00:00:00.000Z"),
      review("a", "needs_review", "2024-01-02T00:00:00.000Z"),
    ];
    expect(selectCardsForSession(deck, history, "needs_review").map((c) => c.id)).toEqual(["a", "c"]);
  });

  it("mode all returns every card in order, as a new array", () => {
    const result = selectCardsForSession(deck, [], "all");
    expect(result).toEqual(deck);
    expect(result).not.toBe(deck);
  });
});

describe("session transitions examples", () => {
  const deck = [card("a"), card("b")];

  it("transitions visibleSide front -> back -> front on the next card -> null", () => {
    let s = startSession(deck);
    expect(visibleSide(s)).toBe("front");
    s = reveal(s);
    expect(visibleSide(s)).toBe("back");
    s = markCurrent(s, "known");
    expect(visibleSide(s)).toBe("front");
    expect(currentCard(s)?.id).toBe("b");
    s = markCurrent(s, "needs_review");
    expect(visibleSide(s)).toBeNull();
    expect(s.marks).toEqual([
      { cardId: "a", mark: "known" },
      { cardId: "b", mark: "needs_review" },
    ]);
  });

  it("reveal is idempotent and marking does not require a reveal", () => {
    const s0 = startSession(deck);
    const s1 = reveal(s0);
    expect(reveal(s1)).toBe(s1);
    expect(reveal(s1)).toEqual(s1);
    const s2 = markCurrent(s0, "known");
    expect(s2.position).toBe(1);
    expect(s2.revealed).toBe(false);
  });

  it("is a no-op after completion", () => {
    let s = startSession([card("a")]);
    s = markCurrent(s, "known");
    expect(isComplete(s)).toBe(true);
    expect(reveal(s)).toEqual(s);
    expect(markCurrent(s, "needs_review")).toEqual(s);
    expect(counts(s)).toEqual({ total: 1, reviewed: 1, remaining: 0 });
  });

  it("never mutates frozen inputs or states", () => {
    const frozenDeck = deepFreeze([card("a"), card("b"), card("c")]);
    const history = deepFreeze([
      review("a", "needs_review", "2024-01-01T00:00:00.000Z"),
      review("b", "known", "2024-01-01T00:00:00.000Z"),
    ]);
    expect(() => selectCardsForSession(frozenDeck, history, "needs_review")).not.toThrow();
    expect(() => selectCardsForSession(frozenDeck, history, "all")).not.toThrow();

    let s = deepFreeze(startSession(frozenDeck));
    expect(() => {
      s = deepFreeze(reveal(s));
      s = deepFreeze(reveal(s));
      s = deepFreeze(markCurrent(s, "known"));
      s = deepFreeze(markCurrent(s, "needs_review"));
      s = deepFreeze(markCurrent(s, "known"));
      s = deepFreeze(markCurrent(s, "known"));
      s = deepFreeze(reveal(s));
      counts(s);
      currentCard(s);
      visibleSide(s);
    }).not.toThrow();
    expect(s.marks).toHaveLength(3);
  });

  it("startSession does not alias the input array", () => {
    const input = [card("a")];
    const s = startSession(input);
    input.push(card("b"));
    expect(s.cards).toHaveLength(1);
  });
});
