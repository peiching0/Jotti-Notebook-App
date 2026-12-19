import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { createTestDb, type TestDb } from "./harness";

/**
 * End-to-end flow integration test at the database level (task 24.2).
 *
 * NOTE: this runs against the in-process PGlite Postgres harness with the real
 * migrations applied (tests/db/harness.ts). It is NOT a run against a live
 * Supabase project: there is no GoTrue, PostgREST, Storage service or network.
 * Sign-up is modelled by inserting into auth.users (the profile trigger does
 * the rest) and each "request" is a transaction under the `authenticated` role
 * with that user's JWT claims, so Row Level Security is exercised exactly as in
 * the other tests/db files.
 *
 * Flow, in order, with RLS outcomes asserted at every step (steps share state):
 *   register two students
 *   > notebook / section / page
 *   > edit content (version advances only when content_doc changes)
 *   > tag and subject association
 *   > share with the other student: view, then edit, then revoke
 *   > flashcard deck + review mark
 *   > reminder, notification and cleanup
 */

let t: TestDb;
let alice: string;
let bob: string;

let notebookId: string;
let sectionId: string;
let pageId: string;
let subjectId: string;
let tagId: string;
let shareId: string;
let deckId: string;
let cardId: string;
let taskId: string;
let reminderId: string;

const DOC_A = JSON.stringify({
  type: "doc",
  content: [{ type: "paragraph", content: [{ type: "text", text: "Mitochondria" }] }],
});
const DOC_B = JSON.stringify({
  type: "doc",
  content: [{ type: "paragraph", content: [{ type: "text", text: "Ribosomes" }] }],
});

async function pageRow(id: string) {
  const [row] = await t.admin.query<{
    version: string;
    title: string;
    owner_id: string;
    last_edited_at: string;
    subject_id: string | null;
  }>("select version, title, owner_id, last_edited_at, subject_id from pages where id = $1", [id]);
  return { ...row, version: Number(row.version) };
}

beforeAll(async () => {
  t = await createTestDb();
}, 60_000);

afterAll(async () => {
  await t.close();
});

