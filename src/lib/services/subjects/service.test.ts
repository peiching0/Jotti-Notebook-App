import { describe, it, expect } from "vitest";
import fc from "fast-check";
import type { AppError, Result } from "@/lib/core/result";
import {
  countPagesBySubject,
  createSubjectService,
  type StoreError,
  type SubjectChanges,
  type SubjectStore,
} from "./service";
import {
  DEFAULT_SUBJECT_COLOR,
  SUBJECT_COLORS,
  type Subject,
  type SubjectPage,
} from "./types";

const ME = "student-me";
const OTHER = "student-other";

const ID_MISSING = "88888888-8888-4888-8888-888888888888";

const SUBJECT_NOT_ACCESSIBLE: AppError = {
  code: "not_authorized",
  message: "That subject is not accessible.",
  field: undefined,
};
const PAGE_NOT_ACCESSIBLE: AppError = {
  code: "not_authorized",
  message: "That page is not accessible.",
  field: undefined,
};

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

interface StoredSubject extends Subject {
  owner: string;
}

interface StoredPage {
  id: string;
  title: string;
  owner: string;
  subjectId: string | null;
}

/**
 * A faithful in-memory store for the signed-in student (ME). Subjects and
 * pages carry an owner; rows owned by OTHER are invisible, as under Row Level
 * Security. A page can only reference a subject with the same owner
 * (otherwise 23503, like the composite foreign key), and deleting a subject
 * clears subject_id on its pages without deleting them (ON DELETE SET NULL).
 *
 * `failWith` makes every call fail. `writes` records every mutating call.
 */
function makeStore(options: { failWith?: StoreError } = {}) {
  const subjects: StoredSubject[] = [];
  const pages: StoredPage[] = [];
  const calls: string[] = [];
  const failure = options.failWith ?? null;
  let counter = 0;

  function addSubject(
    name: string,
    owner: string = ME,
    extra: { color?: string; description?: string } = {}
  ): StoredSubject {
    counter += 1;
    const subject: StoredSubject = {
      id: uuid(1000 + counter),
      name,
      color: extra.color ?? "#A5D8FF",
      description: extra.description ?? "",
      createdAt: `2026-01-01T00:00:${String(counter % 60).padStart(2, "0")}Z`,
      owner,
    };
    subjects.push(subject);
    return subject;
  }

  function addPage(
    title: string,
    owner: string = ME,
    subjectId: string | null = null
  ): StoredPage {
    counter += 1;
    const page: StoredPage = { id: uuid(5000 + counter), title, owner, subjectId };
    pages.push(page);
    return page;
  }

  const publicSubject = (s: StoredSubject): Subject => ({
    id: s.id,
    name: s.name,
    color: s.color,
    description: s.description,
    createdAt: s.createdAt,
  });
  const mySubject = (id: string) => subjects.find((s) => s.id === id && s.owner === ME);
  const myPages = () => pages.filter((p) => p.owner === ME);

  const store: SubjectStore = {
    async listSubjects() {
      calls.push("listSubjects");
      if (failure) return { data: null, error: failure };
      return { data: subjects.filter((s) => s.owner === ME).map(publicSubject), error: null };
    },
    async getSubject(subjectId) {
      calls.push(`getSubject:${subjectId}`);
      if (failure) return { subject: null, error: failure };
      const subject = mySubject(subjectId);
      return { subject: subject ? publicSubject(subject) : null, error: null };
    },
    async insertSubject(values) {
      calls.push(`insertSubject:${values.name}`);
      if (failure) return { subject: null, error: failure };
      const subject = addSubject(values.name, ME, {
        color: values.color,
        description: values.description,
      });
      return { subject: publicSubject(subject), error: null };
    },
    async updateSubject(subjectId, changes: SubjectChanges) {
      calls.push(`updateSubject:${subjectId}`);
      if (failure) return { subject: null, error: failure };
      const subject = mySubject(subjectId);
      if (!subject) return { subject: null, error: null };
      Object.assign(subject, changes);
      return { subject: publicSubject(subject), error: null };
    },
    async deleteSubject(subjectId) {
      calls.push(`deleteSubject:${subjectId}`);
      if (failure) return { deleted: false, error: failure };
      const index = subjects.findIndex((s) => s.id === subjectId && s.owner === ME);
      if (index < 0) return { deleted: false, error: null };
      const [removed] = subjects.splice(index, 1);
      for (const page of pages) {
        if (page.subjectId === removed.id && page.owner === removed.owner) page.subjectId = null;
      }
      return { deleted: true, error: null };
    },
    async listPageSubjectRefs() {
      calls.push("listPageSubjectRefs");
      if (failure) return { data: null, error: failure };
      return {
        data: myPages()
          .filter((p) => p.subjectId !== null)
          .map((p) => ({ subjectId: p.subjectId })),
        error: null,
      };
    },
    async countPages(subjectId) {
      calls.push(`countPages:${subjectId}`);
      if (failure) return { count: null, error: failure };
      return { count: myPages().filter((p) => p.subjectId === subjectId).length, error: null };
    },
    async listPagesOfSubject(subjectId) {
      calls.push(`listPagesOfSubject:${subjectId}`);
      if (failure) return { data: null, error: failure };
      const data: SubjectPage[] = myPages()
        .filter((p) => p.subjectId === subjectId)
        .map((p) => ({ id: p.id, title: p.title }));
      return { data, error: null };
    },
    async assignPage(pageId, subjectId) {
      calls.push(`assignPage:${pageId}:${subjectId ?? "null"}`);
      if (failure) return { assigned: false, error: failure };
      const page = myPages().find((p) => p.id === pageId);
      // An invisible page matches zero rows, so the foreign key is never checked.
      if (!page) return { assigned: false, error: null };
      if (subjectId !== null) {
        const target = subjects.find((s) => s.id === subjectId && s.owner === page.owner);
        if (!target) return { assigned: false, error: { code: "23503", message: "subject fk" } };
      }
      page.subjectId = subjectId;
      return { assigned: true, error: null };
    },
  };

  const writes = () =>
    calls.filter((c) => /^(insertSubject|updateSubject|deleteSubject|assignPage):/.test(c));

  return { store, subjects, pages, calls, writes, addSubject, addPage };
}

