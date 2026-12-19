import { describe, it, expect } from "vitest";
import {
  createOrganizationService,
  NOT_AUTHENTICATED,
  type OrganizationStore,
  type StoreError,
} from "./service";
import {
  buildTree,
  listSectionTargets,
  pageIdsUnder,
  type NotebookRow,
  type PageRow,
  type SectionRow,
} from "./tree";

const ID_A = "11111111-1111-4111-8111-111111111111";
const ID_B = "22222222-2222-4222-8222-222222222222";
const ID_C = "33333333-3333-4333-8333-333333333333";

/** A store whose outcomes tests set per call; records what reached it. */
function makeStore(outcome: { error?: StoreError | null; empty?: boolean } = {}) {
  const calls: string[] = [];
  const error = outcome.error ?? null;
  const store: OrganizationStore = {
    async create(kind, name, parentId) {
      calls.push(`create:${kind}:${name}:${parentId}`);
      return { id: error ? null : ID_C, error };
    },
    async rename(kind, id, name) {
      calls.push(`rename:${kind}:${id}:${name}`);
      return { updated: !error && !outcome.empty, error };
    },
    async remove(kind, id) {
      calls.push(`remove:${kind}:${id}`);
      return { deleted: !error && !outcome.empty, error };
    },
    async movePage(pageId, sectionId) {
      calls.push(`move:${pageId}:${sectionId}`);
      return { moved: !error && !outcome.empty, error };
    },
    async listPages() {
      calls.push("listPages");
      return { data: [], error };
    },
    async load() {
      calls.push("load");
      return { data: null, error: error ?? { message: "unused" } };
    },
  };
  return { store, calls };
}

describe("name validation (R2.8)", () => {
  it("trims names and stores the trimmed value", async () => {
    const { store, calls } = makeStore();
    const result = await createOrganizationService(store).createNotebook("  Biology  ");
    expect(result).toEqual({ ok: true, value: { id: ID_C, name: "Biology" } });
    expect(calls).toEqual(["create:notebook:Biology:null"]);
  });

  it("rejects empty, whitespace-only and over-100 names without touching the store", async () => {
    const { store, calls } = makeStore();
    const service = createOrganizationService(store);
    for (const bad of ["", "   ", "x".repeat(101), `  ${"y".repeat(101)}  `]) {
      expect(await service.createNotebook(bad)).toMatchObject({
        ok: false,
        error: { code: "validation", field: "name" },
      });
      expect(await service.rename("page", ID_A, bad)).toMatchObject({
        ok: false,
        error: { code: "validation", field: "name" },
      });
    }
    expect(calls).toEqual([]);
  });

  it("accepts the 1 and 100 character boundaries after trimming", async () => {
    const { store } = makeStore();
    const service = createOrganizationService(store);
    expect((await service.createNotebook("a")).ok).toBe(true);
    expect((await service.createNotebook(` ${"b".repeat(100)} `)).ok).toBe(true);
  });

  it("labels page errors as 'Title'", async () => {
    const { store } = makeStore();
    const result = await createOrganizationService(store).createPage(ID_A, "");
    expect(result).toMatchObject({
      ok: false,
      error: { message: expect.stringContaining("Title") },
    });
  });
});

