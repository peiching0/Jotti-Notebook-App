import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { createTestDb, type TestDb } from "./harness";

/**
 * Example-based checks that the migrations and harness behave as designed.
 * These verify the harness itself (task 3.5); the property-based ownership
 * test (task 3.6) builds on the same harness.
 */

let t: TestDb;
let alice: string;
let bob: string;
let carol: string;
let counter = 0;

interface Tree {
  notebookId: string;
  sectionId: string;
  pageId: string;
}

/** Create notebook > section > page as `owner` with unique names. */
async function seedTree(owner: string): Promise<Tree> {
  const n = ++counter;
  return t.asUser(owner, async (q) => {
    const [nb] = await q.query<{ id: string }>(
      "insert into notebooks (name) values ($1) returning id",
      [`Notebook ${n}`]
    );
    const [sec] = await q.query<{ id: string }>(
      "insert into sections (notebook_id, name) values ($1, $2) returning id",
      [nb.id, `Section ${n}`]
    );
    const [page] = await q.query<{ id: string }>(
      "insert into pages (section_id, title) values ($1, $2) returning id",
      [sec.id, `Page ${n}`]
    );
    return { notebookId: nb.id, sectionId: sec.id, pageId: page.id };
  });
}

async function share(
  owner: string,
  itemType: "notebook" | "page",
  itemId: string,
  recipient: string,
  level: "view" | "edit"
) {
  await t.asUser(owner, (q) =>
    q.query(
      "insert into shares (item_type, item_id, recipient_id, access_level) values ($1, $2, $3, $4)",
      [itemType, itemId, recipient, level]
    )
  );
}

beforeAll(async () => {
  t = await createTestDb();
  alice = await t.createUser("Alice@Example.com");
  bob = await t.createUser("bob@example.com", "Bob B");
  carol = await t.createUser("carol@example.com");
}, 60_000);

afterAll(async () => {
  await t.close();
});

describe("profiles", () => {
  it("creates a profile on sign-up with lowercased email and a default display name", async () => {
    const rows = await t.admin.query<{ email: string; display_name: string }>(
      "select email, display_name from profiles where id = $1",
      [alice]
    );
    expect(rows[0]).toEqual({ email: "alice@example.com", display_name: "Alice" });
  });

  it("uses the display name from sign-up metadata", async () => {
    const rows = await t.asUser(bob, (q) =>
      q.query<{ display_name: string }>("select display_name from profiles")
    );
    expect(rows).toEqual([{ display_name: "Bob B" }]);
  });

  it("lets a student edit display name but not email", async () => {
    await t.asUser(bob, (q) =>
      q.query("update profiles set display_name = 'Robert' where id = $1", [bob])
    );
    await expect(
      t.asUser(bob, (q) => q.query("update profiles set email = 'x@y.z' where id = $1", [bob]))
    ).rejects.toThrow();
  });

  it("resolves a registered email to a profile id", async () => {
    const rows = await t.asUser(bob, (q) =>
      q.query<{ id: string }>("select public.find_profile_id_by_email($1) as id", [
        " ALICE@example.com ",
      ])
    );
    expect(rows[0].id).toBe(alice);
  });
});

describe("ownership isolation", () => {
  it("hides, and refuses to modify, another student's rows", async () => {
    const tree = await seedTree(alice);

    const visible = await t.asUser(bob, (q) =>
      q.query("select id from notebooks where id = $1", [tree.notebookId])
    );
    expect(visible).toEqual([]);

    const updated = await t.asUser(bob, (q) =>
      q.query("update pages set title = 'hijack' where id = $1 returning id", [tree.pageId])
    );
    expect(updated).toEqual([]);

    const deleted = await t.asUser(bob, (q) =>
      q.query("delete from notebooks where id = $1 returning id", [tree.notebookId])
    );
    expect(deleted).toEqual([]);

    await expect(
      t.asUser(bob, (q) =>
        q.query("insert into sections (notebook_id, name) values ($1, 'intruder')", [
          tree.notebookId,
        ])
      )
    ).rejects.toThrow();

    const [page] = await t.admin.query<{ title: string }>(
      "select title from pages where id = $1",
      [tree.pageId]
    );
    expect(page.title).toMatch(/^Page /);
  });

  it("isolates owner-only tables such as tasks", async () => {
    await t.asUser(alice, (q) => q.query("insert into tasks (title) values ('alice task')"));
    const seen = await t.asUser(bob, (q) => q.query("select id from tasks"));
    expect(seen).toEqual([]);
    await expect(
      t.asUser(bob, (q) =>
        q.query("insert into tasks (owner_id, title) values ($1, 'forged')", [alice])
      )
    ).rejects.toThrow();
  });

  it("denies unauthenticated access", async () => {
    await expect(t.asAnon((q) => q.query("select * from notebooks"))).rejects.toThrow();
  });

  it("keeps login_attempts away from signed-in students", async () => {
    await expect(
      t.asUser(alice, (q) => q.query("select * from login_attempts"))
    ).rejects.toThrow();
  });
});

