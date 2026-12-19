import { describe, it, expect, beforeAll, afterAll } from "vitest";
import fc from "fast-check";
import { createTestDb, type TestDb } from "./harness";

/**
 * Delete cascade containment (Requirement 2.5).
 *
 * Runs against the in-process PGlite Postgres harness with the real
 * migrations applied, not a live Supabase project.
 *
 * Each run seeds a random hierarchy for Alice (notebooks > sections > pages,
 * each page with checklist items, an attachment, a tag association and shares)
 * plus a fixed hierarchy for Bob, deletes one notebook or section through RLS,
 * and checks that exactly the deleted item's descendants disappeared from every
 * dependent table and every other row, including siblings and Bob's data,
 * survived.
 */

const TABLES = [
  "notebooks",
  "sections",
  "pages",
  "checklist_items",
  "attachments",
  "tag_associations",
  "shares",
  // Rows that must never be touched by a hierarchy delete.
  "tags",
  "subjects",
  "tasks",
  "reminders",
  "profiles",
] as const;
type Table = (typeof TABLES)[number];
type IdSet = Record<Table, string[]>;

interface PageNode {
  id: string;
  checklistIds: string[];
  attachmentIds: string[];
  tagAssocIds: string[];
  shareIds: string[];
}
interface SectionNode {
  id: string;
  pages: PageNode[];
}
interface NotebookNode {
  id: string;
  shareIds: string[];
  sections: SectionNode[];
}

let t: TestDb;
let alice: string;
let bob: string;
let carol: string;
let counter = 0;

const emptySet = (): IdSet =>
  Object.fromEntries(TABLES.map((table) => [table, [] as string[]])) as unknown as IdSet;

function addPage(set: IdSet, page: PageNode) {
  set.pages.push(page.id);
  set.checklist_items.push(...page.checklistIds);
  set.attachments.push(...page.attachmentIds);
  set.tag_associations.push(...page.tagAssocIds);
  set.shares.push(...page.shareIds);
}

function addSection(set: IdSet, section: SectionNode) {
  set.sections.push(section.id);
  for (const page of section.pages) addPage(set, page);
}

function addNotebook(set: IdSet, notebook: NotebookNode) {
  set.notebooks.push(notebook.id);
  set.shares.push(...notebook.shareIds);
  for (const section of notebook.sections) addSection(set, section);
}

/** Create the notebooks, sections and pages (with dependents) for `owner`. */
async function seedOwner(
  owner: string,
  shape: readonly (readonly number[])[]
): Promise<NotebookNode[]> {
  return t.asUser(owner, async (q) => {
    const one = async (sql: string, params: unknown[]) =>
      (await q.query<{ id: string }>(sql, params))[0].id;
    const n = ++counter;

    const subject = await one(
      "insert into subjects (name, color) values ($1, '#fff') returning id",
      [`Subject ${n}`]
    );
    const tag = await one("insert into tags (name) values ($1) returning id", [`Tag ${n}`]);
    const task = await one("insert into tasks (title) values ($1) returning id", [`Task ${n}`]);
    await q.query(
      "insert into reminders (target_type, target_id, remind_at) values ('task', $1, now() + interval '1 day')",
      [task]
    );

    const notebooks: NotebookNode[] = [];
    for (let i = 0; i < shape.length; i++) {
      const nbId = await one("insert into notebooks (name) values ($1) returning id", [
        `Notebook ${i}`,
      ]);
      const notebook: NotebookNode = {
        id: nbId,
        shareIds: [
          await one(
            "insert into shares (item_type, item_id, recipient_id, access_level) values ('notebook', $1, $2, 'view') returning id",
            [nbId, carol]
          ),
        ],
        sections: [],
      };
      for (let j = 0; j < shape[i].length; j++) {
        const section: SectionNode = {
          id: await one(
            "insert into sections (notebook_id, name) values ($1, $2) returning id",
            [nbId, `Section ${j}`]
          ),
          pages: [],
        };
        for (let k = 0; k < shape[i][j]; k++) {
          const pageId = await one(
            "insert into pages (section_id, subject_id, title) values ($1, $2, $3) returning id",
            [section.id, subject, `Page ${k}`]
          );
          const page: PageNode = {
            id: pageId,
            checklistIds: [],
            attachmentIds: [],
            tagAssocIds: [],
            shareIds: [],
          };
          for (const label of ["a", "b"]) {
            page.checklistIds.push(
              await one(
                "insert into checklist_items (page_id, label) values ($1, $2) returning id",
                [pageId, label]
              )
            );
          }
          page.attachmentIds.push(
            await one(
              "insert into attachments (page_id, filename, storage_path, size_bytes) values ($1, 'f.txt', $2, 5) returning id",
              [pageId, `${pageId}/f`]
            )
          );
          page.tagAssocIds.push(
            await one(
              "insert into tag_associations (tag_id, target_type, target_id) values ($1, 'page', $2) returning id",
              [tag, pageId]
            )
          );
          if (k === 0) {
            page.shareIds.push(
              await one(
                "insert into shares (item_type, item_id, recipient_id, access_level) values ('page', $1, $2, 'view') returning id",
                [pageId, carol]
              )
            );
          }
          section.pages.push(page);
        }
        notebook.sections.push(section);
      }
      notebooks.push(notebook);
    }
    return notebooks;
  });
}

async function currentIds(): Promise<IdSet> {
  const set = emptySet();
  for (const table of TABLES) {
    const rows = await t.admin.query<{ id: string }>(`select id from public.${table}`);
    set[table] = rows.map((r) => r.id).sort();
  }
  return set;
}

