import { describe, it, expect } from "vitest";
import fc from "fast-check";
import { type Result, ok, err } from "@/lib/core/result";
import type { DocNode } from "@/lib/core/doc";
import type { ApplyOrganizationRequest, SaveFlashcardsRequest } from "@/lib/ai/types";
import { createApplyService, type ApplyPorts } from "./apply";

// ---------------------------------------------------------------------------
// Faithful in-memory fakes of the four services
// ---------------------------------------------------------------------------

const ME = "student-me";
const OTHER = "student-other";

function uuid(n: number): string {
  return `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
}

const OWNED = uuid(1);
const NOT_MINE = uuid(2);
const MISSING = uuid(99);

interface FakePage {
  owner: string;
  version: number;
  content: unknown;
  subjectId: string | null;
  tagIds: string[];
}

interface World {
  pages: Map<string, FakePage>;
  subjects: { id: string; name: string }[];
  tags: { id: string; name: string }[];
  decks: { id: string; name: string; cards: { front: string; back: string }[] }[];
  nextId: number;
  /** Hooks for failure injection. */
  beforeSave?: (page: FakePage) => void;
  failSubjectAssign?: boolean;
  failCardAt?: number;
  throwOnDeleteDeck?: boolean;
  cardCalls: number;
  deleteDeckCalls: number;
}

function makeWorld(subjects: string[] = [], tags: string[] = []): World {
  const world: World = {
    pages: new Map(),
    subjects: [],
    tags: [],
    decks: [],
    nextId: 1000,
    cardCalls: 0,
    deleteDeckCalls: 0,
  };
  world.pages.set(OWNED, { owner: ME, version: 1, content: { md: "original" }, subjectId: null, tagIds: [] });
  world.pages.set(NOT_MINE, { owner: OTHER, version: 1, content: { md: "theirs" }, subjectId: null, tagIds: [] });
  for (const name of subjects) world.subjects.push({ id: uuid(world.nextId++), name });
  for (const name of tags) world.tags.push({ id: uuid(world.nextId++), name });
  return world;
}

const snapshot = (world: World) =>
  JSON.stringify({ pages: [...world.pages], subjects: world.subjects, tags: world.tags, decks: world.decks });

const lower = (s: string) => s.toLowerCase();

function lengthError<T>(field: string, max: number): Result<T> {
  return err("validation", `Name must be between 1 and ${max} characters.`, field);
}

/** A fake doc: the markdown itself, so the test can see what was converted. */
const BAD_MARKDOWN = "bad\u0000markdown";
function fakeMarkdownToDoc(markdown: string): Result<DocNode> {
  if (markdown.includes("\u0000")) return err("validation", "The Markdown is not valid.", "content");
  return ok({ md: markdown } as unknown as DocNode);
}

function makePorts(world: World, options: { editorSeesAllPages?: boolean; withUser?: boolean } = {}): ApplyPorts {
  const withUser = options.withUser ?? false;
  return {
    subjects: {
      async list() {
        return ok(world.subjects.map((s) => ({ ...s })));
      },
      async create(input) {
        const name = typeof input.name === "string" ? input.name.trim() : "";
        if (name.length < 1 || name.length > 100) return lengthError("name", 100);
        if (world.subjects.some((s) => lower(s.name) === lower(name))) {
          return err("validation", "A subject with that name already exists.", "name");
        }
        const subject = { id: uuid(world.nextId++), name };
        world.subjects.push(subject);
        return ok({ ...subject });
      },
      async assignPage(pageId, subjectId) {
        const page = world.pages.get(pageId);
        if (!page || page.owner !== ME) return err("not_authorized", "That page is not accessible.");
        if (world.failSubjectAssign) return err("service_unavailable", "Could not assign the subject.");
        if (subjectId !== null && !world.subjects.some((s) => s.id === subjectId)) {
          return err("not_authorized", "That subject is not accessible.");
        }
        page.subjectId = subjectId;
        page.version += 1; // adversarial: filing a page may bump its version
        return ok(null);
      },
    },
    tags: {
      async listTags() {
        return ok(world.tags.map((t) => ({ ...t })));
      },
      async createTag(rawName) {
        const name = rawName.trim();
        if (name.length < 1 || name.length > 50) return lengthError("name", 50);
        if (world.tags.some((t) => lower(t.name) === lower(name))) {
          return err("validation", "A tag with that name already exists.", "name");
        }
        const tag = { id: uuid(world.nextId++), name };
        world.tags.push(tag);
        return ok({ ...tag });
      },
      async associate(tagId, _type, pageId) {
        const page = world.pages.get(pageId);
        if (!page || page.owner !== ME) return err("not_authorized", "That item is not accessible.");
        if (!world.tags.some((t) => t.id === tagId)) return err("not_found", "That tag could not be found.");
        if (!page.tagIds.includes(tagId)) page.tagIds.push(tagId);
        return ok(null);
      },
    },
    editor: {
      async loadContent(pageId) {
        const page = world.pages.get(pageId);
        if (!page) return err("not_authorized", "That page is not accessible.");
        if (page.owner !== ME && !options.editorSeesAllPages) {
          return err("not_authorized", "That page is not accessible.");
        }
        return ok({ ownerId: page.owner, version: page.version });
      },
      async saveContent(pageId, content, expectedVersion) {
        const page = world.pages.get(pageId);
        if (!page || page.owner !== ME) return err("not_authorized", "That page is not accessible.");
        world.beforeSave?.(page);
        if (expectedVersion !== undefined && page.version !== expectedVersion) {
          return err("conflict", "This page was changed somewhere else.");
        }
        page.content = content;
        page.version += 1;
        return ok({ version: page.version });
      },
    },
    flashcards: {
      async createDeck(rawName) {
        const name = rawName.trim();
        if (name.length < 1 || name.length > 100) return lengthError("name", 100);
        const deck = { id: uuid(world.nextId++), name, cards: [] };
        world.decks.push(deck);
        return ok({ id: deck.id, name: deck.name });
      },
      async createCard(deckId, rawFront, rawBack) {
        world.cardCalls += 1;
        const deck = world.decks.find((d) => d.id === deckId);
        if (!deck) return err("not_authorized", "That deck is not accessible.");
        if (world.failCardAt !== undefined && world.cardCalls === world.failCardAt) {
          return err("service_unavailable", "Could not save the card.");
        }
        const front = rawFront.trim();
        const back = rawBack.trim();
        if (front.length < 1 || front.length > 1000) return lengthError("front", 1000);
        if (back.length < 1 || back.length > 1000) return lengthError("back", 1000);
        deck.cards.push({ front, back });
        return ok({});
      },
      async deleteDeck(deckId) {
        world.deleteDeckCalls += 1;
        if (world.throwOnDeleteDeck) throw new Error("delete failed");
        world.decks = world.decks.filter((d) => d.id !== deckId);
        return ok(null);
      },
    },
    markdownToDoc: fakeMarkdownToDoc,
    ...(withUser ? { currentUserId: async () => ME } : {}),
  };
}

// ---------------------------------------------------------------------------
// Property 34
// ---------------------------------------------------------------------------

// Feature: student-digital-notebook, Property 34: Applying AI organizer suggestions
// Validates: Requirements 18.3
describe("Property 34: Applying AI organizer suggestions", () => {
  const SUBJECT_POOL = ["Maths", "Biology", "History"];
  const TAG_POOL = ["exam", "Bio", "lab"];
  const LONG_SUBJECT = "s".repeat(101);
  const LONG_TAG = "t".repeat(51);

  const caseVariant = (name: string, mode: number) =>
    mode === 0 ? name : mode === 1 ? name.toUpperCase() : mode === 2 ? name.toLowerCase() : `  ${name}  `;

  const subjectArb = fc.oneof(
    fc.constantFrom<string | null | undefined>(undefined, null, "", "   ", LONG_SUBJECT, "Chemistry", " Physics "),
    fc
      .record({ name: fc.constantFrom(...SUBJECT_POOL), mode: fc.nat(3) })
      .map(({ name, mode }) => caseVariant(name, mode))
  );

  const tagNameArb = fc.oneof(
    fc.constantFrom("", "   ", LONG_TAG, "new-tag", "Other", "x"),
    fc
      .record({ name: fc.constantFrom(...TAG_POOL), mode: fc.nat(3) })
      .map(({ name, mode }) => caseVariant(name, mode)),
    fc.string({ minLength: 1, maxLength: 8 })
  );
  const tagsArb = fc.oneof(fc.constant(undefined), fc.array(tagNameArb, { maxLength: 14 }));

  const markdownArb = fc.constantFrom<string | null | undefined>(
    undefined,
    null,
    "",
    "  \n ",
    "# Heading\n\n- one\n- two",
    "  padded text  ",
    BAD_MARKDOWN
  );

  const ownershipArb = fc.constantFrom<"owned" | "other" | "missing" | "malformed">(
    "owned",
    "other",
    "missing",
    "malformed"
  );

  it("applies each accepted valid part once, reports invalid parts as failed, skips omitted ones, and applies nothing to a page that is not owned", async () => {
    await fc.assert(
      fc.asyncProperty(
        ownershipArb,
        subjectArb,
        tagsArb,
        markdownArb,
        fc.subarray(SUBJECT_POOL),
        fc.subarray(TAG_POOL),
        async (ownership, subject, tags, markdown, existingSubjects, existingTags) => {
          const world = makeWorld(existingSubjects, existingTags);
          const pageId =
            ownership === "owned" ? OWNED : ownership === "other" ? NOT_MINE : ownership === "missing" ? MISSING : "nope";
          const service = createApplyService(makePorts(world));
          const before = snapshot(world);
          const request: ApplyOrganizationRequest = { pageId, subject, tags, structuredMarkdown: markdown };

          const result = await service.applyOrganization(request);

          if (ownership !== "owned") {
            expect(result.ok).toBe(false);
            if (!result.ok) {
              expect(result.error.code).toBe("not_authorized");
              expect(result.error.message).toBe("That page is not accessible.");
            }
            expect(snapshot(world)).toBe(before);
            return;
          }

          expect(result.ok).toBe(true);
          if (!result.ok) return;
          const { subject: subjectOutcome, tags: tagOutcomes, content } = result.value;
          const page = world.pages.get(OWNED)!;

          // Subject
          const subjectName = typeof subject === "string" ? subject.trim() : "";
          if (subjectName === "") {
            expect(subjectOutcome).toEqual({ status: "skipped" });
            expect(page.subjectId).toBeNull();
            expect(world.subjects.map((s) => s.name)).toEqual(existingSubjects);
          } else if (subjectName.length > 100) {
            expect(subjectOutcome.status).toBe("failed");
            expect(page.subjectId).toBeNull();
            expect(world.subjects.map((s) => s.name)).toEqual(existingSubjects);
          } else {
            expect(subjectOutcome).toEqual({ status: "applied" });
            const matches = world.subjects.filter((s) => lower(s.name) === lower(subjectName));
            expect(matches).toHaveLength(1); // reused when it existed, else created once
            expect(page.subjectId).toBe(matches[0].id);
            const existed = existingSubjects.some((n) => lower(n) === lower(subjectName));
            expect(world.subjects).toHaveLength(existingSubjects.length + (existed ? 0 : 1));
          }

          // Tags: trimmed, de-duplicated case-insensitively, first 10 considered
          const expectedNames: string[] = [];
          const seen = new Set<string>();
          for (const raw of tags ?? []) {
            const name = raw.trim();
            if (seen.has(lower(name))) continue;
            seen.add(lower(name));
            expectedNames.push(name);
          }
          expect(tagOutcomes.map((t) => t.name)).toEqual(expectedNames);
          const attached: string[] = [];
          expectedNames.forEach((name, index) => {
            const outcome = tagOutcomes[index];
            const valid = index < 10 && name.length >= 1 && name.length <= 50;
            expect(outcome.ok).toBe(valid);
            if (valid) {
              attached.push(name);
              expect(outcome.message).toBeUndefined();
            } else {
              expect(typeof outcome.message).toBe("string");
            }
          });
          // Every valid tag is associated exactly once, and no tag name is duplicated.
          expect(page.tagIds).toHaveLength(attached.length);
          expect(new Set(page.tagIds).size).toBe(page.tagIds.length);
          for (const name of attached) {
            const tag = world.tags.find((t) => lower(t.name) === lower(name));
            expect(tag).toBeDefined();
            expect(page.tagIds).toContain(tag!.id);
          }
          const tagKeys = world.tags.map((t) => lower(t.name));
          expect(new Set(tagKeys).size).toBe(tagKeys.length);
          // Tags that were not accepted were not created.
          for (const tag of world.tags) {
            const wasThere = existingTags.includes(tag.name);
            if (!wasThere) expect(attached.some((n) => lower(n) === lower(tag.name))).toBe(true);
          }

          // Content
          const markdownText = typeof markdown === "string" ? markdown.trim() : "";
          if (markdownText === "") {
            expect(content).toEqual({ status: "skipped" });
            expect(page.content).toEqual({ md: "original" });
          } else if (markdownText.includes("\u0000")) {
            expect(content.status).toBe("failed");
            expect(page.content).toEqual({ md: "original" });
          } else {
            expect(content).toEqual({ status: "applied" });
            expect(page.content).toEqual({ md: markdownText });
          }

          // The other page is never touched.
          expect(world.pages.get(NOT_MINE)).toEqual({
            owner: OTHER,
            version: 1,
            content: { md: "theirs" },
            subjectId: null,
            tagIds: [],
          });
        }
      ),
      { numRuns: 200 }
    );
  });

  it("applies nothing when the page is not accessible, whatever was accepted", async () => {
    for (const pageId of [NOT_MINE, MISSING, "not-a-uuid", ""]) {
      const world = makeWorld(["Maths"], ["exam"]);
      const before = snapshot(world);
      const result = await createApplyService(makePorts(world)).applyOrganization({
        pageId,
        subject: "Maths",
        tags: ["exam", "new"],
        structuredMarkdown: "# x",
      });
      expect(result).toEqual({
        ok: false,
        error: { code: "not_authorized", message: "That page is not accessible.", field: "pageId" },
      });
      expect(snapshot(world)).toBe(before);
    }
  });

  it("owner only: a page the editor can load for someone else is still rejected", async () => {
    const world = makeWorld();
    const before = snapshot(world);
    const ports = makePorts(world, { editorSeesAllPages: true, withUser: true });
    const result = await createApplyService(ports).applyOrganization({
      pageId: NOT_MINE,
      subject: "Maths",
      tags: ["exam"],
      structuredMarkdown: "# x",
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("not_authorized");
    expect(snapshot(world)).toBe(before);
  });

  it("a failed subject does not block the tags and the content", async () => {
    const world = makeWorld(["Maths"]);
    world.failSubjectAssign = true;
    const result = await createApplyService(makePorts(world)).applyOrganization({
      pageId: OWNED,
      subject: "Maths",
      tags: ["exam"],
      structuredMarkdown: "# Notes",
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.subject).toEqual({ status: "failed", message: "Could not assign the subject." });
    expect(result.value.tags).toEqual([{ name: "exam", ok: true }]);
    expect(result.value.content).toEqual({ status: "applied" });
    expect(world.pages.get(OWNED)!.content).toEqual({ md: "# Notes" });
  });

  it("a concurrent edit is a conflict: the content part fails and the page is not overwritten", async () => {
    const world = makeWorld();
    world.beforeSave = (page) => {
      page.version += 1;
      page.content = { md: "edited elsewhere" };
      world.beforeSave = undefined;
    };
    const result = await createApplyService(makePorts(world)).applyOrganization({
      pageId: OWNED,
      subject: "Biology",
      tags: ["bio"],
      structuredMarkdown: "# Mine",
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.content).toEqual({
      status: "failed",
      message: "This page was changed somewhere else.",
    });
    expect(world.pages.get(OWNED)!.content).toEqual({ md: "edited elsewhere" });
    expect(result.value.subject).toEqual({ status: "applied" });
    expect(result.value.tags).toEqual([{ name: "bio", ok: true }]);
  });

  it("reports an empty request as all skipped and changes nothing", async () => {
    const world = makeWorld(["Maths"], ["exam"]);
    const before = snapshot(world);
    const result = await createApplyService(makePorts(world)).applyOrganization({ pageId: OWNED });
    expect(result).toEqual({
      ok: true,
      value: { subject: { status: "skipped" }, tags: [], content: { status: "skipped" } },
    });
    expect(snapshot(world)).toBe(before);
  });

  it("reuses an existing tag case-insensitively and associates it once", async () => {
    const world = makeWorld([], ["Exam"]);
    const result = await createApplyService(makePorts(world)).applyOrganization({
      pageId: OWNED,
      tags: ["exam", "EXAM", " Exam "],
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.tags).toEqual([{ name: "exam", ok: true }]);
    expect(world.tags.map((t) => t.name)).toEqual(["Exam"]);
    expect(world.pages.get(OWNED)!.tagIds).toEqual([world.tags[0].id]);
  });
});

// ---------------------------------------------------------------------------
// Property 35
// ---------------------------------------------------------------------------

// Feature: student-digital-notebook, Property 35: Saving AI-generated flashcards as a deck
// Validates: Requirements 18.5
describe("Property 35: Saving AI-generated flashcards as a deck", () => {
  const textArb = fc.constantFrom(
    "",
    "   ",
    "\n\t",
    "ok",
    "  padded  ",
    "What is ATP?",
    "a".repeat(1000),
    ` ${"a".repeat(1000)} `,
    "a".repeat(1001)
  );
  const cardArb = fc.record({ front: textArb, back: textArb });
  const deckNameArb = fc.constantFrom(
    "Biology",
    "  Padded deck  ",
    "d".repeat(100),
    ` ${"d".repeat(100)} `,
    "",
    "   ",
    "d".repeat(101)
  );

  const validText = (s: string) => s.trim().length >= 1 && s.trim().length <= 1000;

  it("creates exactly one deck holding exactly the valid cards in order, reports the rest, and creates nothing when nothing is saveable", async () => {
    await fc.assert(
      fc.asyncProperty(deckNameArb, fc.array(cardArb, { maxLength: 12 }), async (deckName, cards) => {
        const world = makeWorld();
        const service = createApplyService(makePorts(world));
        const request: SaveFlashcardsRequest = { deckName, cards };

        const result = await service.saveFlashcardDeck(request);

        const nameOk = deckName.trim().length >= 1 && deckName.trim().length <= 100;
        const validCards = cards.filter((c) => validText(c.front) && validText(c.back));

        if (!nameOk) {
          expect(result.ok).toBe(false);
          if (!result.ok) {
            expect(result.error.code).toBe("validation");
            expect(result.error.field).toBe("deckName");
          }
          expect(world.decks).toHaveLength(0);
          return;
        }
        if (validCards.length === 0) {
          expect(result.ok).toBe(false);
          if (!result.ok) {
            expect(result.error.code).toBe("validation");
            expect(result.error.message).toBe("There are no valid flashcards to save.");
            expect(result.error.field).toBe("cards");
          }
          expect(world.decks).toHaveLength(0);
          return;
        }

        expect(result.ok).toBe(true);
        if (!result.ok) return;
        expect(world.decks).toHaveLength(1);
        const deck = world.decks[0];
        expect(deck.name).toBe(deckName.trim());
        expect(deck.cards).toEqual(validCards.map((c) => ({ front: c.front.trim(), back: c.back.trim() })));
        expect(result.value).toMatchObject({
          deckId: deck.id,
          deckName: deckName.trim(),
          saved: validCards.length,
        });
        const invalidIndexes = cards
          .map((c, index) => (validText(c.front) && validText(c.back) ? -1 : index))
          .filter((index) => index >= 0);
        expect(result.value.rejected.map((r) => r.index)).toEqual(invalidIndexes);
        for (const rejected of result.value.rejected) {
          expect(typeof rejected.message).toBe("string");
          expect(rejected.message.length).toBeGreaterThan(0);
        }
        expect(result.value.saved + result.value.rejected.length).toBe(cards.length);
      }),
      { numRuns: 200 }
    );
  });

  it("deletes the deck when a card fails to save after the deck exists", async () => {
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: 1, max: 6 }), fc.integer({ min: 1, max: 6 }), async (count, failAt) => {
        fc.pre(failAt <= count);
        const world = makeWorld();
        world.failCardAt = failAt;
        const cards = Array.from({ length: count }, (_v, i) => ({ front: `Q${i}`, back: `A${i}` }));
        const result = await createApplyService(makePorts(world)).saveFlashcardDeck({
          deckName: "Deck",
          cards,
        });
        expect(result).toEqual({
          ok: false,
          error: { code: "service_unavailable", message: "Could not save the card.", field: undefined },
        });
        expect(world.decks).toHaveLength(0);
        expect(world.deleteDeckCalls).toBe(1);
      })
    );
  });

  it("still reports the original failure when deleting the deck also fails", async () => {
    const world = makeWorld();
    world.failCardAt = 2;
    world.throwOnDeleteDeck = true;
    const result = await createApplyService(makePorts(world)).saveFlashcardDeck({
      deckName: "Deck",
      cards: [
        { front: "a", back: "b" },
        { front: "c", back: "d" },
      ],
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.message).toBe("Could not save the card.");
    expect(world.deleteDeckCalls).toBe(1);
  });

  it("accepts 200 cards and rejects 201 without creating a deck", async () => {
    const make = (n: number) => Array.from({ length: n }, (_v, i) => ({ front: `Q${i}`, back: `A${i}` }));

    const world = makeWorld();
    const accepted = await createApplyService(makePorts(world)).saveFlashcardDeck({
      deckName: "Big",
      cards: make(200),
    });
    expect(accepted.ok).toBe(true);
    expect(world.decks[0].cards).toHaveLength(200);

    const tooMany = makeWorld();
    const rejected = await createApplyService(makePorts(tooMany)).saveFlashcardDeck({
      deckName: "Big",
      cards: make(201),
    });
    expect(rejected.ok).toBe(false);
    if (!rejected.ok) {
      expect(rejected.error.code).toBe("validation");
      expect(rejected.error.field).toBe("cards");
    }
    expect(tooMany.decks).toHaveLength(0);
  });

  it("rejects cards whose front or back is not a string", async () => {
    const world = makeWorld();
    const cards = [
      { front: 5, back: "b" },
      { front: "a", back: null },
      null,
      { front: "ok", back: "fine" },
    ] as unknown as SaveFlashcardsRequest["cards"];
    const result = await createApplyService(makePorts(world)).saveFlashcardDeck({ deckName: "D", cards });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.rejected.map((r) => r.index)).toEqual([0, 1, 2]);
    expect(world.decks[0].cards).toEqual([{ front: "ok", back: "fine" }]);
  });
});
