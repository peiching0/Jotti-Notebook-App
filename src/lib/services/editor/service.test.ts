import { describe, it, expect } from "vitest";
import { MAX_CONTENT_CHARS, listChecklist, type DocNode } from "@/lib/core/doc";
import {
  createEditorService,
  type PagePatch,
  type PageRecord,
  type PageStore,
} from "./service";

const PAGE = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";
const OWNER = "99999999-9999-4999-8999-999999999999";
const SECTION = "55555555-5555-4555-8555-555555555555";

const para = (text: string): DocNode => ({
  type: "doc",
  content: [{ type: "paragraph", content: [{ type: "text", text }] }],
});

/**
 * In-memory store. Rows outside `accessible` behave like rows hidden by RLS:
 * reads return nothing and updates match no row. `failUpdateWith` simulates a
 * database error.
 */
function makeStore(
  options: {
    accessible?: string[];
    failUpdateWith?: { code: string; message: string };
    failInsertWith?: { code: string; message: string };
    /** Insert matches no row and reports no error, like an RLS denial. */
    denyInsert?: boolean;
    title?: string;
  } = {}
) {
  const accessible = new Set(options.accessible ?? [PAGE]);
  const rows = new Map<string, PageRecord>();
  const updates: { patch: PagePatch; expectedVersion?: number }[] = [];
  const inserts: { sectionId: string; title: string; contentDoc: DocNode }[] = [];
  let nextId = 0;

  for (const id of [PAGE, OTHER]) {
    rows.set(id, {
      id,
      ownerId: OWNER,
      sectionId: SECTION,
      title: options.title ?? "Original",
      description: "",
      contentDoc: { type: "doc", content: [] },
      pinned: false,
      favorite: false,
      version: 1,
      lastEditedAt: "2027-01-01T00:00:00Z",
    });
  }

  const store: PageStore = {
    async get(id) {
      return { page: accessible.has(id) ? (rows.get(id) ?? null) : null, error: null };
    },
    async update(id, patch, expectedVersion) {
      updates.push({ patch, expectedVersion });
      if (options.failUpdateWith) return { page: null, error: options.failUpdateWith };
      const row = rows.get(id);
      if (!row || !accessible.has(id)) return { page: null, error: null };
      if (expectedVersion !== undefined && row.version !== expectedVersion) {
        return { page: null, error: null };
      }
      const next: PageRecord = {
        ...row,
        title: patch.title ?? row.title,
        description: patch.description ?? row.description,
        contentDoc: patch.contentDoc ?? row.contentDoc,
        pinned: patch.pinned ?? row.pinned,
        favorite: patch.favorite ?? row.favorite,
        version: row.version + 1,
      };
      rows.set(id, next);
      return { page: next, error: null };
    },
    async insert(input) {
      inserts.push(input);
      if (options.failInsertWith) return { page: null, error: options.failInsertWith };
      if (options.denyInsert) return { page: null, error: null };
      // Titles are unique within a section.
      const taken = [...rows.values()].some(
        (r) => r.sectionId === input.sectionId && r.title === input.title
      );
      if (taken) return { page: null, error: { code: "23505", message: "duplicate" } };
      nextId += 1;
      const id = `aaaaaaaa-aaaa-4aaa-8aaa-${String(nextId).padStart(12, "0")}`;
      const created: PageRecord = {
        id,
        ownerId: OWNER,
        sectionId: input.sectionId,
        title: input.title,
        description: "",
        contentDoc: input.contentDoc,
        pinned: false,
        favorite: false,
        version: 1,
        lastEditedAt: "2027-01-02T00:00:00Z",
      };
      rows.set(id, created);
      return { page: created, error: null };
    },
  };
  return { store, rows, updates, inserts };
}

