import { describe, it, expect } from "vitest";
import fc from "fast-check";
import { matchesQuery, normalizeQuery, searchCorpus, type CorpusItem } from "./match";

describe("matchesQuery", () => {
  it("matches case-insensitively as a substring", () => {
    expect(matchesQuery("Photosynthesis Notes", "SYNTH")).toBe(true);
    expect(matchesQuery("Photosynthesis Notes", "notes")).toBe(true);
    expect(matchesQuery("Photosynthesis Notes", "xyz")).toBe(false);
  });

  it("treats wildcard characters literally", () => {
    expect(matchesQuery("100% sure", "%")).toBe(true);
    expect(matchesQuery("abc", "%")).toBe(false);
    expect(matchesQuery("a_c", "a_c")).toBe(true);
    expect(matchesQuery("abc", "a_c")).toBe(false);
    expect(matchesQuery("back\\slash", "\\")).toBe(true);
  });

  it("rejects empty, whitespace-only and over-long queries", () => {
    expect(matchesQuery("anything", "")).toBe(false);
    expect(matchesQuery("anything", "   ")).toBe(false);
    expect(matchesQuery("a".repeat(300), "a".repeat(201))).toBe(false);
    expect(matchesQuery("a".repeat(300), "a".repeat(200))).toBe(true);
  });

  it("is true iff the lower-cased haystack includes the trimmed lower-cased query", () => {
    fc.assert(
      fc.property(fc.string({ maxLength: 300 }), fc.string({ maxLength: 260 }), (h, q) => {
        const trimmed = q.trim();
        const valid = trimmed.length >= 1 && trimmed.length <= 200;
        const expected = valid && h.toLowerCase().includes(trimmed.toLowerCase());
        expect(matchesQuery(h, q)).toBe(expected);
      }),
      { numRuns: 100 }
    );
  });

  it("matches any slice of the haystack, in any case", () => {
    const letters = fc
      .array(fc.constantFrom(..."abcXYZ 01%_\\".split("")), { minLength: 1, maxLength: 60 })
      .map((chars) => chars.join(""));
    fc.assert(
      fc.property(letters, fc.nat(), fc.nat(), fc.boolean(), (h, a, b, upper) => {
        const start = a % h.length;
        const end = start + 1 + (b % (h.length - start));
        const slice = h.slice(start, end);
        fc.pre(slice.trim().length > 0);
        const query = upper ? slice.toUpperCase() : slice.toLowerCase();
        expect(matchesQuery(h, query)).toBe(true);
      }),
      { numRuns: 100 }
    );
  });
});

describe("normalizeQuery", () => {
  it("trims and enforces the 1-200 range", () => {
    expect(normalizeQuery("  hi ")).toBe("hi");
    expect(normalizeQuery("  ")).toBeNull();
    expect(normalizeQuery("a".repeat(201))).toBeNull();
    expect(normalizeQuery(` ${"a".repeat(200)} `)).toBe("a".repeat(200));
  });
});

describe("searchCorpus", () => {
  const item = (
    type: CorpusItem["type"],
    id: string,
    ownerId: string,
    title: string,
    text: string[] = []
  ): CorpusItem => ({ type, id, ownerId, title, text });

  it("returns only the owner's matches, ordered by type, title, id", () => {
    const corpus = [
      item("event", "e1", "me", "Cell quiz"),
      item("task", "t1", "me", "cell chapter"),
      item("page", "p2", "me", "Zebra", ["about a CELL"]),
      item("page", "p1", "me", "Apple cell"),
      item("page", "p3", "other", "Cell of someone else"),
      item("page", "p4", "me", "Unrelated"),
    ];
    expect(searchCorpus(corpus, "me", " cell ")).toEqual([
      { type: "page", id: "p1", title: "Apple cell" },
      { type: "page", id: "p2", title: "Zebra" },
      { type: "task", id: "t1", title: "cell chapter" },
      { type: "event", id: "e1", title: "Cell quiz" },
    ]);
  });

  it("caps the result at 200 items", () => {
    const corpus = Array.from({ length: 250 }, (_, i) =>
      item("task", `t${String(i).padStart(3, "0")}`, "me", "match")
    );
    expect(searchCorpus(corpus, "me", "match")).toHaveLength(200);
  });

  it("returns nothing for an invalid query", () => {
    const corpus = [item("task", "t1", "me", "match")];
    expect(searchCorpus(corpus, "me", "   ")).toEqual([]);
  });
});