describe("sibling name uniqueness", () => {
  it("is case-sensitive: 'Math' and 'math' coexist, exact duplicates do not", async () => {
    await t.asUser(alice, (q) => q.query("insert into notebooks (name) values ('Math')"));
    await t.asUser(alice, (q) => q.query("insert into notebooks (name) values ('math')"));
    await expect(
      t.asUser(alice, (q) => q.query("insert into notebooks (name) values ('Math')"))
    ).rejects.toThrow();
  });

  it("rejects names that are blank or longer than 100 characters", async () => {
    await expect(
      t.asUser(alice, (q) => q.query("insert into notebooks (name) values ('   ')"))
    ).rejects.toThrow();
    await expect(
      t.asUser(alice, (q) => q.query("insert into notebooks (name) values ($1)", ["x".repeat(101)]))
    ).rejects.toThrow();
  });
});

describe("sharing", () => {
  it("lets a view recipient read everything inside but change nothing", async () => {
    const tree = await seedTree(alice);
    await share(alice, "notebook", tree.notebookId, bob, "view");

    for (const [table, id] of [
      ["notebooks", tree.notebookId],
      ["sections", tree.sectionId],
      ["pages", tree.pageId],
    ] as const) {
      const rows = await t.asUser(bob, (q) =>
        q.query(`select id from ${table} where id = $1`, [id])
      );
      expect(rows).toHaveLength(1);
    }

    expect(
      await t.asUser(bob, (q) =>
        q.query("update pages set title = 'x' where id = $1 returning id", [tree.pageId])
      )
    ).toEqual([]);
    expect(
      await t.asUser(bob, (q) =>
        q.query("delete from pages where id = $1 returning id", [tree.pageId])
      )
    ).toEqual([]);
    await expect(
      t.asUser(bob, (q) =>
        q.query("insert into pages (section_id, title) values ($1, 'new')", [tree.sectionId])
      )
    ).rejects.toThrow();
    // No re-sharing and no revoking.
    await expect(
      t.asUser(bob, (q) =>
        q.query(
          "insert into shares (item_type, item_id, owner_id, recipient_id, access_level) values ('notebook', $1, $2, $3, 'view')",
          [tree.notebookId, bob, carol]
        )
      )
    ).rejects.toThrow();
    expect(
      await t.asUser(bob, (q) => q.query("delete from shares returning id"))
    ).toEqual([]);
  });

  it("lets an edit recipient modify and delete contained items but not the top-level item", async () => {
    const tree = await seedTree(alice);
    await share(alice, "notebook", tree.notebookId, bob, "edit");

    const updated = await t.asUser(bob, (q) =>
      q.query("update pages set title = 'edited by bob' where id = $1 returning id", [
        tree.pageId,
      ])
    );
    expect(updated).toHaveLength(1);

    // Content bob creates belongs to the owner.
    const [created] = await t.asUser(bob, (q) =>
      q.query<{ id: string; owner_id: string }>(
        "insert into pages (section_id, title) values ($1, 'bob page') returning id, owner_id",
        [tree.sectionId]
      )
    );
    expect(created.owner_id).toBe(alice);

    const deletedPage = await t.asUser(bob, (q) =>
      q.query("delete from pages where id = $1 returning id", [created.id])
    );
    expect(deletedPage).toHaveLength(1);

    // Top-level notebook survives; ownership cannot be taken over.
    expect(
      await t.asUser(bob, (q) =>
        q.query("delete from notebooks where id = $1 returning id", [tree.notebookId])
      )
    ).toEqual([]);
    await expect(
      t.asUser(bob, (q) =>
        q.query("update notebooks set owner_id = $1 where id = $2", [bob, tree.notebookId])
      )
    ).rejects.toThrow();

    // No re-sharing, no revoking.
    await expect(
      t.asUser(bob, (q) =>
        q.query(
          "insert into shares (item_type, item_id, owner_id, recipient_id, access_level) values ('notebook', $1, $2, $3, 'edit')",
          [tree.notebookId, bob, carol]
        )
      )
    ).rejects.toThrow();
    expect(
      await t.asUser(bob, (q) => q.query("delete from shares returning id"))
    ).toEqual([]);

    const [page] = await t.admin.query<{ title: string }>(
      "select title from pages where id = $1",
      [tree.pageId]
    );
    expect(page.title).toBe("edited by bob");
  });

  it("does not let an edit recipient delete a page that is itself the shared top-level item", async () => {
    const tree = await seedTree(alice);
    await share(alice, "page", tree.pageId, bob, "edit");

    expect(
      await t.asUser(bob, (q) =>
        q.query("update pages set description = 'ok' where id = $1 returning id", [tree.pageId])
      )
    ).toHaveLength(1);
    expect(
      await t.asUser(bob, (q) =>
        q.query("delete from pages where id = $1 returning id", [tree.pageId])
      )
    ).toEqual([]);
  });

  it("shares a single page without exposing its notebook or section", async () => {
    const tree = await seedTree(alice);
    await share(alice, "page", tree.pageId, bob, "view");

    expect(
      await t.asUser(bob, (q) => q.query("select id from pages where id = $1", [tree.pageId]))
    ).toHaveLength(1);
    expect(
      await t.asUser(bob, (q) =>
        q.query("select id from sections where id = $1", [tree.sectionId])
      )
    ).toEqual([]);
    expect(
      await t.asUser(bob, (q) =>
        q.query("select id from notebooks where id = $1", [tree.notebookId])
      )
    ).toEqual([]);
  });

  it("removes access to the item and its contents on revoke", async () => {
    const tree = await seedTree(alice);
    await share(alice, "notebook", tree.notebookId, bob, "edit");
    expect(
      await t.asUser(bob, (q) => q.query("select id from pages where id = $1", [tree.pageId]))
    ).toHaveLength(1);

    const revoked = await t.asUser(alice, (q) =>
      q.query("delete from shares where item_id = $1 and recipient_id = $2 returning id", [
        tree.notebookId,
        bob,
      ])
    );
    expect(revoked).toHaveLength(1);

    for (const [table, id] of [
      ["notebooks", tree.notebookId],
      ["sections", tree.sectionId],
      ["pages", tree.pageId],
    ] as const) {
      expect(
        await t.asUser(bob, (q) => q.query(`select id from ${table} where id = $1`, [id]))
      ).toEqual([]);
    }
  });

  it("gives non-recipients no access", async () => {
    const tree = await seedTree(alice);
    await share(alice, "notebook", tree.notebookId, bob, "edit");
    expect(
      await t.asUser(carol, (q) => q.query("select id from pages where id = $1", [tree.pageId]))
    ).toEqual([]);
  });

  it("rejects sharing with yourself and sharing an item you do not own", async () => {
    const tree = await seedTree(alice);
    await expect(share(alice, "notebook", tree.notebookId, alice, "view")).rejects.toThrow();
    await expect(share(bob, "notebook", tree.notebookId, carol, "view")).rejects.toThrow();
  });

  it("lists recipients for the owner only", async () => {
    const tree = await seedTree(alice);
    await share(alice, "notebook", tree.notebookId, bob, "view");

    const ownerView = await t.asUser(alice, (q) =>
      q.query<{ email: string; access_level: string }>(
        "select email, access_level from public.share_recipients('notebook', $1)",
        [tree.notebookId]
      )
    );
    expect(ownerView).toEqual([{ email: "bob@example.com", access_level: "view" }]);

    const bobView = await t.asUser(bob, (q) =>
      q.query("select * from public.share_recipients('notebook', $1)", [tree.notebookId])
    );
    expect(bobView).toEqual([]);
  });
});

