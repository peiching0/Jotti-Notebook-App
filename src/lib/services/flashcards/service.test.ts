import { describe, it, expect } from "vitest";
import fc from "fast-check";
import type { AppError, Result } from "@/lib/core/result";
import {
  countCardsByDeck,
  createFlashcardService,
  sortDecks,
  type CardChanges,
  type FlashcardStore,
  type StoreError,
} from "./service";
import type { Deck, Flashcard, Mark, ReviewMark, StudyCard, StudyMode } from "./types";

const ME = "student-me";
const OTHER = "student-other";

const ID_MISSING = "88888888-8888-4888-8888-888888888888";

const DECK_NOT_ACCESSIBLE: AppError = {
  code: "not_authorized",
  message: "That deck is not accessible.",
  field: undefined,
};
const CARD_NOT_ACCESSIBLE: AppError = {
  code: "not_authorized",
  message: "That flashcard is not accessible.",
  field: undefined,
};

const MALFORMED_IDS = ["", "not-a-uuid", "123", "00000000-0000-4000-8000-00000000000g"];

function uuid(n: number): string {
  return `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
}

function valueOf<T>(result: Result<T>): T {
  if (!result.ok) throw new Error(`expected ok, got ${result.error.code}: ${result.error.message}`);
  return result.value;
}

function errorOf<T>(result: Result<T>): AppError {
  if (result.ok) throw new Error("expected an error result");
  return result.error;
}

interface StoredDeck extends Deck {
  owner: string;
}

interface StoredCard extends Flashcard {
  owner: string;
}

interface StoredMark {
  seq: number;
  cardId: string;
  owner: string;
  mark: Mark;
  markedAt: string;
}

/**
 * A faithful in-memory store for the signed-in student (ME). Rows owned by
 * OTHER are invisible, as under Row Level Security. A card can only be
 * inserted into a deck with the same owner (otherwise 23503, like the
 * composite foreign key), a mark only for a card ME owns (23503), and deleting
 * a deck cascades to its cards and their marks.
 *
 * `failWith` makes every call fail. `writes` records every mutating call.
 */
function makeStore(options: { failWith?: StoreError } = {}) {
  const decks: StoredDeck[] = [];
  const cards: StoredCard[] = [];
  const marks: StoredMark[] = [];
  const writes: string[] = [];
  const calls: string[] = [];
  const failure = options.failWith ?? null;
  const markListChunks: number[] = [];
  let counter = 0;

  const stamp = () => new Date(Date.UTC(2026, 0, 1, 0, 0, counter)).toISOString();

  function addDeck(name: string, owner: string = ME): StoredDeck {
    counter += 1;
    const deck: StoredDeck = { id: uuid(counter), name, createdAt: stamp(), owner };
    decks.push(deck);
    return deck;
  }

  function addCard(deckId: string, front: string, back: string, owner: string = ME): StoredCard {
    counter += 1;
    const card: StoredCard = { id: uuid(counter), deckId, front, back, createdAt: stamp(), owner };
    cards.push(card);
    return card;
  }

  function addMark(cardId: string, mark: Mark, owner: string = ME): StoredMark {
    counter += 1;
    const row: StoredMark = { seq: counter, cardId, owner, mark, markedAt: stamp() };
    marks.push(row);
    return row;
  }

  const visibleDecks = () => decks.filter((d) => d.owner === ME);
  const visibleCards = () => cards.filter((c) => c.owner === ME);

  const publicDeck = (d: StoredDeck): Deck => ({ id: d.id, name: d.name, createdAt: d.createdAt });
  const publicCard = (c: StoredCard): Flashcard => ({
    id: c.id,
    deckId: c.deckId,
    front: c.front,
    back: c.back,
    createdAt: c.createdAt,
  });

  const store: FlashcardStore = {
    async listDecks() {
      calls.push("listDecks");
      if (failure) return { data: null, error: failure };
      return { data: visibleDecks().map(publicDeck), error: null };
    },
    async listCardDeckIds() {
      calls.push("listCardDeckIds");
      if (failure) return { data: null, error: failure };
      return { data: visibleCards().map((c) => ({ deckId: c.deckId })), error: null };
    },
    async getDeck(deckId) {
      calls.push("getDeck");
      if (failure) return { deck: null, error: failure };
      const deck = visibleDecks().find((d) => d.id === deckId);
      return { deck: deck ? publicDeck(deck) : null, error: null };
    },
    async insertDeck(name) {
      calls.push("insertDeck");
      writes.push("insertDeck");
      if (failure) return { deck: null, error: failure };
      return { deck: publicDeck(addDeck(name)), error: null };
    },
    async updateDeck(deckId, name) {
      calls.push("updateDeck");
      writes.push("updateDeck");
      if (failure) return { deck: null, error: failure };
      const deck = visibleDecks().find((d) => d.id === deckId);
      if (!deck) return { deck: null, error: null };
      deck.name = name;
      return { deck: publicDeck(deck), error: null };
    },
    async deleteDeck(deckId) {
      calls.push("deleteDeck");
      writes.push("deleteDeck");
      if (failure) return { deleted: false, error: failure };
      const index = decks.findIndex((d) => d.id === deckId && d.owner === ME);
      if (index < 0) return { deleted: false, error: null };
      decks.splice(index, 1);
      for (let i = cards.length - 1; i >= 0; i -= 1) {
        if (cards[i].deckId !== deckId) continue;
        const cardId = cards[i].id;
        cards.splice(i, 1);
        for (let j = marks.length - 1; j >= 0; j -= 1) {
          if (marks[j].cardId === cardId) marks.splice(j, 1);
        }
      }
      return { deleted: true, error: null };
    },
    async listCards(deckId) {
      calls.push("listCards");
      if (failure) return { data: null, error: failure };
      const rows = visibleCards().filter((c) => c.deckId === deckId);
      return { data: rows.map(publicCard), error: null };
    },
    async insertCard(deckId, front, back) {
      calls.push("insertCard");
      writes.push("insertCard");
      if (failure) return { card: null, error: failure };
      if (!visibleDecks().some((d) => d.id === deckId)) {
        return { card: null, error: { code: "23503", message: "foreign key violation" } };
      }
      return { card: publicCard(addCard(deckId, front, back)), error: null };
    },
    async updateCard(cardId, changes: CardChanges) {
      calls.push("updateCard");
      writes.push("updateCard");
      if (failure) return { card: null, error: failure };
      const card = visibleCards().find((c) => c.id === cardId);
      if (!card) return { card: null, error: null };
      if (changes.front !== undefined) card.front = changes.front;
      if (changes.back !== undefined) card.back = changes.back;
      return { card: publicCard(card), error: null };
    },
    async deleteCard(cardId) {
      calls.push("deleteCard");
      writes.push("deleteCard");
      if (failure) return { deleted: false, error: failure };
      const index = cards.findIndex((c) => c.id === cardId && c.owner === ME);
      if (index < 0) return { deleted: false, error: null };
      cards.splice(index, 1);
      for (let j = marks.length - 1; j >= 0; j -= 1) {
        if (marks[j].cardId === cardId) marks.splice(j, 1);
      }
      return { deleted: true, error: null };
    },
    async listReviewMarks(cardIds) {
      calls.push("listReviewMarks");
      markListChunks.push(cardIds.length);
      if (failure) return { data: null, error: failure };
      const wanted = new Set(cardIds);
      const rows = marks
        .filter((m) => m.owner === ME && wanted.has(m.cardId))
        .sort((a, b) => (a.markedAt < b.markedAt ? -1 : a.markedAt > b.markedAt ? 1 : a.seq - b.seq));
      return {
        data: rows.map((m) => ({ cardId: m.cardId, mark: m.mark, markedAt: m.markedAt })),
        error: null,
      };
    },
    async insertMark(cardId, mark) {
      calls.push("insertMark");
      writes.push("insertMark");
      if (failure) return { error: failure };
      if (!visibleCards().some((c) => c.id === cardId)) {
        return { error: { code: "42501", message: "row-level security" } };
      }
      addMark(cardId, mark);
      return { error: null };
    },
  };

  return { store, decks, cards, marks, writes, calls, markListChunks, addDeck, addCard, addMark };
}

/**
 * A fake of the real selection rule: "all" keeps every card; "needs_review"
 * keeps cards whose most recent mark is needs_review. Records its arguments.
 */
function makeSelector() {
  const invocations: {
    cards: StudyCard[];
    history: ReviewMark[];
    mode: StudyMode;
  }[] = [];

  function selectCardsForSession(
    cards: readonly StudyCard[],
    history: readonly ReviewMark[],
    mode: StudyMode
  ): StudyCard[] {
    invocations.push({ cards: [...cards], history: [...history], mode });
    if (mode === "all") return [...cards];
    const latest = new Map<string, Mark>();
    for (const entry of [...history].sort((a, b) =>
      a.markedAt < b.markedAt ? -1 : a.markedAt > b.markedAt ? 1 : 0
    )) {
      latest.set(entry.cardId, entry.mark);
    }
    return cards.filter((c) => latest.get(c.id) === "needs_review");
  }

  return { selectCardsForSession, invocations };
}

function setup(options: { failWith?: StoreError } = {}) {
  const fake = makeStore(options);
  const selector = makeSelector();
  const service = createFlashcardService(fake.store, {
    selectCardsForSession: selector.selectCardsForSession,
  });
  return { ...fake, selector, service };
}

describe("deck names (R12.1, R12.2)", () => {
  it("accepts lengths 1 and 100 and rejects 0 and 101", async () => {
    const { service, decks } = setup();
    expect(valueOf(await service.createDeck("a")).name).toBe("a");
    expect(valueOf(await service.createDeck("a".repeat(100))).name).toHaveLength(100);
    expect(decks).toHaveLength(2);

    for (const bad of ["", "a".repeat(101)]) {
      const error = errorOf(await service.createDeck(bad));
      expect(error.code).toBe("validation");
      expect(error.field).toBe("name");
    }
    expect(decks).toHaveLength(2);
  });

  it("stores the trimmed name and judges length after trimming", async () => {
    const { service, decks } = setup();
    const deck = valueOf(await service.createDeck(`   ${"a".repeat(100)}  \n`));
    expect(deck.name).toBe("a".repeat(100));
    expect(decks[0].name).toBe("a".repeat(100));
  });

  it("rejects whitespace-only and non-string names without touching the store", async () => {
    const { service, calls } = setup();
    for (const bad of ["   ", "\t\n ", 42 as unknown as string]) {
      expect(errorOf(await service.createDeck(bad)).code).toBe("validation");
    }
    expect(calls).toEqual([]);
  });

  it("renames with the same rules and leaves the deck unchanged on rejection", async () => {
    const { service, addDeck, decks, writes } = setup();
    const deck = addDeck("Spanish");
    expect(valueOf(await service.renameDeck(deck.id, "  French ")).name).toBe("French");
    expect(decks[0].name).toBe("French");

    const writesBefore = writes.length;
    for (const bad of ["", "   ", "x".repeat(101)]) {
      const error = errorOf(await service.renameDeck(deck.id, bad));
      expect(error.code).toBe("validation");
      expect(error.field).toBe("name");
    }
    expect(decks[0].name).toBe("French");
    expect(writes).toHaveLength(writesBefore);
  });

  it("property: valid iff the trimmed length is 1..100", async () => {
    await fc.assert(
      fc.asyncProperty(fc.string({ maxLength: 130 }), async (name) => {
        const { service, decks } = setup();
        const trimmed = name.trim();
        const result = await service.createDeck(name);
        if (trimmed.length >= 1 && trimmed.length <= 100) {
          expect(valueOf(result).name).toBe(trimmed);
          expect(decks).toHaveLength(1);
        } else {
          expect(errorOf(result).code).toBe("validation");
          expect(decks).toHaveLength(0);
        }
      }),
      { numRuns: 60 }
    );
  });
});

describe("card text (R12.3, R12.4)", () => {
  it("accepts 1 and 1000 characters and rejects 0, 1001 and whitespace-only", async () => {
    const { service, addDeck, cards } = setup();
    const deck = addDeck("D");
    valueOf(await service.createCard(deck.id, "a", "b"));
    valueOf(await service.createCard(deck.id, "a".repeat(1000), "b".repeat(1000)));
    expect(cards).toHaveLength(2);

    const cases: [string, string, string][] = [
      ["", "b", "front"],
      ["   ", "b", "front"],
      ["a".repeat(1001), "b", "front"],
      ["a", "", "back"],
      ["a", " \n ", "back"],
      ["a", "b".repeat(1001), "back"],
    ];
    for (const [front, back, field] of cases) {
      const error = errorOf(await service.createCard(deck.id, front, back));
      expect(error.code).toBe("validation");
      expect(error.field).toBe(field);
    }
    expect(cards).toHaveLength(2);
  });

  it("validates both fields and reports front first when both are bad", async () => {
    const { service, addDeck } = setup();
    const deck = addDeck("D");
    expect(errorOf(await service.createCard(deck.id, "", "")).field).toBe("front");
  });

  it("stores trimmed text", async () => {
    const { service, addDeck, cards } = setup();
    const deck = addDeck("D");
    const card = valueOf(await service.createCard(deck.id, "  q ", "\n a  "));
    expect(card.front).toBe("q");
    expect(card.back).toBe("a");
    expect(cards[0].front).toBe("q");
  });

  it("validation failures never call the store", async () => {
    const { service, calls } = setup();
    await service.createCard(uuid(1), "", "b");
    await service.editCard(uuid(1), { front: "" });
    await service.editCard(uuid(1), {});
    expect(calls).toEqual([]);
  });

  it("edits only the provided fields and validates only those", async () => {
    const { service, addDeck, addCard } = setup();
    const deck = addDeck("D");
    const card = addCard(deck.id, "front", "back");

    expect(valueOf(await service.editCard(card.id, { front: " new " }))).toMatchObject({
      front: "new",
      back: "back",
    });
    expect(valueOf(await service.editCard(card.id, { back: "b2" }))).toMatchObject({
      front: "new",
      back: "b2",
    });
    expect(valueOf(await service.editCard(card.id, { front: "f3", back: "b3" }))).toMatchObject({
      front: "f3",
      back: "b3",
    });
  });

  it("rejects an invalid edit and leaves the card unchanged", async () => {
    const { service, addDeck, addCard, cards, writes } = setup();
    const deck = addDeck("D");
    const card = addCard(deck.id, "front", "back");

    const bad: [CardChanges, string][] = [
      [{ front: "" }, "front"],
      [{ back: "x".repeat(1001) }, "back"],
      [{ front: "ok", back: "   " }, "back"],
    ];
    for (const [patch, field] of bad) {
      const error = errorOf(await service.editCard(card.id, patch));
      expect(error.code).toBe("validation");
      expect(error.field).toBe(field);
    }
    expect(cards[0]).toMatchObject({ front: "front", back: "back" });
    expect(writes).toEqual([]);
  });

  it("rejects an empty patch", async () => {
    const { service, addDeck, addCard, calls } = setup();
    const deck = addDeck("D");
    const card = addCard(deck.id, "f", "b");
    const before = calls.length;
    expect(errorOf(await service.editCard(card.id, {})).code).toBe("validation");
    expect(errorOf(await service.editCard(card.id, { front: undefined })).code).toBe("validation");
    expect(calls).toHaveLength(before);
  });
});

describe("not accessible items (R12.6)", () => {
  it("deck operations report identical errors for missing, foreign and malformed ids", async () => {
    const { service, addDeck, addCard, decks, cards, writes } = setup();
    const foreign = addDeck("Theirs", OTHER);
    addCard(foreign.id, "f", "b", OTHER);
    const ids = [ID_MISSING, foreign.id, ...MALFORMED_IDS];

    for (const id of ids) {
      expect(errorOf(await service.renameDeck(id, "New"))).toEqual(DECK_NOT_ACCESSIBLE);
      expect(errorOf(await service.deleteDeck(id))).toEqual(DECK_NOT_ACCESSIBLE);
      expect(errorOf(await service.listCards(id))).toEqual(DECK_NOT_ACCESSIBLE);
      expect(errorOf(await service.createCard(id, "f", "b"))).toEqual(DECK_NOT_ACCESSIBLE);
      expect(errorOf(await service.startStudy(id, "all"))).toEqual(DECK_NOT_ACCESSIBLE);
      expect(errorOf(await service.startStudy(id, "needs_review"))).toEqual(DECK_NOT_ACCESSIBLE);
    }
    expect(decks.map((d) => d.name)).toEqual(["Theirs"]);
    expect(cards).toHaveLength(1);
    expect(writes.filter((w) => w !== "updateDeck" && w !== "deleteDeck" && w !== "insertCard")).toEqual([]);
  });

  it("card operations report identical errors for missing, foreign and malformed ids", async () => {
    const { service, addDeck, addCard, cards, marks } = setup();
    const foreignDeck = addDeck("Theirs", OTHER);
    const foreign = addCard(foreignDeck.id, "f", "b", OTHER);
    const ids = [ID_MISSING, foreign.id, ...MALFORMED_IDS];

    for (const id of ids) {
      expect(errorOf(await service.editCard(id, { front: "x" }))).toEqual(CARD_NOT_ACCESSIBLE);
      expect(errorOf(await service.deleteCard(id))).toEqual(CARD_NOT_ACCESSIBLE);
      expect(errorOf(await service.recordMark(id, "known"))).toEqual(CARD_NOT_ACCESSIBLE);
    }
    expect(cards).toHaveLength(1);
    expect(cards[0]).toMatchObject({ front: "f", back: "b" });
    expect(marks).toHaveLength(0);
  });

  it("never calls the store for malformed ids", async () => {
    const { service, calls } = setup();
    for (const id of MALFORMED_IDS) {
      await service.renameDeck(id, "x");
      await service.deleteDeck(id);
      await service.listCards(id);
      await service.createCard(id, "f", "b");
      await service.startStudy(id, "all");
      await service.editCard(id, { front: "x" });
      await service.deleteCard(id);
      await service.recordMark(id, "known");
    }
    expect(calls).toEqual([]);
  });

  it("a card created in another student's deck is rejected as the deck not accessible", async () => {
    const { service, addDeck, cards } = setup();
    const foreign = addDeck("Theirs", OTHER);
    expect(errorOf(await service.createCard(foreign.id, "f", "b"))).toEqual(DECK_NOT_ACCESSIBLE);
    expect(cards).toHaveLength(0);
  });
});

describe("deleting (R12.5)", () => {
  it("deleting a deck removes its cards and keeps other decks", async () => {
    const { service, addDeck, addCard, decks, cards } = setup();
    const a = addDeck("A");
    const b = addDeck("B");
    addCard(a.id, "1", "1");
    addCard(a.id, "2", "2");
    const kept = addCard(b.id, "3", "3");

    expect(valueOf(await service.deleteDeck(a.id))).toBeNull();
    expect(decks.map((d) => d.id)).toEqual([b.id]);
    expect(cards.map((c) => c.id)).toEqual([kept.id]);
    expect(errorOf(await service.deleteDeck(a.id))).toEqual(DECK_NOT_ACCESSIBLE);
  });

  it("deletes a single card", async () => {
    const { service, addDeck, addCard, cards } = setup();
    const deck = addDeck("A");
    const one = addCard(deck.id, "1", "1");
    const two = addCard(deck.id, "2", "2");
    expect(valueOf(await service.deleteCard(one.id))).toBeNull();
    expect(cards.map((c) => c.id)).toEqual([two.id]);
  });
});

describe("listing", () => {
  it("returns an empty list when there are no decks", async () => {
    const { service } = setup();
    expect(valueOf(await service.listDecks())).toEqual([]);
  });

  it("orders decks by name case-insensitively then id and counts cards", async () => {
    const { service, addDeck, addCard } = setup();
    const b = addDeck("banana");
    const a = addDeck("Apple");
    const a2 = addDeck("apple");
    const empty = addDeck("Cherry");
    addDeck("Theirs", OTHER);
    addCard(a.id, "1", "1");
    addCard(a.id, "2", "2");
    addCard(b.id, "3", "3");
    addCard(a2.id, "x", "x", OTHER);

    const list = valueOf(await service.listDecks());
    expect(list.map((d) => d.id)).toEqual([a.id, a2.id, b.id, empty.id]);
    expect(list.map((d) => d.cardCount)).toEqual([2, 0, 1, 0]);
  });

  it("lists the cards of an owned deck in creation order", async () => {
    const { service, addDeck, addCard } = setup();
    const deck = addDeck("D");
    const other = addDeck("E");
    const first = addCard(deck.id, "1", "1");
    addCard(other.id, "x", "x");
    const second = addCard(deck.id, "2", "2");
    const list = valueOf(await service.listCards(deck.id));
    expect(list.map((c) => c.id)).toEqual([first.id, second.id]);
    expect(valueOf(await service.listCards(other.id))).toHaveLength(1);
  });

  it("returns an empty list for an owned deck without cards", async () => {
    const { service, addDeck } = setup();
    const deck = addDeck("D");
    expect(valueOf(await service.listCards(deck.id))).toEqual([]);
  });

  it("countCardsByDeck and sortDecks are pure", () => {
    const counts = countCardsByDeck([{ deckId: "a" }, { deckId: "b" }, { deckId: "a" }]);
    expect(counts.get("a")).toBe(2);
    expect(counts.get("b")).toBe(1);
    expect(counts.get("c")).toBeUndefined();

    const decks: Deck[] = [
      { id: "2", name: "b", createdAt: "" },
      { id: "1", name: "B", createdAt: "" },
      { id: "3", name: "a", createdAt: "" },
    ];
    const sorted = sortDecks(decks);
    expect(sorted.map((d) => d.id)).toEqual(["3", "1", "2"]);
    expect(decks.map((d) => d.id)).toEqual(["2", "1", "3"]);
  });
});

describe("starting a study session (R12.6, R12.7, R12.11-R12.13)", () => {
  it("rejects an empty deck for both modes and starts no session", async () => {
    const { service, addDeck, selector } = setup();
    const deck = addDeck("Empty");
    for (const mode of ["all", "needs_review"] as const) {
      const error = errorOf(await service.startStudy(deck.id, mode));
      expect(error.code).toBe("validation");
      expect(error.message).toBe("This deck is empty. Add some flashcards before studying.");
      expect(error.field).toBe("deck");
    }
    expect(selector.invocations).toEqual([]);
  });

  it("returns every card in creation order for mode all, without loading marks", async () => {
    const { service, addDeck, addCard, selector, calls } = setup();
    const deck = addDeck("Spanish");
    const first = addCard(deck.id, "uno", "one");
    const second = addCard(deck.id, "dos", "two");
    const third = addCard(deck.id, "tres", "three");

    const start = valueOf(await service.startStudy(deck.id, "all"));
    expect(start.deckId).toBe(deck.id);
    expect(start.deckName).toBe("Spanish");
    expect(start.mode).toBe("all");
    expect(start.cards).toEqual([
      { id: first.id, front: "uno", back: "one" },
      { id: second.id, front: "dos", back: "two" },
      { id: third.id, front: "tres", back: "three" },
    ]);
    expect(selector.invocations).toHaveLength(1);
    expect(selector.invocations[0].mode).toBe("all");
    expect(calls).not.toContain("listReviewMarks");
  });

  it("passes the loaded history to the selector and returns its result", async () => {
    const { service, addDeck, addCard, addMark, selector } = setup();
    const deck = addDeck("D");
    const c1 = addCard(deck.id, "1", "1");
    const c2 = addCard(deck.id, "2", "2");
    addCard(deck.id, "3", "3");
    const m1 = addMark(c1.id, "needs_review");
    const m2 = addMark(c2.id, "known");

    const start = valueOf(await service.startStudy(deck.id, "needs_review"));
    expect(start.mode).toBe("needs_review");
    expect(start.cards.map((c) => c.id)).toEqual([c1.id]);

    const call = selector.invocations[0];
    expect(call.mode).toBe("needs_review");
    expect(call.cards.map((c) => c.id)).toHaveLength(3);
    expect(call.history).toEqual([
      { cardId: c1.id, mark: "needs_review", markedAt: m1.markedAt },
      { cardId: c2.id, mark: "known", markedAt: m2.markedAt },
    ]);
  });

  it("ignores marks on cards of other decks", async () => {
    const { service, addDeck, addCard, addMark, selector } = setup();
    const deck = addDeck("D");
    const other = addDeck("E");
    addCard(deck.id, "1", "1");
    const elsewhere = addCard(other.id, "x", "x");
    addMark(elsewhere.id, "needs_review");

    const start = valueOf(await service.startStudy(deck.id, "needs_review"));
    expect(start.cards).toEqual([]);
    expect(selector.invocations[0].history).toEqual([]);
  });

  it("returns ok with no cards when nothing needs review (R12.13)", async () => {
    const { service, addDeck, addCard, addMark } = setup();
    const deck = addDeck("D");
    const card = addCard(deck.id, "1", "1");
    addMark(card.id, "known");

    const start = valueOf(await service.startStudy(deck.id, "needs_review"));
    expect(start.cards).toEqual([]);
    expect(start.deckName).toBe("D");

    const unmarked = addDeck("U");
    addCard(unmarked.id, "1", "1");
    expect(valueOf(await service.startStudy(unmarked.id, "needs_review")).cards).toEqual([]);
  });

  it("rejects an invalid mode before touching the store", async () => {
    const { service, addDeck, calls } = setup();
    const deck = addDeck("D");
    for (const mode of ["", "ALL", "review", undefined, 3] as unknown[]) {
      const error = errorOf(await service.startStudy(deck.id, mode as StudyMode));
      expect(error.code).toBe("validation");
      expect(error.field).toBe("mode");
    }
    expect(calls).toEqual([]);
  });
});

describe("recording marks (R12.9)", () => {
  it("records a mark for an owned card", async () => {
    const { service, addDeck, addCard, marks } = setup();
    const deck = addDeck("D");
    const card = addCard(deck.id, "1", "1");
    expect(valueOf(await service.recordMark(card.id, "known"))).toBeNull();
    expect(marks).toHaveLength(1);
    expect(marks[0]).toMatchObject({ cardId: card.id, mark: "known" });
  });

  it("rejects an invalid mark without touching the store", async () => {
    const { service, addDeck, addCard, calls } = setup();
    const deck = addDeck("D");
    const card = addCard(deck.id, "1", "1");
    const before = calls.length;
    for (const mark of ["", "Known", "unknown", undefined, 1] as unknown[]) {
      const error = errorOf(await service.recordMark(card.id, mark as Mark));
      expect(error.code).toBe("validation");
      expect(error.field).toBe("mark");
    }
    expect(calls).toHaveLength(before);
  });

  it("a needs_review start reflects the latest mark", async () => {
    const { service, addDeck, addCard } = setup();
    const deck = addDeck("D");
    const a = addCard(deck.id, "a", "a");
    const b = addCard(deck.id, "b", "b");

    await service.recordMark(a.id, "needs_review");
    await service.recordMark(b.id, "needs_review");
    let start = valueOf(await service.startStudy(deck.id, "needs_review"));
    expect(start.cards.map((c) => c.id)).toEqual([a.id, b.id]);

    await service.recordMark(a.id, "known");
    start = valueOf(await service.startStudy(deck.id, "needs_review"));
    expect(start.cards.map((c) => c.id)).toEqual([b.id]);

    await service.recordMark(b.id, "known");
    start = valueOf(await service.startStudy(deck.id, "needs_review"));
    expect(start.cards).toEqual([]);

    await service.recordMark(a.id, "needs_review");
    start = valueOf(await service.startStudy(deck.id, "needs_review"));
    expect(start.cards.map((c) => c.id)).toEqual([a.id]);
  });

  it("deleting a card removes its marks from later sessions", async () => {
    const { service, addDeck, addCard, selector } = setup();
    const deck = addDeck("D");
    const gone = addCard(deck.id, "g", "g");
    addCard(deck.id, "k", "k");
    await service.recordMark(gone.id, "needs_review");
    valueOf(await service.deleteCard(gone.id));

    const start = valueOf(await service.startStudy(deck.id, "needs_review"));
    expect(start.cards).toEqual([]);
    expect(selector.invocations[0].history).toEqual([]);
  });
});

describe("store failures", () => {
  const failWith: StoreError = { code: "08006", message: "connection lost" };

  it("maps unexpected store errors to service_unavailable", async () => {
    const { service } = setup({ failWith });
    const results: Result<unknown>[] = [
      await service.createDeck("D"),
      await service.renameDeck(uuid(1), "D"),
      await service.deleteDeck(uuid(1)),
      await service.listDecks(),
      await service.listCards(uuid(1)),
      await service.createCard(uuid(1), "f", "b"),
      await service.editCard(uuid(1), { front: "f" }),
      await service.deleteCard(uuid(1)),
      await service.startStudy(uuid(1), "all"),
      await service.recordMark(uuid(1), "known"),
    ];
    for (const result of results) {
      expect(errorOf(result).code).toBe("service_unavailable");
    }
  });

  it("fails a needs_review start when the history cannot be loaded", async () => {
    const base = makeStore();
    const deck = base.addDeck("D");
    base.addCard(deck.id, "1", "1");
    const selector = makeSelector();
    const store: FlashcardStore = {
      ...base.store,
      async listReviewMarks() {
        return { data: null, error: failWith };
      },
    };
    const service = createFlashcardService(store, {
      selectCardsForSession: selector.selectCardsForSession,
    });
    expect(errorOf(await service.startStudy(deck.id, "needs_review")).code).toBe(
      "service_unavailable"
    );
    expect(selector.invocations).toEqual([]);
  });

  it("maps a check violation to validation", async () => {
    const { service } = setup({ failWith: { code: "23514", message: "check" } });
    expect(errorOf(await service.createDeck("D")).code).toBe("validation");
    expect(errorOf(await service.editCard(uuid(1), { front: "f" })).code).toBe("validation");
  });

  it("maps foreign-key and RLS errors on recordMark and createCard to not_authorized", async () => {
    for (const code of ["23503", "42501"]) {
      const { service } = setup({ failWith: { code, message: "denied" } });
      expect(errorOf(await service.recordMark(uuid(1), "known"))).toEqual(CARD_NOT_ACCESSIBLE);
      expect(errorOf(await service.createCard(uuid(1), "f", "b"))).toEqual(DECK_NOT_ACCESSIBLE);
    }
  });
});
