import { describe, it, expect, beforeAll, afterAll } from "vitest";
import fc from "fast-check";
import { createTestDb, type TestDb } from "./harness";

/**
 * Sharing under Row Level Security (Requirement 10). Each property run seeds
 * its own notebook tree, so a run clears the notebooks table first; shares
 * go with their items through the purge trigger.
 */

type Level = "view" | "edit";

let t: TestDb;
let owner: string;
let recipient: string;
let outsider: string;
let counter = 0;

interface Tree {
  notebookId: string;
  sections: { id: string; pageIds: string[] }[];
}

const allPageIds = (tree: Tree): string[] => tree.sections.flatMap((section) => section.pageIds);

/** Create notebook > sections > pages as the owner, with unique names. */
async function seedTree(pageCounts: readonly number[]): Promise<Tree> {
  const n = ++counter;
  return t.asUser(owner, async (q) => {
    const [nb] = await q.query<{ id: string }>(
      "insert into notebooks (name) values ($1) returning id",
      [`Notebook ${n}`]
    );
    const sections: Tree["sections"] = [];
    for (let i = 0; i < pageCounts.length; i++) {
      const [section] = await q.query<{ id: string }>(
        "insert into sections (notebook_id, name) values ($1, $2) returning id",
        [nb.id, `Section ${i}`]
      );
      const pageIds: string[] = [];
      for (let j = 0; j < pageCounts[i]; j++) {
        const [page] = await q.query<{ id: string }>(
          "insert into pages (section_id, title) values ($1, $2) returning id",
          [section.id, `Page ${i}.${j}`]
        );
        pageIds.push(page.id);
      }
      sections.push({ id: section.id, pageIds });
    }
    return { notebookId: nb.id, sections };
  });
}

async function shareNotebook(notebookId: string, to: string, level: Level): Promise<string> {
  const [row] = await t.asUser(owner, (q) =>
    q.query<{ id: string }>(
      "insert into shares (item_type, item_id, recipient_id, access_level) values ('notebook', $1, $2, $3) returning id",
      [notebookId, to, level]
    )
  );
  return row.id;
}

async function levelOf(type: string, id: string, user: string): Promise<string> {
  const [row] = await t.admin.query<{ level: string }>(
    "select public.access_level($1, $2::uuid, $3::uuid) as level",
    [type, id, user]
  );
  return row.level;
}

/** How many notebooks, sections and pages `user` can read through RLS. */
async function visibleCounts(user: string) {
  return t.asUser(user, async (q) => {
    const count = async (table: "notebooks" | "sections" | "pages") =>
      (await q.query(`select id from ${table}`)).length;
    return {
      notebooks: await count("notebooks"),
      sections: await count("sections"),
      pages: await count("pages"),
    };
  });
}

async function clearNotebooks(): Promise<void> {
  await t.admin.query("delete from notebooks");
}

const treeArb = fc.array(fc.integer({ min: 0, max: 3 }), { minLength: 1, maxLength: 3 });
const levelArb = fc.constantFrom<Level>("view", "edit");

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com", "Olivia Owner");
  recipient = await t.createUser("recipient@example.com", "Riley Recipient");
  outsider = await t.createUser("outsider@example.com");
}, 60_000);

afterAll(async () => {
  await t.close();
});

// Feature: student-digital-notebook, Property 16: Share grants and revocation over contained items
// Validates: Requirements 10.1, 10.6
describe("Property 16: share grants and revocation over contained items", () => {
  it(
    "grants the shared level to every contained item, none to others, and none after revoke",
    async () => {
      await fc.assert(
        fc.asyncProperty(treeArb, levelArb, async (pageCounts, level) => {
          await clearNotebooks();
          const tree = await seedTree(pageCounts);
          const pageIds = allPageIds(tree);
          const items: [string, string][] = [
            ["notebook", tree.notebookId],
            ...tree.sections.map((s): [string, string] => ["section", s.id]),
            ...pageIds.map((id): [string, string] => ["page", id]),
          ];
          const expected = {
            notebooks: 1,
            sections: tree.sections.length,
            pages: pageIds.length,
          };
          const nothing = { notebooks: 0, sections: 0, pages: 0 };

          // Before the share nobody else has any access.
          for (const [type, id] of items) {
            expect(await levelOf(type, id, recipient)).toBe("none");
          }

          const shareId = await shareNotebook(tree.notebookId, recipient, level);

          for (const [type, id] of items) {
            expect(await levelOf(type, id, recipient)).toBe(level);
            expect(await levelOf(type, id, outsider)).toBe("none");
            expect(await levelOf(type, id, owner)).toBe("owner");
          }
          expect(await visibleCounts(recipient)).toEqual(expected);
          expect(await visibleCounts(outsider)).toEqual(nothing);

          // Revoking removes access to the item and everything inside it.
          const revoked = await t.asUser(owner, (q) =>
            q.query("delete from shares where id = $1 returning id", [shareId])
          );
          expect(revoked).toHaveLength(1);

          for (const [type, id] of items) {
            expect(await levelOf(type, id, recipient)).toBe("none");
          }
          expect(await visibleCounts(recipient)).toEqual(nothing);
          // The owner keeps everything.
          expect(await visibleCounts(owner)).toEqual(expected);
        }),
        { numRuns: 20 }
      );
    },
    240_000
  );
});