const UNAVAILABLE_STORE_ERROR: StoreError = { code: "08006", message: "connection failure" };

describe("subject creation", () => {
  it.each([
    ["1 character", "a"],
    ["100 characters", "x".repeat(100)],
    ["100 characters with surrounding whitespace", `  ${"x".repeat(100)}\t `],
  ])("accepts a name of %s", async (_label, name) => {
    const { store, subjects } = makeStore();
    const created = valueOf(await createSubjectService(store).create({ name }));
    expect(created.name).toBe(name.trim());
    expect(created.color).toBe(DEFAULT_SUBJECT_COLOR);
    expect(created.description).toBe("");
    expect(subjects).toHaveLength(1);
  });

  it.each([
    ["empty", ""],
    ["whitespace only", " \t\n "],
    ["101 characters", "x".repeat(101)],
  ])("rejects a name that is %s without touching the store", async (_label, name) => {
    const { store, calls } = makeStore();
    const error = errorOf(await createSubjectService(store).create({ name }));
    expect(error.code).toBe("validation");
    expect(error.field).toBe("name");
    expect(calls).toEqual([]);
  });

  it.each([
    ["omitted", undefined, ""],
    ["empty", "", ""],
    ["500 characters", "d".repeat(500), "d".repeat(500)],
    ["500 characters with surrounding whitespace", ` ${"d".repeat(500)} `, "d".repeat(500)],
    ["whitespace only", "   ", ""],
  ])("accepts a description that is %s", async (_label, description, expected) => {
    const { store } = makeStore();
    const created = valueOf(await createSubjectService(store).create({ name: "Bio", description }));
    expect(created.description).toBe(expected);
  });

  it("rejects a 501-character description without touching the store", async () => {
    const { store, calls } = makeStore();
    const error = errorOf(
      await createSubjectService(store).create({ name: "Bio", description: "d".repeat(501) })
    );
    expect(error.code).toBe("validation");
    expect(error.field).toBe("description");
    expect(calls).toEqual([]);
  });

  it("stores the trimmed color", async () => {
    const { store } = makeStore();
    const created = valueOf(
      await createSubjectService(store).create({ name: "Bio", color: "  #abc " })
    );
    expect(created.color).toBe("#abc");
  });

  it("offers swatches that are all valid color codes", async () => {
    const { store } = makeStore();
    const service = createSubjectService(store);
    for (const color of SUBJECT_COLORS) {
      expect(valueOf(await service.create({ name: "s", color })).color).toBe(color);
    }
  });

  it("reports a store failure as service_unavailable", async () => {
    const { store } = makeStore({ failWith: UNAVAILABLE_STORE_ERROR });
    expect(errorOf(await createSubjectService(store).create({ name: "Bio" })).code).toBe(
      "service_unavailable"
    );
  });

  it("maps a check violation from the database to a validation error", async () => {
    const { store } = makeStore({ failWith: { code: "23514", message: "check" } });
    expect(errorOf(await createSubjectService(store).create({ name: "Bio" })).code).toBe(
      "validation"
    );
  });
});