describe("hierarchy behavior", () => {
  it("deletes exactly the subtree and leaves other items untouched", async () => {
    const a = await seedTree(alice);
    const b = await seedTree(alice);

    await t.asUser(alice, (q) => q.query("delete from notebooks where id = $1", [a.notebookId]));

    const gone = await t.admin.query(
      "select (select count(*) from sections where id = $1) + (select count(*) from pages where id = $2) as n",
      [a.sectionId, a.pageId]
    );
    expect(Number((gone[0] as { n: unknown }).n)).toBe(0);
    const kept = await t.admin.query("select id from pages where id = $1", [b.pageId]);
    expect(kept).toHaveLength(1);
  });

  it("moves a page only into a section the caller can edit", async () => {
    const a = await seedTree(alice);
    const b = await seedTree(alice);

    const moved = await t.asUser(alice, (q) =>
      q.query("update pages set section_id = $1 where id = $2 returning id", [
        b.sectionId,
        a.pageId,
      ])
    );
    expect(moved).toHaveLength(1);

    // Bob can edit only notebook c. Moving its page into alice's unshared
    // notebook b is refused, and the page stays where it was.
    const c = await seedTree(alice);
    await share(alice, "notebook", c.notebookId, bob, "edit");
    await expect(
      t.asUser(bob, (q) =>
        q.query("update pages set section_id = $1 where id = $2", [b.sectionId, c.pageId])
      )
    ).rejects.toThrow();
    const [still] = await t.admin.query<{ section_id: string }>(
      "select section_id from pages where id = $1",
      [c.pageId]
    );
    expect(still.section_id).toBe(c.sectionId);
  });

  it("advances the page version only when content changes, so pin/title changes never conflict with a save", async () => {
    const tree = await seedTree(alice);
    const read = async () => {
      const [row] = await t.admin.query<{ version: string; last_edited_at: string }>(
        "select version, last_edited_at from pages where id = $1",
        [tree.pageId]
      );
      return { version: Number(row.version), editedAt: String(row.last_edited_at) };
    };
    const before = await read();

    // Pin and favorite change neither the version nor last_edited_at.
    await t.asUser(alice, (q) =>
      q.query("update pages set pinned = true, favorite = true where id = $1", [tree.pageId])
    );
    const afterFlags = await read();
    expect(afterFlags).toEqual(before);

    // A title change moves last_edited_at but not the content version.
    await t.asUser(alice, (q) =>
      q.query("update pages set title = 'Renamed' where id = $1", [tree.pageId])
    );
    const afterTitle = await read();
    expect(afterTitle.version).toBe(before.version);

    // A content change advances the version by exactly one.
    await t.asUser(alice, (q) =>
      q.query(
        `update pages set content_doc = '{"type":"doc","content":[{"type":"paragraph"}]}'::jsonb where id = $1`,
        [tree.pageId]
      )
    );
    const afterContent = await read();
    expect(afterContent.version).toBe(before.version + 1);

    // Writing identical content again is not a new version.
    await t.asUser(alice, (q) =>
      q.query(
        `update pages set content_doc = '{"type":"doc","content":[{"type":"paragraph"}]}'::jsonb where id = $1`,
        [tree.pageId]
      )
    );
    expect((await read()).version).toBe(afterContent.version);
  });
});