// Feature: student-digital-notebook, Property 17: Access-level permission matrix
// Validates: Requirements 10.7, 10.8
describe("Property 17: access-level permission matrix", () => {
  // Every section holds at least one page, so a contained page always exists.
  const pagedTreeArb = fc.array(fc.integer({ min: 1, max: 3 }), { minLength: 1, maxLength: 3 });

  async function pageTitle(pageId: string): Promise<string | undefined> {
    const rows = await t.admin.query<{ title: string }>("select title from pages where id = $1", [
      pageId,
    ]);
    return rows[0]?.title;
  }

  async function shareLevel(shareId: string): Promise<string | undefined> {
    const rows = await t.admin.query<{ access_level: string }>(
      "select access_level from shares where id = $1",
      [shareId]
    );
    return rows[0]?.access_level;
  }

  /** Re-share attempts (as the recipient, and forging the owner) must throw. */
  async function expectReshareDenied(notebookId: string, shareId: string) {
    await expect(
      t.asUser(recipient, (q) =>
        q.query(
          "insert into shares (item_type, item_id, owner_id, recipient_id, access_level) values ('notebook', $1, $2, $3, 'view')",
          [notebookId, recipient, outsider]
        )
      )
    ).rejects.toThrow();
    await expect(
      t.asUser(recipient, (q) =>
        q.query(
          "insert into shares (item_type, item_id, owner_id, recipient_id, access_level) values ('notebook', $1, $2, $3, 'view')",
          [notebookId, owner, outsider]
        )
      )
    ).rejects.toThrow();
    const sharesNow = await t.admin.query("select id from shares where item_id = $1", [notebookId]);
    expect(sharesNow).toHaveLength(1);
    expect((sharesNow[0] as { id: string }).id).toBe(shareId);
  }

  /** Revoking and changing the level of a share are owner-only. */
  async function expectRevokeDenied(shareId: string, level: Level) {
    const deleted = await t.asUser(recipient, (q) =>
      q.query("delete from shares where id = $1 returning id", [shareId])
    );
    expect(deleted).toEqual([]);
    const updated = await t.asUser(recipient, (q) =>
      q.query("update shares set access_level = 'edit' where id = $1 returning id", [shareId])
    );
    expect(updated).toEqual([]);
    expect(await shareLevel(shareId)).toBe(level);
  }

  it(
    "lets a view recipient read but denies modify, delete, re-share and revoke",
    async () => {
      await fc.assert(
        fc.asyncProperty(pagedTreeArb, fc.nat(), async (pageCounts, pick) => {
          await clearNotebooks();
          const tree = await seedTree(pageCounts);
          const pageIds = allPageIds(tree);
          const pageId = pageIds[pick % pageIds.length];
          const section = tree.sections.find((s) => s.pageIds.includes(pageId));
          if (!section) throw new Error("page has no section");
          const title = (await pageTitle(pageId)) as string;
          const shareId = await shareNotebook(tree.notebookId, recipient, "view");

          // Read.
          const read = await t.asUser(recipient, (q) =>
            q.query("select id from pages where id = $1", [pageId])
          );
          expect(read).toHaveLength(1);

          // Modify: zero rows, data unchanged.
          const modified = await t.asUser(recipient, (q) =>
            q.query("update pages set title = 'tampered' where id = $1 returning id", [pageId])
          );
          expect(modified).toEqual([]);
          const renamed = await t.asUser(recipient, (q) =>
            q.query("update sections set name = 'tampered' where id = $1 returning id", [
              section.id,
            ])
          );
          expect(renamed).toEqual([]);
          await expect(
            t.asUser(recipient, (q) =>
              q.query("insert into pages (section_id, title) values ($1, 'extra')", [section.id])
            )
          ).rejects.toThrow();

          // Delete.
          const deletions: [string, string][] = [
            ["delete from pages where id = $1 returning id", pageId],
            ["delete from sections where id = $1 returning id", section.id],
            ["delete from notebooks where id = $1 returning id", tree.notebookId],
          ];
          for (const [sql, id] of deletions) {
            expect(await t.asUser(recipient, (q) => q.query(sql, [id]))).toEqual([]);
          }

          await expectReshareDenied(tree.notebookId, shareId);
          await expectRevokeDenied(shareId, "view");

          expect(await pageTitle(pageId)).toBe(title);
          expect(await levelOf("page", pageId, recipient)).toBe("view");
          expect(await visibleCounts(owner)).toEqual({
            notebooks: 1,
            sections: tree.sections.length,
            pages: pageIds.length,
          });
        }),
        { numRuns: 20 }
      );
    },
    240_000
  );

  it(
    "lets an edit recipient modify and delete contained items but not the top-level item, re-share or revoke",
    async () => {
      await fc.assert(
        fc.asyncProperty(pagedTreeArb, fc.nat(), async (pageCounts, pick) => {
          await clearNotebooks();
          const tree = await seedTree(pageCounts);
          const pageIds = allPageIds(tree);
          const pageId = pageIds[pick % pageIds.length];
          const section = tree.sections.find((s) => s.pageIds.includes(pageId));
          if (!section) throw new Error("page has no section");
          const shareId = await shareNotebook(tree.notebookId, recipient, "edit");

          // Modify a page and a section.
          const modified = await t.asUser(recipient, (q) =>
            q.query("update pages set title = 'edited' where id = $1 returning id", [pageId])
          );
          expect(modified).toHaveLength(1);
          expect(await pageTitle(pageId)).toBe("edited");
          const renamed = await t.asUser(recipient, (q) =>
            q.query("update sections set name = 'Renamed' where id = $1 returning id", [
              section.id,
            ])
          );
          expect(renamed).toHaveLength(1);

          // The top-level notebook and the share itself are off limits.
          expect(
            await t.asUser(recipient, (q) =>
              q.query("delete from notebooks where id = $1 returning id", [tree.notebookId])
            )
          ).toEqual([]);
          await expectReshareDenied(tree.notebookId, shareId);
          await expectRevokeDenied(shareId, "edit");
          expect(
            await t.admin.query("select id from notebooks where id = $1", [tree.notebookId])
          ).toHaveLength(1);

          // Delete contained items: the page, then its section.
          const deletedPage = await t.asUser(recipient, (q) =>
            q.query("delete from pages where id = $1 returning id", [pageId])
          );
          expect(deletedPage).toHaveLength(1);
          expect(await pageTitle(pageId)).toBeUndefined();

          const deletedSection = await t.asUser(recipient, (q) =>
            q.query("delete from sections where id = $1 returning id", [section.id])
          );
          expect(deletedSection).toHaveLength(1);
          expect(
            await t.admin.query("select id from sections where id = $1", [section.id])
          ).toEqual([]);

          // The share and the notebook survive all of that.
          expect(await shareLevel(shareId)).toBe("edit");
          expect(
            await t.admin.query("select id from notebooks where id = $1", [tree.notebookId])
          ).toHaveLength(1);
        }),
        { numRuns: 20 }
      );
    },
    240_000
  );
});