function without(all: IdSet, removed: IdSet): IdSet {
  const result = emptySet();
  for (const table of TABLES) {
    const gone = new Set(removed[table]);
    result[table] = all[table].filter((id) => !gone.has(id));
  }
  return result;
}

async function clearAll() {
  // Cascades to sections, pages, dependents and (via triggers) shares.
  await t.admin.query("delete from notebooks");
  await t.admin.query("delete from tags");
  await t.admin.query("delete from subjects");
  await t.admin.query("delete from tasks");
}

/** Number of pages per section, per notebook. */
const shapeArb = fc.array(
  fc.array(fc.integer({ min: 0, max: 2 }), { minLength: 0, maxLength: 3 }),
  { minLength: 1, maxLength: 3 }
);

beforeAll(async () => {
  t = await createTestDb();
  alice = await t.createUser("alice@example.com", "Alice");
  bob = await t.createUser("bob@example.com", "Bob");
  carol = await t.createUser("carol@example.com", "Carol");
}, 60_000);

afterAll(async () => {
  await t.close();
});

// Feature: student-digital-notebook, Property 5: Delete cascade containment
// Validates: Requirements 2.5
describe("Property 5: delete cascade containment", () => {
  it(
    "deleting a notebook removes exactly its descendants and nothing else",
    async () => {
      await fc.assert(
        fc.asyncProperty(shapeArb, fc.nat(), async (shape, pick) => {
          await clearAll();
          const aliceTree = await seedOwner(alice, shape);
          await seedOwner(bob, [[2, 1], [1]]);
          const target = aliceTree[pick % aliceTree.length];

          const before = await currentIds();
          const expectedGone = emptySet();
          addNotebook(expectedGone, target);

          const deleted = await t.asUser(alice, (q) =>
            q.query("delete from notebooks where id = $1 returning id", [target.id])
          );
          expect(deleted).toHaveLength(1);

          const after = await currentIds();
          expect(after).toEqual(without(before, expectedGone));
          // Sanity: the delete actually removed the descendants it should have.
          expect(before.pages.length - after.pages.length).toBe(
            target.sections.reduce((n, s) => n + s.pages.length, 0)
          );
        }),
        // Each run seeds up to ~20 pages with dependents; 40 runs keeps PGlite quick.
        { numRuns: 40 }
      );
    },
    300_000
  );

  it(
    "deleting a section removes exactly its pages and their dependents, leaving siblings and the notebook",
    async () => {
      await fc.assert(
        fc.asyncProperty(
          shapeArb.filter((shape) => shape.some((sections) => sections.length > 0)),
          fc.nat(),
          async (shape, pick) => {
            await clearAll();
            const aliceTree = await seedOwner(alice, shape);
            await seedOwner(bob, [[2, 1], [1]]);
            const sections = aliceTree.flatMap((nb) => nb.sections);
            const target = sections[pick % sections.length];

            const before = await currentIds();
            const expectedGone = emptySet();
            addSection(expectedGone, target);

            const deleted = await t.asUser(alice, (q) =>
              q.query("delete from sections where id = $1 returning id", [target.id])
            );
            expect(deleted).toHaveLength(1);

            const after = await currentIds();
            expect(after).toEqual(without(before, expectedGone));
            // Notebooks and the notebook shares are untouched.
            expect(after.notebooks).toEqual(before.notebooks);
          }
        ),
        { numRuns: 40 }
      );
    },
    300_000
  );

  it("deleting a page removes only its checklist items, attachments, tag associations and page shares", async () => {
    await clearAll();
    const [notebook] = await seedOwner(alice, [[2, 1]]);
    const [first, second] = notebook.sections[0].pages;
    const before = await currentIds();
    const expectedGone = emptySet();
    addPage(expectedGone, first);

    await t.asUser(alice, (q) => q.query("delete from pages where id = $1", [first.id]));

    expect(await currentIds()).toEqual(without(before, expectedGone));
    // The sibling page keeps its dependents.
    expect(second.checklistIds).toHaveLength(2);
    const kept = await t.admin.query("select id from checklist_items where page_id = $1", [
      second.id,
    ]);
    expect(kept).toHaveLength(2);
  });

  it("does not let another student delete a notebook, so nothing cascades", async () => {
    await clearAll();
    const aliceTree = await seedOwner(alice, [[1, 2]]);
    const before = await currentIds();

    const deleted = await t.asUser(bob, (q) =>
      q.query("delete from notebooks where id = $1 returning id", [aliceTree[0].id])
    );
    expect(deleted).toEqual([]);
    const sectionDeleted = await t.asUser(bob, (q) =>
      q.query("delete from sections where id = $1 returning id", [aliceTree[0].sections[0].id])
    );
    expect(sectionDeleted).toEqual([]);
    expect(await currentIds()).toEqual(before);
  });

  it("keeps the subject, tag, task and reminder that pages and associations pointed at", async () => {
    await clearAll();
    const aliceTree = await seedOwner(alice, [[2]]);
    const before = await currentIds();
    await t.asUser(alice, (q) =>
      q.query("delete from notebooks where id = $1", [aliceTree[0].id])
    );
    const after = await currentIds();
    for (const table of ["tags", "subjects", "tasks", "reminders", "profiles"] as const) {
      expect(after[table], table).toEqual(before[table]);
      expect(after[table].length, table).toBeGreaterThan(0);
    }
    for (const table of ["notebooks", "sections", "pages", "checklist_items", "attachments", "tag_associations", "shares"] as const) {
      expect(after[table], table).toEqual([]);
    }
  });
});