describe("subjects", () => {
  it("clears the subject on pages when the subject is deleted and keeps the pages", async () => {
    const tree = await seedTree(alice);
    const [subject] = await t.asUser(alice, (q) =>
      q.query<{ id: string }>(
        "insert into subjects (name, color) values ('Biology', '#a3e635') returning id"
      )
    );
    await t.asUser(alice, (q) =>
      q.query("update pages set subject_id = $1 where id = $2", [subject.id, tree.pageId])
    );
    await t.asUser(alice, (q) => q.query("delete from subjects where id = $1", [subject.id]));

    const [page] = await t.admin.query<{ subject_id: string | null; owner_id: string }>(
      "select subject_id, owner_id from pages where id = $1",
      [tree.pageId]
    );
    expect(page.subject_id).toBeNull();
    expect(page.owner_id).toBe(alice);
  });

  it("refuses a page that points at someone else's subject, and invalid colors", async () => {
    const tree = await seedTree(alice);
    const [bobSubject] = await t.asUser(bob, (q) =>
      q.query<{ id: string }>(
        "insert into subjects (name, color) values ('Chem', '#fff') returning id"
      )
    );
    await expect(
      t.asUser(alice, (q) =>
        q.query("update pages set subject_id = $1 where id = $2", [bobSubject.id, tree.pageId])
      )
    ).rejects.toThrow();
    await expect(
      t.asUser(alice, (q) =>
        q.query("insert into subjects (name, color) values ('Bad', 'red')")
      )
    ).rejects.toThrow();
  });
});