describe("subject editing", () => {
  it("changes only the provided fields", async () => {
    const { store, addSubject } = makeStore();
    const subject = addSubject("Bio", ME, { color: "#111111", description: "old" });
    const edited = valueOf(
      await createSubjectService(store).edit(subject.id, { description: " new " })
    );
    expect(edited).toMatchObject({ name: "Bio", color: "#111111", description: "new" });
  });

  it("rejects an empty patch without touching the store", async () => {
    const { store, addSubject, writes } = makeStore();
    const subject = addSubject("Bio");
    const error = errorOf(await createSubjectService(store).edit(subject.id, {}));
    expect(error.code).toBe("validation");
    expect(writes()).toEqual([]);
  });

  it.each([
    ["empty", ""],
    ["whitespace only", "   "],
    ["101 characters", "x".repeat(101)],
  ])("rejects a name that is %s and keeps the subject unchanged", async (_label, name) => {
    const { store, addSubject, subjects, writes } = makeStore();
    const subject = addSubject("Bio", ME, { color: "#111111" });
    const error = errorOf(await createSubjectService(store).edit(subject.id, { name }));
    expect(error.field).toBe("name");
    expect(subjects[0].name).toBe("Bio");
    expect(writes()).toEqual([]);
  });

  it("rejects a 501-character description and keeps the subject unchanged", async () => {
    const { store, addSubject, subjects, writes } = makeStore();
    const subject = addSubject("Bio", ME, { description: "keep" });
    const error = errorOf(
      await createSubjectService(store).edit(subject.id, { description: "d".repeat(501) })
    );
    expect(error.field).toBe("description");
    expect(subjects[0].description).toBe("keep");
    expect(writes()).toEqual([]);
  });

  it("accepts name boundaries of 1 and 100 characters", async () => {
    const { store, addSubject } = makeStore();
    const subject = addSubject("Bio");
    const service = createSubjectService(store);
    expect(valueOf(await service.edit(subject.id, { name: "a" })).name).toBe("a");
    expect(valueOf(await service.edit(subject.id, { name: "b".repeat(100) })).name).toHaveLength(
      100
    );
  });

  it("reports a store failure as service_unavailable", async () => {
    const { store } = makeStore({ failWith: UNAVAILABLE_STORE_ERROR });
    expect(errorOf(await createSubjectService(store).edit(uuid(1), { name: "x" })).code).toBe(
      "service_unavailable"
    );
  });
});

describe("subject access errors", () => {
  const MALFORMED = ["not-a-uuid", "", "12345"];

  it("reports the same error for missing, not-owned and malformed subject ids", async () => {
    const { store, addSubject, calls } = makeStore();
    const foreign = addSubject("Theirs", OTHER);
    const service = createSubjectService(store);

    for (const id of [ID_MISSING, foreign.id, ...MALFORMED]) {
      expect(errorOf(await service.edit(id, { name: "x" }))).toEqual(SUBJECT_NOT_ACCESSIBLE);
      expect(errorOf(await service.remove(id))).toEqual(SUBJECT_NOT_ACCESSIBLE);
      expect(errorOf(await service.pageCount(id))).toEqual(SUBJECT_NOT_ACCESSIBLE);
      expect(errorOf(await service.pagesOfSubject(id))).toEqual(SUBJECT_NOT_ACCESSIBLE);
    }
    // The foreign subject is untouched.
    expect(foreign.name).toBe("Theirs");
    // Malformed ids never reach the store.
    calls.length = 0;
    for (const id of MALFORMED) {
      await service.edit(id, { name: "x" });
      await service.remove(id);
      await service.pageCount(id);
      await service.pagesOfSubject(id);
    }
    expect(calls).toEqual([]);
  });

  it("does not delete a subject the student does not own", async () => {
    const { store, addSubject, subjects } = makeStore();
    const foreign = addSubject("Theirs", OTHER);
    await createSubjectService(store).remove(foreign.id);
    expect(subjects.map((s) => s.id)).toEqual([foreign.id]);
  });
});