describe("recipient listing (R10.5)", () => {
  it("lists each recipient and level for the owner, and nothing for anyone else", async () => {
    await clearNotebooks();
    const tree = await seedTree([1]);
    const other = await seedTree([1]);
    await shareNotebook(tree.notebookId, recipient, "view");
    await shareNotebook(tree.notebookId, outsider, "edit");

    const ownerView = await t.asUser(owner, (q) =>
      q.query<{ email: string; display_name: string; access_level: string }>(
        "select email, display_name, access_level from public.share_recipients('notebook', $1)",
        [tree.notebookId]
      )
    );
    expect([...ownerView].sort((a, b) => a.email.localeCompare(b.email))).toEqual([
      { email: "outsider@example.com", display_name: "outsider", access_level: "edit" },
      { email: "recipient@example.com", display_name: "Riley Recipient", access_level: "view" },
    ]);

    const recipientView = await t.asUser(recipient, (q) =>
      q.query("select * from public.share_recipients('notebook', $1)", [tree.notebookId])
    );
    expect(recipientView).toEqual([]);

    const unshared = await t.asUser(owner, (q) =>
      q.query("select * from public.share_recipients('notebook', $1)", [other.notebookId])
    );
    expect(unshared).toEqual([]);
  });

  it("changes the level in place when the owner updates a share", async () => {
    await clearNotebooks();
    const tree = await seedTree([1]);
    const shareId = await shareNotebook(tree.notebookId, recipient, "view");

    const updated = await t.asUser(owner, (q) =>
      q.query("update shares set access_level = 'edit' where id = $1 returning id", [shareId])
    );
    expect(updated).toHaveLength(1);
    expect(await levelOf("page", tree.sections[0].pageIds[0], recipient)).toBe("edit");

    // A second share for the same (item, recipient) is a unique violation.
    await expect(shareNotebook(tree.notebookId, recipient, "view")).rejects.toThrow();
  });

  it("rejects sharing with yourself and sharing an item you do not own", async () => {
    await clearNotebooks();
    const tree = await seedTree([1]);
    await expect(shareNotebook(tree.notebookId, owner, "view")).rejects.toThrow();
    await expect(
      t.asUser(outsider, (q) =>
        q.query(
          "insert into shares (item_type, item_id, recipient_id, access_level) values ('notebook', $1, $2, 'view')",
          [tree.notebookId, recipient]
        )
      )
    ).rejects.toThrow();
  });
});