describe("tags and reminders", () => {
  it("enforces case-insensitive tag uniqueness per owner", async () => {
    await t.asUser(alice, (q) => q.query("insert into tags (name) values ('Exam')"));
    await expect(
      t.asUser(alice, (q) => q.query("insert into tags (name) values ('exam')"))
    ).rejects.toThrow();
    // Another student may use the same name.
    await t.asUser(bob, (q) => q.query("insert into tags (name) values ('exam')"));
  });

  it("only associates tags with targets the student owns, and cleans up with the target", async () => {
    const mine = await seedTree(alice);
    const theirs = await seedTree(bob);
    const [tag] = await t.asUser(alice, (q) =>
      q.query<{ id: string }>("insert into tags (name) values ('lecture') returning id")
    );

    await t.asUser(alice, (q) =>
      q.query(
        "insert into tag_associations (tag_id, target_type, target_id) values ($1, 'page', $2)",
        [tag.id, mine.pageId]
      )
    );
    await expect(
      t.asUser(alice, (q) =>
        q.query(
          "insert into tag_associations (tag_id, target_type, target_id) values ($1, 'page', $2)",
          [tag.id, theirs.pageId]
        )
      )
    ).rejects.toThrow();

    await t.asUser(alice, (q) => q.query("delete from pages where id = $1", [mine.pageId]));
    const left = await t.admin.query("select id from tag_associations where tag_id = $1", [
      tag.id,
    ]);
    expect(left).toEqual([]);
  });

  it("creates reminders only on owned targets and removes them with the target", async () => {
    const [task] = await t.asUser(alice, (q) =>
      q.query<{ id: string }>("insert into tasks (title) values ('essay') returning id")
    );
    await t.asUser(alice, (q) =>
      q.query(
        "insert into reminders (target_type, target_id, remind_at) values ('task', $1, now() + interval '1 day')",
        [task.id]
      )
    );
    await expect(
      t.asUser(bob, (q) =>
        q.query(
          "insert into reminders (target_type, target_id, remind_at) values ('task', $1, now() + interval '1 day')",
          [task.id]
        )
      )
    ).rejects.toThrow();

    await t.asUser(alice, (q) => q.query("delete from tasks where id = $1", [task.id]));
    expect(
      await t.admin.query("select id from reminders where target_id = $1", [task.id])
    ).toEqual([]);
  });
});