describe("page assignment", () => {
  it("associates an owned page with an owned subject, then clears it with null", async () => {
    const { store, addSubject, addPage, pages } = makeStore();
    const subject = addSubject("Bio");
    const page = addPage("Cells");
    const service = createSubjectService(store);

    valueOf(await service.assignPage(page.id, subject.id));
    expect(pages[0].subjectId).toBe(subject.id);

    valueOf(await service.assignPage(page.id, null));
    expect(pages[0].subjectId).toBeNull();
  });

  it("rejects a subject the student does not own and leaves the page unchanged", async () => {
    const { store, addSubject, addPage, pages } = makeStore();
    const mine = addSubject("Mine");
    const foreign = addSubject("Theirs", OTHER);
    const page = addPage("Cells", ME, mine.id);

    const error = errorOf(await createSubjectService(store).assignPage(page.id, foreign.id));
    expect(error).toEqual(SUBJECT_NOT_ACCESSIBLE);
    expect(pages[0].subjectId).toBe(mine.id);
  });

  it("rejects a missing subject", async () => {
    const { store, addPage, pages } = makeStore();
    const page = addPage("Cells");
    const error = errorOf(await createSubjectService(store).assignPage(page.id, ID_MISSING));
    expect(error).toEqual(SUBJECT_NOT_ACCESSIBLE);
    expect(pages[0].subjectId).toBeNull();
  });

  it("rejects a page the student does not own and leaves it unchanged", async () => {
    const { store, addSubject, addPage, pages } = makeStore();
    const mine = addSubject("Mine");
    const theirs = addSubject("Theirs", OTHER);
    const foreignPage = addPage("Secret", OTHER, theirs.id);

    const service = createSubjectService(store);
    expect(errorOf(await service.assignPage(foreignPage.id, mine.id))).toEqual(
      PAGE_NOT_ACCESSIBLE
    );
    expect(errorOf(await service.assignPage(foreignPage.id, null))).toEqual(PAGE_NOT_ACCESSIBLE);
    expect(pages[0].subjectId).toBe(theirs.id);
  });

  it("reports the page problem first when both are inaccessible", async () => {
    const { store, addSubject, addPage } = makeStore();
    const theirs = addSubject("Theirs", OTHER);
    const foreignPage = addPage("Secret", OTHER);
    const error = errorOf(await createSubjectService(store).assignPage(foreignPage.id, theirs.id));
    expect(error).toEqual(PAGE_NOT_ACCESSIBLE);
  });

  it("never calls the store for malformed ids", async () => {
    const { store, calls } = makeStore();
    const service = createSubjectService(store);
    expect(errorOf(await service.assignPage("nope", null))).toEqual(PAGE_NOT_ACCESSIBLE);
    expect(errorOf(await service.assignPage(uuid(1), "nope"))).toEqual(SUBJECT_NOT_ACCESSIBLE);
    expect(calls).toEqual([]);
  });

  it("reports a store failure as service_unavailable", async () => {
    const { store } = makeStore({ failWith: UNAVAILABLE_STORE_ERROR });
    expect(errorOf(await createSubjectService(store).assignPage(uuid(1), null)).code).toBe(
      "service_unavailable"
    );
  });
});

describe("subject listing", () => {
  it("returns an empty list when the student owns no subjects", async () => {
    const { store, addSubject } = makeStore();
    addSubject("Theirs", OTHER);
    expect(valueOf(await createSubjectService(store).list())).toEqual([]);
  });

  it("orders by name ignoring case, then id, and carries page counts", async () => {
    const { store, addSubject, addPage } = makeStore();
    const banana = addSubject("banana");
    const apple1 = addSubject("Apple");
    const apple2 = addSubject("apple");
    const cherry = addSubject("Cherry");
    addSubject("Zebra", OTHER);

    addPage("p1", ME, banana.id);
    addPage("p2", ME, banana.id);
    addPage("p3", ME, apple2.id);
    addPage("p4", ME, null);
    addPage("foreign", OTHER, banana.id);

    const listed = valueOf(await createSubjectService(store).list());
    expect(listed.map((s) => s.id)).toEqual([apple1.id, apple2.id, banana.id, cherry.id]);
    expect(listed.map((s) => s.pageCount)).toEqual([0, 1, 2, 0]);
  });

  it("reports a store failure as service_unavailable", async () => {
    const { store } = makeStore({ failWith: UNAVAILABLE_STORE_ERROR });
    expect(errorOf(await createSubjectService(store).list()).code).toBe("service_unavailable");
  });
});