describe("create (R2.1-R2.3, R2.9, R2.10)", () => {
  it("passes the parent through for sections and pages", async () => {
    const { store, calls } = makeStore();
    const service = createOrganizationService(store);
    await service.createSection(ID_A, "Week 1");
    await service.createPage(ID_B, "Notes");
    expect(calls).toEqual([
      `create:section:Week 1:${ID_A}`,
      `create:page:Notes:${ID_B}`,
    ]);
  });

  it("reports a duplicate sibling name as a validation error", async () => {
    const { store } = makeStore({ error: { code: "23505", message: "dup" } });
    const result = await createOrganizationService(store).createSection(ID_A, "Math");
    expect(result).toMatchObject({
      ok: false,
      error: { code: "validation", field: "name", message: expect.stringContaining("unique") },
    });
  });

  it("reports a missing or inaccessible parent as 'parent could not be found'", async () => {
    for (const code of ["42501", "23503"]) {
      const { store } = makeStore({ error: { code, message: "x" } });
      const result = await createOrganizationService(store).createPage(ID_A, "Notes");
      expect(result).toMatchObject({
        ok: false,
        error: { code: "not_found", message: "The parent section could not be found." },
      });
    }
  });

  it("rejects a malformed or missing parent id without calling the store", async () => {
    const { store, calls } = makeStore();
    const service = createOrganizationService(store);
    expect(await service.createSection("not-a-uuid", "Week 1")).toMatchObject({
      ok: false,
      error: { code: "not_found" },
    });
    expect(await service.create("page", "Notes", null)).toMatchObject({
      ok: false,
      error: { code: "not_found" },
    });
    expect(calls).toEqual([]);
  });

  it("does not describe a notebook failure as a missing parent", async () => {
    const { store } = makeStore({ error: { code: "42501", message: "x" } });
    const result = await createOrganizationService(store).createNotebook("Bio");
    expect(result).toMatchObject({ ok: false, error: { code: "service_unavailable" } });
  });
});

describe("rename (R2.4, R2.7, R2.10)", () => {
  it("returns the trimmed name", async () => {
    const { store } = makeStore();
    expect(await createOrganizationService(store).rename("section", ID_A, " New ")).toEqual({
      ok: true,
      value: { id: ID_A, name: "New" },
    });
  });

  it("denies an item the caller cannot access, whether or not it exists", async () => {
    const { store } = makeStore({ empty: true });
    const service = createOrganizationService(store);
    const missing = await service.rename("notebook", ID_A, "x");
    const malformed = await service.rename("notebook", "nope", "x");
    expect(missing).toMatchObject({ ok: false, error: { code: "not_authorized" } });
    expect(malformed).toEqual(missing);
  });

  it("reports a duplicate sibling name", async () => {
    const { store } = makeStore({ error: { code: "23505", message: "dup" } });
    expect(await createOrganizationService(store).rename("page", ID_A, "Same")).toMatchObject({
      ok: false,
      error: { code: "validation", field: "name" },
    });
  });
});

describe("remove (R2.5, R2.7)", () => {
  it("deletes an accessible item", async () => {
    const { store, calls } = makeStore();
    expect((await createOrganizationService(store).remove("notebook", ID_A)).ok).toBe(true);
    expect(calls).toEqual([`remove:notebook:${ID_A}`]);
  });

  it("denies an item that matched no accessible row", async () => {
    const { store } = makeStore({ empty: true });
    expect(await createOrganizationService(store).remove("section", ID_A)).toMatchObject({
      ok: false,
      error: { code: "not_authorized" },
    });
  });

  it("does not call the store for a malformed id", async () => {
    const { store, calls } = makeStore();
    await createOrganizationService(store).remove("page", "'; drop table pages;--");
    expect(calls).toEqual([]);
  });
});

describe("movePage (R2.6, R2.9)", () => {
  it("moves a page to the target section", async () => {
    const { store, calls } = makeStore();
    expect((await createOrganizationService(store).movePage(ID_A, ID_B)).ok).toBe(true);
    expect(calls).toEqual([`move:${ID_A}:${ID_B}`]);
  });

  it("reports an inaccessible target section as 'parent could not be found'", async () => {
    const { store } = makeStore({ error: { code: "42501", message: "x" } });
    expect(await createOrganizationService(store).movePage(ID_A, ID_B)).toMatchObject({
      ok: false,
      error: { code: "not_found", message: "The parent section could not be found." },
    });
  });

  it("denies a page the caller cannot access", async () => {
    const { store } = makeStore({ empty: true });
    expect(await createOrganizationService(store).movePage(ID_A, ID_B)).toMatchObject({
      ok: false,
      error: { code: "not_authorized" },
    });
  });

  it("reports a title clash in the target section", async () => {
    const { store } = makeStore({ error: { code: "23505", message: "dup" } });
    expect(await createOrganizationService(store).movePage(ID_A, ID_B)).toMatchObject({
      ok: false,
      error: { code: "validation", field: "name" },
    });
  });
});