describe("constraints", () => {
  it("rejects events that end before they start", async () => {
    await expect(
      t.asUser(alice, (q) =>
        q.query(
          "insert into events (title, start_time, end_time) values ('x', '2027-01-02T10:00Z', '2027-01-02T09:00Z')"
        )
      )
    ).rejects.toThrow();
  });

  it("keeps goal progress in [0, 100] and completed goals at 100", async () => {
    await expect(
      t.asUser(alice, (q) => q.query("insert into goals (title, progress) values ('g', 101)"))
    ).rejects.toThrow();
    await expect(
      t.asUser(alice, (q) =>
        q.query("insert into goals (title, progress, completed) values ('g', 50, true)")
      )
    ).rejects.toThrow();
    await t.asUser(alice, (q) =>
      q.query("insert into goals (title, progress, completed) values ('g', 100, true)")
    );
  });

  it("rejects invalid priorities and out-of-range attachment sizes", async () => {
    const tree = await seedTree(alice);
    await expect(
      t.asUser(alice, (q) =>
        q.query("insert into tasks (title, priority) values ('t', 'Urgent')")
      )
    ).rejects.toThrow();
    for (const size of [0, 26214401]) {
      await expect(
        t.asUser(alice, (q) =>
          q.query(
            "insert into attachments (page_id, filename, storage_path, size_bytes) values ($1, 'f.txt', $2, $3)",
            [tree.pageId, `${tree.pageId}/${size}`, size]
          )
        )
      ).rejects.toThrow();
    }
    await t.asUser(alice, (q) =>
      q.query(
        "insert into attachments (page_id, filename, storage_path, size_bytes) values ($1, 'f.txt', $2, 26214400)",
        [tree.pageId, `${tree.pageId}/max`]
      )
    );
  });
});

describe("templates", () => {
  it("seeds the ten fixed templates, readable but not writable by students", async () => {
    const rows = await t.asUser(alice, (q) =>
      q.query<{ name: string }>("select name from templates order by sort_order")
    );
    expect(rows.map((r) => r.name)).toEqual([
      "Lecture Notes",
      "Chapter Summaries",
      "Reading Notes",
      "Research Notes",
      "Assignment Notes",
      "Group Project Notes",
      "Meeting Notes",
      "Revision Notes",
      "Exam Preparation Notes",
      "AI Reading Analysis",
    ]);
    await expect(
      t.asUser(alice, (q) =>
        q.query("insert into templates (name, structure_doc) values ('Mine', '{}'::jsonb)")
      )
    ).rejects.toThrow();
  });

  it("stores each template as a doc node with headings", async () => {
    const [row] = await t.admin.query<{ structure_doc: { type: string; content: unknown[] } }>(
      "select structure_doc from templates where name = 'Meeting Notes'"
    );
    expect(row.structure_doc.type).toBe("doc");
    expect(row.structure_doc.content).toHaveLength(10);
  });
});

describe("attachment storage policies", () => {
  it("follows page access: owner and edit write, view reads, others nothing", async () => {
    const tree = await seedTree(alice);
    await share(alice, "notebook", tree.notebookId, bob, "view");
    const objectName = `${tree.pageId}/file.txt`;

    await t.asUser(alice, (q) =>
      q.query("insert into storage.objects (bucket_id, name) values ('attachments', $1)", [
        objectName,
      ])
    );

    expect(
      await t.asUser(bob, (q) =>
        q.query("select name from storage.objects where name = $1", [objectName])
      )
    ).toHaveLength(1);
    await expect(
      t.asUser(bob, (q) =>
        q.query("insert into storage.objects (bucket_id, name) values ('attachments', $1)", [
          `${tree.pageId}/bob.txt`,
        ])
      )
    ).rejects.toThrow();
    expect(
      await t.asUser(bob, (q) =>
        q.query("delete from storage.objects where name = $1 returning id", [objectName])
      )
    ).toEqual([]);
    expect(
      await t.asUser(carol, (q) =>
        q.query("select name from storage.objects where name = $1", [objectName])
      )
    ).toEqual([]);

    await t.admin.query("delete from shares where recipient_id = $1 and item_id = $2", [
      bob,
      tree.notebookId,
    ]);
    await share(alice, "notebook", tree.notebookId, bob, "edit");
    await t.asUser(bob, (q) =>
      q.query("insert into storage.objects (bucket_id, name) values ('attachments', $1)", [
        `${tree.pageId}/bob.txt`,
      ])
    );
  });

  it("denies objects whose first path segment is not a page id", async () => {
    await expect(
      t.asUser(alice, (q) =>
        q.query("insert into storage.objects (bucket_id, name) values ('attachments', 'not-a-uuid/x')")
      )
    ).rejects.toThrow();
  });
});