describe("page count and page list", () => {
  it("returns 0 and [] for an accessible subject with no pages", async () => {
    const { store, addSubject } = makeStore();
    const subject = addSubject("Empty");
    const service = createSubjectService(store);
    expect(valueOf(await service.pageCount(subject.id))).toBe(0);
    expect(valueOf(await service.pagesOfSubject(subject.id))).toEqual([]);
  });

  it("orders pages by title ignoring case, then id", async () => {
    const { store, addSubject, addPage } = makeStore();
    const subject = addSubject("Bio");
    const b = addPage("beta", ME, subject.id);
    const a1 = addPage("Alpha", ME, subject.id);
    const a2 = addPage("alpha", ME, subject.id);
    const pages = valueOf(await createSubjectService(store).pagesOfSubject(subject.id));
    expect(pages.map((p) => p.id)).toEqual([a1.id, a2.id, b.id]);
  });

  it("reports a store failure as service_unavailable", async () => {
    const { store } = makeStore({ failWith: UNAVAILABLE_STORE_ERROR });
    const service = createSubjectService(store);
    expect(errorOf(await service.pageCount(uuid(1))).code).toBe("service_unavailable");
    expect(errorOf(await service.pagesOfSubject(uuid(1))).code).toBe("service_unavailable");
    expect(errorOf(await service.remove(uuid(1))).code).toBe("service_unavailable");
  });
});

describe("countPagesBySubject", () => {
  it("counts per subject and ignores pages without a subject", () => {
    const counts = countPagesBySubject([
      { subjectId: "a" },
      { subjectId: null },
      { subjectId: "a" },
      { subjectId: "b" },
    ]);
    expect(counts.get("a")).toBe(2);
    expect(counts.get("b")).toBe(1);
    expect(counts.size).toBe(2);
  });
});

// Feature: student-digital-notebook, Property 29: Subject color validity
// Validates: Requirements 17.3, 17.4
describe("Property 29: Subject color validity", () => {
  const VALID_COLOR = /^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;

  const padding = fc.constantFrom("", " ", "\t", "\n", "  ");
  const hexColor = fc
    .tuple(padding, fc.hexaString({ minLength: 0, maxLength: 8 }), padding)
    .map(([before, hex, after]) => `${before}#${hex}${after}`);
  const candidateColor = fc.oneof(
    { arbitrary: fc.string({ maxLength: 12 }), weight: 1 },
    { arbitrary: hexColor, weight: 3 }
  );

  it("create accepts a color iff it is a valid code after trimming", async () => {
    await fc.assert(
      fc.asyncProperty(candidateColor, async (color) => {
        const { store, subjects, writes } = makeStore();
        const result = await createSubjectService(store).create({ name: "Bio", color });

        if (VALID_COLOR.test(color.trim())) {
          expect(valueOf(result).color).toBe(color.trim());
          expect(subjects).toHaveLength(1);
          expect(subjects[0].color).toBe(color.trim());
        } else {
          const error = errorOf(result);
          expect(error.code).toBe("validation");
          expect(error.field).toBe("color");
          expect(subjects).toHaveLength(0);
          expect(writes()).toEqual([]);
        }
      })
    );
  });

  it("edit accepts a color iff valid and an invalid color leaves the subject unchanged", async () => {
    await fc.assert(
      fc.asyncProperty(candidateColor, async (color) => {
        const { store, addSubject, subjects, writes } = makeStore();
        const subject = addSubject("Bio", ME, { color: "#123456", description: "keep" });
        const result = await createSubjectService(store).edit(subject.id, { color });

        if (VALID_COLOR.test(color.trim())) {
          expect(valueOf(result).color).toBe(color.trim());
          expect(subjects[0].color).toBe(color.trim());
        } else {
          expect(errorOf(result).field).toBe("color");
          expect(subjects[0].color).toBe("#123456");
          expect(subjects[0].name).toBe("Bio");
          expect(subjects[0].description).toBe("keep");
          expect(writes()).toEqual([]);
        }
      })
    );
  });

  it("accepts #RGB and #RRGGBB examples and rejects near misses", async () => {
    const { store } = makeStore();
    const service = createSubjectService(store);
    for (const color of ["#fff", "#FFFFFF", "#a1B2c3", " #abc "]) {
      expect(valueOf(await service.create({ name: "ok", color })).color).toBe(color.trim());
    }
    for (const color of ["", "fff", "#ff", "#ffff", "#fffff", "#fffffff", "#ggg", "red", "#abc\n#abc"]) {
      expect(errorOf(await service.create({ name: "bad", color })).field).toBe("color");
    }
  });
});