describe("loadTree", () => {
  it("nests rows into notebooks > sections > pages", async () => {
    const { store } = makeStore();
    store.load = async () => ({
      data: {
        notebooks: [{ id: "n1", name: "Bio", created_at: "2027-01-01T00:00:00Z" }],
        sections: [
          { id: "s1", notebook_id: "n1", name: "Cells", created_at: "2027-01-01T00:00:00Z" },
        ],
        pages: [{ id: "p1", section_id: "s1", title: "Mitosis", created_at: "2027-01-01T00:00:00Z" }],
      },
      error: null,
    });
    expect(await createOrganizationService(store).loadTree()).toEqual({
      ok: true,
      value: [
        {
          id: "n1",
          name: "Bio",
          sections: [{ id: "s1", name: "Cells", pages: [{ id: "p1", title: "Mitosis" }] }],
        },
      ],
    });
  });

  it("returns an empty tree for a student with no content", async () => {
    const { store } = makeStore();
    store.load = async () => ({
      data: { notebooks: [], sections: [], pages: [] },
      error: null,
    });
    expect(await createOrganizationService(store).loadTree()).toEqual({ ok: true, value: [] });
  });

  it("maps load failures", async () => {
    const { store } = makeStore();
    store.load = async () => ({ data: null, error: { code: NOT_AUTHENTICATED, message: "" } });
    expect(await createOrganizationService(store).loadTree()).toMatchObject({
      ok: false,
      error: { code: "not_authorized" },
    });
    store.load = async () => ({ data: null, error: { message: "db down" } });
    expect(await createOrganizationService(store).loadTree()).toMatchObject({
      ok: false,
      error: { code: "service_unavailable" },
    });
  });
});

describe("tree helpers", () => {
  const notebooks: NotebookRow[] = [
    { id: "n2", name: "B", created_at: "2027-01-02T00:00:00Z" },
    { id: "n1", name: "A", created_at: "2027-01-01T00:00:00Z" },
  ];
  const sections: SectionRow[] = [
    { id: "s2", notebook_id: "n1", name: "Second", created_at: "2027-01-03T00:00:00Z" },
    { id: "s1", notebook_id: "n1", name: "First", created_at: "2027-01-02T00:00:00Z" },
    { id: "s3", notebook_id: "n2", name: "Other", created_at: "2027-01-02T00:00:00Z" },
    { id: "orphan", notebook_id: "gone", name: "Orphan", created_at: "2027-01-02T00:00:00Z" },
  ];
  const pages: PageRow[] = [
    { id: "p2", section_id: "s1", title: "Later", created_at: "2027-01-05T00:00:00Z" },
    { id: "p1", section_id: "s1", title: "Earlier", created_at: "2027-01-04T00:00:00Z" },
    { id: "p3", section_id: "s3", title: "Solo", created_at: "2027-01-04T00:00:00Z" },
    { id: "lost", section_id: "gone", title: "Lost", created_at: "2027-01-04T00:00:00Z" },
  ];
  const tree = buildTree(notebooks, sections, pages);

  it("orders oldest first and drops rows whose parent is missing", () => {
    expect(tree.map((n) => n.id)).toEqual(["n1", "n2"]);
    expect(tree[0].sections.map((s) => s.id)).toEqual(["s1", "s2"]);
    expect(tree[0].sections[0].pages.map((p) => p.id)).toEqual(["p1", "p2"]);
    expect(JSON.stringify(tree)).not.toContain("orphan");
    expect(JSON.stringify(tree)).not.toContain("lost");
  });

  it("lists the pages removed by deleting an item", () => {
    expect(pageIdsUnder(tree, "notebook", "n1").sort()).toEqual(["p1", "p2"]);
    expect(pageIdsUnder(tree, "section", "s3")).toEqual(["p3"]);
    expect(pageIdsUnder(tree, "page", "p2")).toEqual(["p2"]);
    expect(pageIdsUnder(tree, "notebook", "nope")).toEqual([]);
  });

  it("lists sections with a readable path", () => {
    expect(listSectionTargets(tree)).toEqual([
      { id: "s1", label: "A / First" },
      { id: "s2", label: "A / Second" },
      { id: "s3", label: "B / Other" },
    ]);
  });
});