describe("saveContent / loadContent (R3.4-R3.7)", () => {
  it("stores canonical content and loads it back unchanged", async () => {
    const { store } = makeStore();
    const service = createEditorService(store);

    const saved = await service.saveContent(PAGE, para("Hello"), 1);
    expect(saved).toMatchObject({ ok: true, value: { version: 2 } });

    const loaded = await service.loadContent(PAGE);
    expect(loaded).toMatchObject({ ok: true, value: { version: 2, doc: para("Hello") } });
  });

  it("accepts exactly the maximum length and rejects one more", async () => {
    const { store, updates } = makeStore();
    const service = createEditorService(store);

    expect((await service.saveContent(PAGE, para("a".repeat(MAX_CONTENT_CHARS)))).ok).toBe(true);
    const tooLong = await service.saveContent(PAGE, para("a".repeat(MAX_CONTENT_CHARS + 1)));
    expect(tooLong).toMatchObject({ ok: false, error: { code: "validation", field: "content" } });
    expect(updates).toHaveLength(1);
  });

  it("rejects invalid structure and invalid links without writing (R15.7)", async () => {
    const { store, updates } = makeStore();
    const service = createEditorService(store);
    const badLink = {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [{ type: "text", text: "x", marks: [{ type: "link", attrs: { href: "nope" } }] }],
        },
      ],
    };
    for (const bad of [badLink, { type: "doc", content: [{ type: "codeBlock" }] }, "{oops", null]) {
      expect(await service.saveContent(PAGE, bad)).toMatchObject({
        ok: false,
        error: { code: "validation" },
      });
    }
    expect(updates).toEqual([]);
  });

  it("stores valid links and highlight formatting (R15.5, R15.6)", async () => {
    const { store, rows } = makeStore();
    const doc = {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [
            {
              type: "text",
              text: "site",
              marks: [{ type: "highlight" }, { type: "link", attrs: { href: "https://example.com" } }],
            },
          ],
        },
      ],
    };
    expect((await createEditorService(store).saveContent(PAGE, doc)).ok).toBe(true);
    expect(rows.get(PAGE)?.contentDoc).toEqual(doc);
  });

  it("reports a page the caller cannot access as not authorized, same as a missing page", async () => {
    const { store, rows } = makeStore({ accessible: [PAGE] });
    const service = createEditorService(store);
    const before = JSON.stringify([...rows.values()]);

    const hidden = await service.saveContent(OTHER, para("x"), 1);
    const missing = await service.saveContent("33333333-3333-4333-8333-333333333333", para("x"), 1);
    const malformed = await service.saveContent("nope", para("x"), 1);
    expect(hidden).toMatchObject({ ok: false, error: { code: "not_authorized" } });
    expect(missing).toEqual(hidden);
    expect(malformed).toEqual(hidden);
    expect(await service.loadContent(OTHER)).toMatchObject({ ok: false, error: { code: "not_authorized" } });
    expect(JSON.stringify([...rows.values()])).toBe(before);
  });

  it("returns a conflict instead of overwriting a newer version (R9.7)", async () => {
    const { store, rows } = makeStore();
    const service = createEditorService(store);
    await service.saveContent(PAGE, para("device A"), 1); // version -> 2

    const stale = await service.saveContent(PAGE, para("device B"), 1);
    expect(stale).toMatchObject({ ok: false, error: { code: "conflict" } });
    expect(rows.get(PAGE)?.contentDoc).toEqual(para("device A"));
  });

  it("reports unreadable stored content as unavailable", async () => {
    const { store, rows } = makeStore();
    rows.set(PAGE, { ...rows.get(PAGE)!, contentDoc: { type: "doc", content: [{ type: "weird" }] } });
    expect(await createEditorService(store).loadContent(PAGE)).toMatchObject({
      ok: false,
      error: { code: "service_unavailable" },
    });
  });

  it("drops stored links that are no longer valid when loading", async () => {
    const { store, rows } = makeStore();
    rows.set(PAGE, {
      ...rows.get(PAGE)!,
      contentDoc: {
        type: "doc",
        content: [
          {
            type: "paragraph",
            content: [
              { type: "text", text: "x", marks: [{ type: "link", attrs: { href: "javascript:1" } }] },
            ],
          },
        ],
      },
    });
    expect(await createEditorService(store).loadContent(PAGE)).toMatchObject({
      ok: true,
      value: { doc: para("x") },
    });
  });
});

describe("updateDetails (R15.1, R15.2, R15.11)", () => {
  it("stores trimmed title and description", async () => {
    const { store } = makeStore();
    const result = await createEditorService(store).updateDetails(PAGE, {
      title: "  Cell biology ",
      description: "  Chapter 4 ",
    });
    expect(result).toEqual({
      ok: true,
      value: { title: "Cell biology", description: "Chapter 4" },
    });
  });

  it("rejects invalid values and leaves the page unchanged", async () => {
    const { store, updates } = makeStore();
    const service = createEditorService(store);
    const cases: [{ title?: string; description?: string }, string][] = [
      [{ title: "" }, "title"],
      [{ title: "   " }, "title"],
      [{ title: "x".repeat(101) }, "title"],
      [{ description: "d".repeat(501) }, "description"],
      [{ title: "ok", description: "d".repeat(501) }, "description"],
    ];
    for (const [input, field] of cases) {
      expect(await service.updateDetails(PAGE, input)).toMatchObject({
        ok: false,
        error: { code: "validation", field },
      });
    }
    expect(updates).toEqual([]);
  });

  it("accepts the boundaries and an empty description", async () => {
    const { store } = makeStore();
    const service = createEditorService(store);
    expect((await service.updateDetails(PAGE, { title: "t".repeat(100) })).ok).toBe(true);
    expect((await service.updateDetails(PAGE, { title: "t", description: "d".repeat(500) })).ok).toBe(true);
    expect((await service.updateDetails(PAGE, { description: "" })).ok).toBe(true);
  });

  it("denies a page the caller cannot access", async () => {
    const { store } = makeStore();
    expect(await createEditorService(store).updateDetails(OTHER, { title: "x" })).toMatchObject({
      ok: false,
      error: { code: "not_authorized" },
    });
  });

  it("reports a duplicate title within the section", async () => {
    const { store } = makeStore({ failUpdateWith: { code: "23505", message: "dup" } });
    expect(await createEditorService(store).updateDetails(PAGE, { title: "Same" })).toMatchObject({
      ok: false,
      error: { code: "validation", field: "title" },
    });
  });
});