// Feature: student-digital-notebook, Property 30: Subject association consistency
// Validates: Requirements 17.6, 17.7, 17.8
describe("Property 30: Subject association consistency", () => {
  const SUBJECT_COUNT = 3;
  const PAGE_COUNT = 5;

  const assignment = fc.record({
    page: fc.integer({ min: 0, max: PAGE_COUNT - 1 }),
    subject: fc.option(fc.integer({ min: 0, max: SUBJECT_COUNT - 1 }), { nil: null }),
  });

  const byTitleThenId = (a: SubjectPage, b: SubjectPage) => {
    const ta = a.title.toLowerCase();
    const tb = b.title.toLowerCase();
    return ta < tb ? -1 : ta > tb ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  };

  it("counts and lists exactly the pages currently associated", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(assignment, { maxLength: 25 }),
        fc.array(fc.string({ maxLength: 6 }), { minLength: PAGE_COUNT, maxLength: PAGE_COUNT }),
        async (operations, titles) => {
          const { store, addSubject, addPage, pages } = makeStore();
          const mine = Array.from({ length: SUBJECT_COUNT }, (_, i) => addSubject(`S${i}`));
          const myPages = titles.map((title) => addPage(title));
          // Another student's subject and page must never be counted.
          const theirSubject = addSubject("Theirs", OTHER);
          addPage("theirs", OTHER, theirSubject.id);
          const service = createSubjectService(store);

          const model = new Map<string, string | null>(myPages.map((p) => [p.id, null]));
          for (const { page, subject } of operations) {
            const subjectId = subject === null ? null : mine[subject].id;
            valueOf(await service.assignPage(myPages[page].id, subjectId));
            model.set(myPages[page].id, subjectId);
          }

          const listed = valueOf(await service.list());
          const counted = countPagesBySubject(
            pages.filter((p) => p.owner === ME).map((p) => ({ subjectId: p.subjectId }))
          );

          for (const subject of mine) {
            const expected: SubjectPage[] = myPages
              .filter((p) => model.get(p.id) === subject.id)
              .map((p) => ({ id: p.id, title: p.title }))
              .sort(byTitleThenId);

            expect(valueOf(await service.pageCount(subject.id))).toBe(expected.length);
            expect(valueOf(await service.pagesOfSubject(subject.id))).toEqual(expected);
            expect(listed.find((s) => s.id === subject.id)?.pageCount).toBe(expected.length);
            expect(counted.get(subject.id) ?? 0).toBe(expected.length);
          }
        }
      )
    );
  });
});

// Feature: student-digital-notebook, Property 31: Subject deletion preserves pages
// Validates: Requirements 17.9
describe("Property 31: Subject deletion preserves pages", () => {
  it("deletes the subject, keeps every page and clears the deleted subject's references", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(fc.integer({ min: 0, max: 2 }), { minLength: 0, maxLength: 12 }),
        fc.integer({ min: 0, max: 1 }),
        async (placement, doomedIndex) => {
          // placement[i]: 0 = unfiled, 1 = first subject, 2 = second subject.
          const { store, addSubject, addPage, pages, subjects } = makeStore();
          const filed = [addSubject("One"), addSubject("Two")];
          const theirSubject = addSubject("Theirs", OTHER);
          const myPages = placement.map((slot, i) =>
            addPage(`page ${i}`, ME, slot === 0 ? null : filed[slot - 1].id)
          );
          const theirPage = addPage("theirs", OTHER, theirSubject.id);

          const doomed = filed[doomedIndex];
          const before = myPages.map((p) => ({ id: p.id, title: p.title, subjectId: p.subjectId }));

          valueOf(await createSubjectService(store).remove(doomed.id));

          expect(subjects.some((s) => s.id === doomed.id)).toBe(false);
          expect(subjects.some((s) => s.id === filed[1 - doomedIndex].id)).toBe(true);
          expect(pages).toHaveLength(myPages.length + 1);
          for (const snapshot of before) {
            const page = pages.find((p) => p.id === snapshot.id);
            expect(page).toBeDefined();
            expect(page?.title).toBe(snapshot.title);
            expect(page?.subjectId).toBe(snapshot.subjectId === doomed.id ? null : snapshot.subjectId);
          }
          expect(theirPage.subjectId).toBe(theirSubject.id);
          expect(pages.some((p) => p.subjectId === doomed.id)).toBe(false);
        }
      )
    );
  });
});