describe("student flow (PGlite harness, not live Supabase)", () => {
  it("1. registers two students with their own profiles and nothing else visible", async () => {
    alice = await t.createUser("Alice@Example.com", "Alice");
    bob = await t.createUser("bob@example.com", "Bob");

    const aliceView = await t.asUser(alice, (q) =>
      q.query<{ id: string; email: string; display_name: string }>(
        "select id, email, display_name from profiles"
      )
    );
    expect(aliceView).toEqual([{ id: alice, email: "alice@example.com", display_name: "Alice" }]);
    const bobView = await t.asUser(bob, (q) => q.query<{ id: string }>("select id from profiles"));
    expect(bobView).toEqual([{ id: bob }]);

    // A second account with the same email (different case) is refused.
    await expect(t.createUser("ALICE@example.com")).rejects.toThrow();
  });

  it("2. creates notebook > section > page for the owner only", async () => {
    await t.asUser(alice, async (q) => {
      const [nb] = await q.query<{ id: string }>(
        "insert into notebooks (name) values ('Biology') returning id"
      );
      const [sec] = await q.query<{ id: string }>(
        "insert into sections (notebook_id, name) values ($1, 'Cells') returning id",
        [nb.id]
      );
      const [page] = await q.query<{ id: string }>(
        "insert into pages (section_id, title) values ($1, 'Organelles') returning id",
        [sec.id]
      );
      notebookId = nb.id;
      sectionId = sec.id;
      pageId = page.id;
    });

    const row = await pageRow(pageId);
    expect(row.owner_id).toBe(alice);
    expect(row.version).toBe(1);

    for (const [table, id] of [
      ["notebooks", notebookId],
      ["sections", sectionId],
      ["pages", pageId],
    ] as const) {
      expect(await t.asUser(bob, (q) => q.query(`select id from ${table} where id = $1`, [id]))).toEqual([]);
    }
    // Duplicate sibling names are refused; Bob cannot add to Alice's notebook.
    await expect(
      t.asUser(alice, (q) => q.query("insert into notebooks (name) values ('Biology')"))
    ).rejects.toThrow();
    await expect(
      t.asUser(bob, (q) =>
        q.query("insert into sections (notebook_id, name) values ($1, 'Intruder')", [notebookId])
      )
    ).rejects.toThrow();
  });

  it("3. bumps the page version only when content_doc changes", async () => {
    const v1 = await pageRow(pageId);

    // Metadata-only edits leave the version alone.
    await t.asUser(alice, (q) =>
      q.query("update pages set pinned = true, favorite = true where id = $1", [pageId])
    );
    expect((await pageRow(pageId)).version).toBe(1);
    await t.asUser(alice, (q) =>
      q.query("update pages set title = 'Cell organelles' where id = $1", [pageId])
    );
    expect((await pageRow(pageId)).version).toBe(1);

    // First real content change: version 2.
    await t.asUser(alice, (q) =>
      q.query("update pages set content_doc = $1::jsonb where id = $2", [DOC_A, pageId])
    );
    const v2 = await pageRow(pageId);
    expect(v2.version).toBe(2);
    expect(new Date(v2.last_edited_at).getTime()).toBeGreaterThanOrEqual(
      new Date(v1.last_edited_at).getTime()
    );

    // Saving identical content again is not a new version.
    await t.asUser(alice, (q) =>
      q.query("update pages set content_doc = $1::jsonb where id = $2", [DOC_A, pageId])
    );
    expect((await pageRow(pageId)).version).toBe(2);

    // Optimistic-concurrency style save: only matches when the version is current.
    const stale = await t.asUser(alice, (q) =>
      q.query(
        "update pages set content_doc = $1::jsonb where id = $2 and version = $3 returning id",
        [DOC_B, pageId, 1]
      )
    );
    expect(stale).toEqual([]);
    const fresh = await t.asUser(alice, (q) =>
      q.query(
        "update pages set content_doc = $1::jsonb where id = $2 and version = $3 returning id",
        [DOC_B, pageId, 2]
      )
    );
    expect(fresh).toHaveLength(1);
    expect((await pageRow(pageId)).version).toBe(3);

    // Bob cannot edit it at all.
    expect(
      await t.asUser(bob, (q) =>
        q.query("update pages set content_doc = $1::jsonb where id = $2 returning id", [
          DOC_A,
          pageId,
        ])
      )
    ).toEqual([]);
    expect((await pageRow(pageId)).version).toBe(3);
  });

  it("4. associates a tag and a subject with the page, privately", async () => {
    await t.asUser(alice, async (q) => {
      const [subject] = await q.query<{ id: string }>(
        "insert into subjects (name, color) values ('Biology', '#22c55e') returning id"
      );
      const [tag] = await q.query<{ id: string }>(
        "insert into tags (name) values ('exam') returning id"
      );
      subjectId = subject.id;
      tagId = tag.id;
      await q.query("update pages set subject_id = $1 where id = $2", [subjectId, pageId]);
      await q.query(
        "insert into tag_associations (tag_id, target_type, target_id) values ($1, 'page', $2)",
        [tagId, pageId]
      );
    });
    expect((await pageRow(pageId)).subject_id).toBe(subjectId);
    // Subject and tag association do not touch the content version.
    expect((await pageRow(pageId)).version).toBe(3);

    // Case-insensitive tag uniqueness per owner.
    await expect(
      t.asUser(alice, (q) => q.query("insert into tags (name) values ('EXAM')"))
    ).rejects.toThrow();

    // Bob sees none of it and cannot attach it to anything.
    for (const table of ["subjects", "tags", "tag_associations"]) {
      expect(await t.asUser(bob, (q) => q.query(`select id from ${table}`)), table).toEqual([]);
    }
    await expect(
      t.asUser(bob, (q) =>
        q.query(
          "insert into tag_associations (tag_id, target_type, target_id) values ($1, 'page', $2)",
          [tagId, pageId]
        )
      )
    ).rejects.toThrow();
  });

  it("5a. shares the notebook with Bob as view-only", async () => {
    // The sharer resolves the recipient by email, as the share action does.
    const [found] = await t.asUser(alice, (q) =>
      q.query<{ id: string }>("select public.find_profile_id_by_email($1) as id", [
        " Bob@example.com ",
      ])
    );
    expect(found.id).toBe(bob);

    const [share] = await t.asUser(alice, (q) =>
      q.query<{ id: string }>(
        "insert into shares (item_type, item_id, recipient_id, access_level) values ('notebook', $1, $2, 'view') returning id",
        [notebookId, bob]
      )
    );
    shareId = share.id;

    for (const [table, id] of [
      ["notebooks", notebookId],
      ["sections", sectionId],
      ["pages", pageId],
    ] as const) {
      expect(
        await t.asUser(bob, (q) => q.query(`select id from ${table} where id = $1`, [id])),
        table
      ).toHaveLength(1);
    }
    // Page access RPC reflects the level.
    const [access] = await t.asUser(bob, (q) =>
      q.query<{ level: string }>("select public.my_page_access($1) as level", [pageId])
    );
    expect(access.level).toBe("view");

    // View grants no writes.
    expect(
      await t.asUser(bob, (q) =>
        q.query("update pages set content_doc = $1::jsonb where id = $2 returning id", [
          DOC_A,
          pageId,
        ])
      )
    ).toEqual([]);
    await expect(
      t.asUser(bob, (q) =>
        q.query("insert into pages (section_id, title) values ($1, 'Bob view page')", [sectionId])
      )
    ).rejects.toThrow();
    expect(
      await t.asUser(bob, (q) => q.query("delete from pages where id = $1 returning id", [pageId]))
    ).toEqual([]);

    // Tags and subjects stay private even for a recipient.
    for (const table of ["subjects", "tags", "tag_associations"]) {
      expect(await t.asUser(bob, (q) => q.query(`select id from ${table}`)), table).toEqual([]);
    }
    // Only the owner lists recipients.
    expect(
      await t.asUser(alice, (q) =>
        q.query("select email, access_level from public.share_recipients('notebook', $1)", [
          notebookId,
        ])
      )
    ).toEqual([{ email: "bob@example.com", access_level: "view" }]);
  });

  it("5b. upgrades to edit: Bob can write contained items but not the notebook or the shares", async () => {
    // Only the owner can change the level.
    expect(
      await t.asUser(bob, (q) =>
        q.query("update shares set access_level = 'edit' where id = $1 returning id", [shareId])
      )
    ).toEqual([]);
    expect(
      await t.asUser(alice, (q) =>
        q.query("update shares set access_level = 'edit' where id = $1 returning id", [shareId])
      )
    ).toHaveLength(1);

    const before = (await pageRow(pageId)).version;
    expect(
      await t.asUser(bob, (q) =>
        q.query("update pages set content_doc = $1::jsonb where id = $2 returning id", [
          DOC_A,
          pageId,
        ])
      )
    ).toHaveLength(1);
    expect((await pageRow(pageId)).version).toBe(before + 1);

    // A page Bob creates belongs to Alice.
    const [created] = await t.asUser(bob, (q) =>
      q.query<{ id: string; owner_id: string }>(
        "insert into pages (section_id, title) values ($1, 'From Bob') returning id, owner_id",
        [sectionId]
      )
    );
    expect(created.owner_id).toBe(alice);
    expect(
      await t.asUser(bob, (q) =>
        q.query("delete from pages where id = $1 returning id", [created.id])
      )
    ).toHaveLength(1);

    // Top-level item is protected; ownership and sharing are owner-only.
    expect(
      await t.asUser(bob, (q) =>
        q.query("delete from notebooks where id = $1 returning id", [notebookId])
      )
    ).toEqual([]);
    await expect(
      t.asUser(bob, (q) => q.query("update notebooks set owner_id = $1 where id = $2", [bob, notebookId]))
    ).rejects.toThrow();
    expect(await t.asUser(bob, (q) => q.query("delete from shares returning id"))).toEqual([]);

    // Alice's private organisation data is still hidden from the editor.
    for (const table of ["subjects", "tags", "tag_associations"]) {
      expect(await t.asUser(bob, (q) => q.query(`select id from ${table}`)), table).toEqual([]);
    }
  });

  it("5c. revokes the share: access is gone, Bob's edit persists with Alice", async () => {
    const revoked = await t.asUser(alice, (q) =>
      q.query("delete from shares where id = $1 returning id", [shareId])
    );
    expect(revoked).toHaveLength(1);

    for (const [table, id] of [
      ["notebooks", notebookId],
      ["sections", sectionId],
      ["pages", pageId],
    ] as const) {
      expect(
        await t.asUser(bob, (q) => q.query(`select id from ${table} where id = $1`, [id])),
        table
      ).toEqual([]);
    }
    expect(
      await t.asUser(bob, (q) =>
        q.query("update pages set title = 'after revoke' where id = $1 returning id", [pageId])
      )
    ).toEqual([]);
    const [access] = await t.asUser(bob, (q) =>
      q.query<{ level: string }>("select public.my_page_access($1) as level", [pageId])
    );
    expect(access.level).toBe("none");

    // The owner keeps the page, including the content Bob saved.
    const row = await pageRow(pageId);
    expect(row.owner_id).toBe(alice);
    expect(row.title).toBe("Cell organelles");
    expect(
      await t.asUser(alice, (q) => q.query("select id from pages where id = $1", [pageId]))
    ).toHaveLength(1);
  });

  it("6. creates a deck and flashcard and records a review mark, all private", async () => {
    await t.asUser(alice, async (q) => {
      const [deck] = await q.query<{ id: string }>(
        "insert into decks (name) values ('Cell biology') returning id"
      );
      const [card] = await q.query<{ id: string }>(
        "insert into flashcards (deck_id, front, back) values ($1, 'Powerhouse?', 'Mitochondria') returning id",
        [deck.id]
      );
      deckId = deck.id;
      cardId = card.id;
      await q.query("insert into review_marks (flashcard_id, mark) values ($1, 'needs_review')", [
        cardId,
      ]);
      await q.query("insert into review_marks (flashcard_id, mark) values ($1, 'known')", [cardId]);
    });

    const marks = await t.asUser(alice, (q) =>
      q.query<{ mark: string }>(
        "select mark from review_marks where flashcard_id = $1 order by marked_at desc, mark",
        [cardId]
      )
    );
    expect(marks.map((m) => m.mark).sort()).toEqual(["known", "needs_review"]);
    await expect(
      t.asUser(alice, (q) =>
        q.query("insert into review_marks (flashcard_id, mark) values ($1, 'maybe')", [cardId])
      )
    ).rejects.toThrow();

    for (const table of ["decks", "flashcards", "review_marks"]) {
      expect(await t.asUser(bob, (q) => q.query(`select id from ${table}`)), table).toEqual([]);
    }
    await expect(
      t.asUser(bob, (q) =>
        q.query("insert into review_marks (flashcard_id, mark) values ($1, 'known')", [cardId])
      )
    ).rejects.toThrow();
    await expect(
      t.asUser(bob, (q) =>
        q.query("insert into flashcards (deck_id, front, back) values ($1, 'x', 'y')", [deckId])
      )
    ).rejects.toThrow();
  });

  it("7. schedules a reminder, delivers a notification, and cleans up with the task", async () => {
    await t.asUser(alice, async (q) => {
      const [task] = await q.query<{ id: string }>(
        "insert into tasks (title, due_date, priority) values ('Lab report', current_date + 2, 'High') returning id"
      );
      taskId = task.id;
      const [reminder] = await q.query<{ id: string }>(
        "insert into reminders (target_type, target_id, remind_at, offset_minutes) values ('task', $1, now() + interval '1 day', 60) returning id",
        [taskId]
      );
      reminderId = reminder.id;
    });

    // Bob cannot see or target Alice's task and reminder.
    for (const table of ["tasks", "reminders"]) {
      expect(await t.asUser(bob, (q) => q.query(`select id from ${table}`)), table).toEqual([]);
    }
    await expect(
      t.asUser(bob, (q) =>
        q.query(
          "insert into reminders (target_type, target_id, remind_at) values ('task', $1, now())",
          [taskId]
        )
      )
    ).rejects.toThrow();

    // The dispatch worker (service role) delivers and notifies; students cannot insert.
    await t.admin.query(
      "update reminders set status = 'delivered', delivered_at = now() where id = $1",
      [reminderId]
    );
    const [note] = await t.admin.query<{ id: string }>(
      "insert into notifications (owner_id, reminder_id, title) values ($1, $2, 'Lab report is due') returning id",
      [alice, reminderId]
    );
    await expect(
      t.asUser(alice, (q) =>
        q.query("insert into notifications (owner_id, title) values ($1, 'self-made')", [alice])
      )
    ).rejects.toThrow();

    expect(await t.asUser(bob, (q) => q.query("select id from notifications"))).toEqual([]);
    expect(
      await t.asUser(bob, (q) =>
        q.query("update notifications set read_at = now() where id = $1 returning id", [note.id])
      )
    ).toEqual([]);
    expect(
      await t.asUser(alice, (q) =>
        q.query("update notifications set read_at = now() where id = $1 returning id", [note.id])
      )
    ).toHaveLength(1);

    // Deleting the task removes its reminders; the notification keeps its text.
    await t.asUser(alice, (q) => q.query("delete from tasks where id = $1", [taskId]));
    expect(await t.admin.query("select id from reminders where id = $1", [reminderId])).toEqual([]);
    const [kept] = await t.admin.query<{ reminder_id: string | null; title: string }>(
      "select reminder_id, title from notifications where id = $1",
      [note.id]
    );
    expect(kept).toEqual({ reminder_id: null, title: "Lab report is due" });
  });

  it("8. deleting the notebook removes its hierarchy and associations but not study data", async () => {
    // Alice shares again so the share cleanup is exercised, then deletes the notebook.
    await t.asUser(alice, (q) =>
      q.query(
        "insert into shares (item_type, item_id, recipient_id, access_level) values ('notebook', $1, $2, 'view')",
        [notebookId, bob]
      )
    );

    // Bob cannot delete it; Alice can.
    expect(
      await t.asUser(bob, (q) =>
        q.query("delete from notebooks where id = $1 returning id", [notebookId])
      )
    ).toEqual([]);
    expect(
      await t.asUser(alice, (q) =>
        q.query("delete from notebooks where id = $1 returning id", [notebookId])
      )
    ).toHaveLength(1);

    for (const [table, column, id] of [
      ["sections", "id", sectionId],
      ["pages", "id", pageId],
      ["tag_associations", "target_id", pageId],
      ["shares", "item_id", notebookId],
    ] as const) {
      expect(
        await t.admin.query(`select id from ${table} where ${column} = $1`, [id]),
        table
      ).toEqual([]);
    }
    expect(await t.asUser(bob, (q) => q.query("select id from notebooks"))).toEqual([]);

    // Tag, subject, deck and card survive.
    for (const [table, id] of [
      ["tags", tagId],
      ["subjects", subjectId],
      ["decks", deckId],
      ["flashcards", cardId],
    ] as const) {
      expect(
        await t.asUser(alice, (q) => q.query(`select id from ${table} where id = $1`, [id])),
        table
      ).toHaveLength(1);
    }
  });
});