describe("pin and favorite (R15.8, R15.9, R15.11)", () => {
  it("stores exactly the requested value, including repeated requests", async () => {
    const { store } = makeStore();
    const service = createEditorService(store);
    for (const value of [true, true, false, false, true]) {
      expect(await service.setPinned(PAGE, value)).toEqual({ ok: true, value });
      expect(await service.setFavorite(PAGE, value)).toEqual({ ok: true, value });
    }
  });

  it("rejects non-boolean values and inaccessible pages", async () => {
    const { store } = makeStore();
    const service = createEditorService(store);
    expect(await service.setPinned(PAGE, "yes" as unknown as boolean)).toMatchObject({
      ok: false,
      error: { code: "validation" },
    });
    expect(await service.setPinned(OTHER, true)).toMatchObject({
      ok: false,
      error: { code: "not_authorized" },
    });
    expect(await service.setFavorite(OTHER, true)).toMatchObject({
      ok: false,
      error: { code: "not_authorized" },
    });
  });
});

describe("checklist operations (R15.3, R15.4, R15.11)", () => {
  it("adds an incomplete item and toggles it", async () => {
    const { store } = makeStore();
    const service = createEditorService(store);

    const added = await service.addChecklistItem(PAGE, "  Read chapter  ");
    expect(added.ok).toBe(true);
    if (!added.ok) return;
    expect(listChecklist(added.value.doc)).toEqual([
      { index: 0, label: "Read chapter", completed: false },
    ]);

    const done = await service.setChecklistItem(PAGE, 0, true);
    expect(done.ok).toBe(true);
    if (!done.ok) return;
    expect(listChecklist(done.value.doc)[0].completed).toBe(true);

    const undone = await service.setChecklistItem(PAGE, 0, false);
    if (!undone.ok) throw new Error("setup");
    expect(listChecklist(undone.value.doc)[0].completed).toBe(false);
  });

  it("rejects invalid labels and unknown items without writing", async () => {
    const { store, updates } = makeStore();
    const service = createEditorService(store);
    expect(await service.addChecklistItem(PAGE, "   ")).toMatchObject({
      ok: false,
      error: { code: "validation", field: "label" },
    });
    expect(await service.setChecklistItem(PAGE, 3, true)).toMatchObject({
      ok: false,
      error: { code: "not_found" },
    });
    expect(updates).toEqual([]);
  });

  it("denies a page the caller cannot access", async () => {
    const { store } = makeStore();
    const service = createEditorService(store);
    expect(await service.addChecklistItem(OTHER, "x")).toMatchObject({
      ok: false,
      error: { code: "not_authorized" },
    });
    expect(await service.setChecklistItem(OTHER, 0, true)).toMatchObject({
      ok: false,
      error: { code: "not_authorized" },
    });
  });

  it("writes at the version it read, so a concurrent change is a conflict", async () => {
    const { store, rows } = makeStore();
    const service = createEditorService(store);
    const originalUpdate = store.update;
    // Simulate another device saving between this operation's read and write.
    store.update = async (id, patch, expected) => {
      rows.set(id, { ...rows.get(id)!, version: rows.get(id)!.version + 1 });
      return originalUpdate(id, patch, expected);
    };
    expect(await service.addChecklistItem(PAGE, "x")).toMatchObject({
      ok: false,
      error: { code: "conflict" },
    });
  });
});

