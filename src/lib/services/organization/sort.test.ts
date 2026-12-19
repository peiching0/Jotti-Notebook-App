import { describe, it, expect } from "vitest";
import * as fc from "fast-check";
import { PAGE_SORT_KEYS, sortPages, type PageSortKey, type PageSummary } from "./sort";

const dateArb = fc
  .integer({ min: Date.UTC(2026, 0, 1), max: Date.UTC(2028, 0, 1) })
  .map((ms) => new Date(ms).toISOString());

const pageArb = (id: number): fc.Arbitrary<PageSummary> =>
  fc.record({
    id: fc.constant(`page-${String(id).padStart(3, "0")}`),
    sectionId: fc.constant("section"),
    title: fc.oneof(
      fc.string({ minLength: 1, maxLength: 8 }),
      fc.constantFrom("math", "Math", "MATH", "apple", "Banana")
    ),
    pinned: fc.boolean(),
    favorite: fc.boolean(),
    createdAt: dateArb,
    lastEditedAt: dateArb,
    subjectId: fc.constant(null),
    subjectName: fc.option(fc.constantFrom("Biology", "biology", "Chemistry", "art"), {
      nil: null,
    }),
  });

const pagesArb = fc
  .integer({ min: 0, max: 25 })
  .chain((n) =>
    fc.tuple(...Array.from({ length: n }, (_, i) => pageArb(i))).map((pages) => pages as PageSummary[])
  );

function keyOf(key: PageSortKey, page: PageSummary): string | number | null {
  switch (key) {
    case "created":
      return Date.parse(page.createdAt);
    case "edited":
      return Date.parse(page.lastEditedAt);
    case "title":
      return page.title.toLowerCase();
    case "subject":
      return page.subjectName === null ? null : page.subjectName.toLowerCase();
  }
}

/** True when `a` may come before `b` under the key's documented direction. */
function inOrder(key: PageSortKey, a: PageSummary, b: PageSummary): boolean {
  const x = keyOf(key, a);
  const y = keyOf(key, b);
  if (x === y) return true;
  if (key === "created" || key === "edited") return (x as number) >= (y as number); // newest first
  if (x === null) return false; // pages without a subject go last
  if (y === null) return true;
  return x < y;
}

// Feature: student-digital-notebook, Property 27: Pinned-first sorted ordering
// Validates: Requirements 15.10, 15.12
describe("Property 27: Pinned-first sorted ordering", () => {
  it("puts pinned pages first, orders each group by the key, and returns a permutation", () => {
    fc.assert(
      fc.property(pagesArb, fc.constantFrom(...PAGE_SORT_KEYS), (pages, key) => {
        const before = JSON.stringify(pages);
        const sorted = sortPages(pages, key);

        // Input untouched; same pages, nothing lost or duplicated.
        expect(JSON.stringify(pages)).toBe(before);
        expect(sorted.map((p) => p.id).sort()).toEqual(pages.map((p) => p.id).sort());

        // Every pinned page precedes every unpinned page.
        const firstUnpinned = sorted.findIndex((p) => !p.pinned);
        if (firstUnpinned !== -1) {
          expect(sorted.slice(firstUnpinned).every((p) => !p.pinned)).toBe(true);
        }

        // Each group is ordered by the selected key.
        for (const group of [sorted.filter((p) => p.pinned), sorted.filter((p) => !p.pinned)]) {
          for (let i = 1; i < group.length; i++) {
            expect(inOrder(key, group[i - 1], group[i])).toBe(true);
          }
        }
      })
    );
  });

  it("returns an empty list for no pages", () => {
    for (const key of PAGE_SORT_KEYS) expect(sortPages([], key)).toEqual([]);
  });

  it("is deterministic when keys tie", () => {
    const base: PageSummary = {
      id: "b",
      sectionId: "s",
      title: "same",
      pinned: false,
      favorite: false,
      createdAt: "2027-01-01T00:00:00.000Z",
      lastEditedAt: "2027-01-01T00:00:00.000Z",
      subjectId: null,
      subjectName: null,
    };
    const pages = [base, { ...base, id: "a" }, { ...base, id: "c" }];
    for (const key of PAGE_SORT_KEYS) {
      expect(sortPages(pages, key).map((p) => p.id)).toEqual(["a", "b", "c"]);
      expect(sortPages([...pages].reverse(), key).map((p) => p.id)).toEqual(["a", "b", "c"]);
    }
  });
});