describe("createConflictCopy (R9.7)", () => {
  it("saves the local content as a sibling page and leaves the original unchanged", async () => {
    const { store, rows, inserts, updates } = makeStore();
    const original = JSON.stringify(rows.get(PAGE));

    const result = await createEditorService(store).createConflictCopy(PAGE, para("device B"));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.title).toBe("Original (conflict copy)");

    expect(inserts).toEqual([
      { sectionId: SECTION, title: "Original (conflict copy)", contentDoc: para("device B") },
    ]);
    const created = rows.get(result.value.id);
    expect(created).toMatchObject({ sectionId: SECTION, contentDoc: para("device B") });
    expect(JSON.stringify(rows.get(PAGE))).toBe(original);
    expect(updates).toEqual([]);
  });

  it("numbers further copies when the title is already taken", async () => {
    const { store } = makeStore();
    const service = createEditorService(store);

    const titles: string[] = [];
    for (let i = 0; i < 3; i++) {
      const result = await service.createConflictCopy(PAGE, para(`copy ${i}`));
      if (!result.ok) throw new Error("setup");
      titles.push(result.value.title);
    }
    expect(titles).toEqual([
      "Original (conflict copy)",
      "Original (conflict copy 2)",
      "Original (conflict copy 3)",
    ]);
  });

  it("gives up with a validation error after 10 attempts", async () => {
    const { store, inserts } = makeStore({
      failInsertWith: { code: "23505", message: "duplicate" },
    });
    expect(await createEditorService(store).createConflictCopy(PAGE, para("x"))).toMatchObject({
      ok: false,
      error: { code: "validation", field: "title", message: "Could not name the copy" },
    });
    expect(inserts).toHaveLength(10);
  });

  it("truncates the original title so the copy title is at most 100 characters", async () => {
    const { store, inserts } = makeStore({ title: "t".repeat(100) });
    const service = createEditorService(store);

    const first = await service.createConflictCopy(PAGE, para("x"));
    const second = await service.createConflictCopy(PAGE, para("y"));
    if (!first.ok || !second.ok) throw new Error("setup");

    expect(first.value.title).toBe("t".repeat(100 - " (conflict copy)".length) + " (conflict copy)");
    expect(second.value.title).toBe(
      "t".repeat(100 - " (conflict copy 2)".length) + " (conflict copy 2)"
    );
    for (const { title } of inserts) expect(title.length).toBeLessThanOrEqual(100);
    expect(first.value.title.length).toBe(100);
  });

  it("rejects invalid or over-limit content without inserting", async () => {
    const { store, inserts } = makeStore();
    const service = createEditorService(store);

    expect(await service.createConflictCopy(PAGE, { type: "doc", content: [{ type: "codeBlock" }] }))
      .toMatchObject({ ok: false, error: { code: "validation", field: "content" } });
    expect(await service.createConflictCopy(PAGE, "{oops")).toMatchObject({
      ok: false,
      error: { code: "validation" },
    });
    expect(
      await service.createConflictCopy(PAGE, para("a".repeat(MAX_CONTENT_CHARS + 1)))
    ).toMatchObject({ ok: false, error: { code: "validation", field: "content" } });
    expect(inserts).toEqual([]);
  });

  it("denies inaccessible, missing and malformed pages without inserting", async () => {
    const { store, inserts } = makeStore({ accessible: [PAGE] });
    const service = createEditorService(store);

    const hidden = await service.createConflictCopy(OTHER, para("x"));
    const missing = await service.createConflictCopy(
      "33333333-3333-4333-8333-333333333333",
      para("x")
    );
    const malformed = await service.createConflictCopy("nope", para("x"));
    expect(hidden).toMatchObject({
      ok: false,
      error: { code: "not_authorized", message: "That page is not accessible." },
    });
    expect(missing).toEqual(hidden);
    expect(malformed).toEqual(hidden);
    expect(inserts).toEqual([]);
  });

  it("reports an insert that matched nothing as not authorized", async () => {
    const { store } = makeStore({ denyInsert: true });
    expect(await createEditorService(store).createConflictCopy(PAGE, para("x"))).toMatchObject({
      ok: false,
      error: { code: "not_authorized" },
    });
  });

  it("reports other store failures as unavailable without retrying", async () => {
    const { store, inserts } = makeStore({ failInsertWith: { code: "08006", message: "down" } });
    expect(await createEditorService(store).createConflictCopy(PAGE, para("x"))).toMatchObject({
      ok: false,
      error: { code: "service_unavailable" },
    });
    expect(inserts).toHaveLength(1);
  });

  it("reports a failed read of the source page as unavailable", async () => {
    const { store, inserts } = makeStore();
    store.get = async () => ({ page: null, error: { code: "08006", message: "down" } });
    expect(await createEditorService(store).createConflictCopy(PAGE, para("x"))).toMatchObject({
      ok: false,
      error: { code: "service_unavailable" },
    });
    expect(inserts).toEqual([]);
  });
});
