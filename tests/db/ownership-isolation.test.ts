import { describe, it, expect, beforeAll, afterAll } from "vitest";
import fc from "fast-check";
import { createTestDb, type TestDb } from "./harness";

/**
 * Ownership isolation under Row Level Security, for every owner-scoped table.
 *
 * Runs against the in-process PGlite Postgres harness with the real
 * migrations applied, not a live Supabase project.
 *
 * Alice owns one row in every owner-scoped table. Bob owns his own rows and
 * holds no share on anything of Alice's. Bob must not be able to read, update,
 * delete, forge or re-parent any of Alice's rows, and Alice's data must be
 * byte-for-byte unchanged afterwards. Denied SELECT/UPDATE/DELETE match zero
 * rows; denied INSERT / WITH CHECK failures raise an error.
 */

interface TableSpec {
  table: string;
  /** Column holding the owner (profiles are keyed by id itself). */
  ownerCol: string;
  /** UPDATE assignment using the text parameter $2 (a column students may write). */
  set: string;
  /** False when students hold no DELETE privilege on the table (denied by error). */
  deletable: boolean;
}

const SPECS: TableSpec[] = [
  { table: "profiles", ownerCol: "id", set: "display_name = $2", deletable: false },
  { table: "notebooks", ownerCol: "owner_id", set: "name = $2", deletable: true },
  { table: "sections", ownerCol: "owner_id", set: "name = $2", deletable: true },
  { table: "pages", ownerCol: "owner_id", set: "title = $2", deletable: true },
  { table: "checklist_items", ownerCol: "owner_id", set: "label = $2", deletable: true },
  { table: "attachments", ownerCol: "owner_id", set: "filename = $2", deletable: true },
  { table: "tasks", ownerCol: "owner_id", set: "title = $2", deletable: true },
  { table: "events", ownerCol: "owner_id", set: "title = $2", deletable: true },
  { table: "tags", ownerCol: "owner_id", set: "name = $2", deletable: true },
  { table: "tag_associations", ownerCol: "owner_id", set: "target_type = $2", deletable: true },
  { table: "subjects", ownerCol: "owner_id", set: "name = $2", deletable: true },
  { table: "decks", ownerCol: "owner_id", set: "name = $2", deletable: true },
  { table: "flashcards", ownerCol: "owner_id", set: "front = $2", deletable: true },
  { table: "review_marks", ownerCol: "owner_id", set: "mark = $2", deletable: true },
  { table: "reminders", ownerCol: "owner_id", set: "status = $2", deletable: true },
  { table: "goals", ownerCol: "owner_id", set: "title = $2", deletable: true },
  { table: "study_plan_items", ownerCol: "owner_id", set: "title = $2", deletable: true },
  { table: "exam_countdowns", ownerCol: "owner_id", set: "label = $2", deletable: true },
  { table: "shares", ownerCol: "owner_id", set: "access_level = $2", deletable: true },
  {
    table: "notifications",
    ownerCol: "owner_id",
    // Only read_at is writable; $2 is referenced so the statement type-checks.
    set: "read_at = case when length($2::text) >= 0 then now() else null end",
    deletable: true,
  },
];

/** Tables with a plain owner_id column the client could try to forge. */
const OWNER_ONLY_TABLES = [
  "tasks",
  "events",
  "tags",
  "subjects",
  "decks",
  "goals",
  "study_plan_items",
  "exam_countdowns",
];

type Ids = Record<string, string[]>;

let t: TestDb;
let alice: string;
let bob: string;
let carol: string;
let aliceIds: Ids;
let bobIds: Ids;
let aliceSnapshot: Record<string, unknown>;

/** Seed one row in every owner-scoped table for `user`, through RLS. */
async function seedOwned(user: string, label: string): Promise<Ids> {
  const ids: Ids = {};
  const put = (table: string, id: string) => (ids[table] = [id]);

  await t.asUser(user, async (q) => {
    const one = async (sql: string, params: unknown[] = []) =>
      (await q.query<{ id: string }>(sql, params))[0].id;

    const subject = await one(
      "insert into subjects (name, color) values ($1, '#a3e635') returning id",
      [`Subject ${label}`]
    );
    put("subjects", subject);
    const notebook = await one("insert into notebooks (name) values ($1) returning id", [
      `Notebook ${label}`,
    ]);
    put("notebooks", notebook);
    const section = await one(
      "insert into sections (notebook_id, name) values ($1, $2) returning id",
      [notebook, `Section ${label}`]
    );
    put("sections", section);
    const page = await one(
      "insert into pages (section_id, subject_id, title) values ($1, $2, $3) returning id",
      [section, subject, `Page ${label}`]
    );
    put("pages", page);
    put(
      "checklist_items",
      await one("insert into checklist_items (page_id, label) values ($1, $2) returning id", [
        page,
        `Item ${label}`,
      ])
    );
    put(
      "attachments",
      await one(
        "insert into attachments (page_id, filename, storage_path, size_bytes) values ($1, $2, $3, 10) returning id",
        [page, `file-${label}.txt`, `${page}/${label}`]
      )
    );
    const task = await one("insert into tasks (title) values ($1) returning id", [`Task ${label}`]);
    put("tasks", task);
    put(
      "events",
      await one(
        "insert into events (title, start_time, end_time) values ($1, now(), now() + interval '1 hour') returning id",
        [`Event ${label}`]
      )
    );
    const tag = await one("insert into tags (name) values ($1) returning id", [`Tag ${label}`]);
    put("tags", tag);
    put(
      "tag_associations",
      await one(
        "insert into tag_associations (tag_id, target_type, target_id) values ($1, 'page', $2) returning id",
        [tag, page]
      )
    );
    const deck = await one("insert into decks (name) values ($1) returning id", [`Deck ${label}`]);
    put("decks", deck);
    const card = await one(
      "insert into flashcards (deck_id, front, back) values ($1, 'front', 'back') returning id",
      [deck]
    );
    put("flashcards", card);
    put(
      "review_marks",
      await one(
        "insert into review_marks (flashcard_id, mark) values ($1, 'known') returning id",
        [card]
      )
    );
    put(
      "reminders",
      await one(
        "insert into reminders (target_type, target_id, remind_at) values ('task', $1, now() + interval '1 day') returning id",
        [task]
      )
    );
    put("goals", await one("insert into goals (title) values ($1) returning id", [`Goal ${label}`]));
    put(
      "study_plan_items",
      await one(
        "insert into study_plan_items (title, scheduled_date) values ($1, current_date) returning id",
        [`Plan ${label}`]
      )
    );
    put(
      "exam_countdowns",
      await one(
        "insert into exam_countdowns (label, exam_date) values ($1, current_date + 30) returning id",
        [`Exam ${label}`]
      )
    );
    // The owner's own share with a third student; unrelated to the other owner.
    put(
      "shares",
      await one(
        "insert into shares (item_type, item_id, recipient_id, access_level) values ('notebook', $1, $2, 'view') returning id",
        [notebook, carol]
      )
    );
  });

  // Notifications are written only by the service role.
  const [note] = await t.admin.query<{ id: string }>(
    "insert into notifications (owner_id, title) values ($1, $2) returning id",
    [user, `Note ${label}`]
  );
  ids.notifications = [note.id];
  ids.profiles = [user];
  return ids;
}

/** Full contents of every owner-scoped table restricted to `user`'s rows. */
async function snapshot(user: string): Promise<Record<string, unknown>> {
  const out: Record<string, unknown> = {};
  for (const spec of SPECS) {
    const rows = await t.admin.query<{ rows: unknown }>(
      `select coalesce(jsonb_agg(to_jsonb(x) order by x.id), '[]'::jsonb) as rows
         from public.${spec.table} x where x.${spec.ownerCol} = $1`,
      [user]
    );
    out[spec.table] = rows[0].rows;
  }
  return out;
}

const sorted = (xs: string[]) => [...xs].sort();

beforeAll(async () => {
  t = await createTestDb();
  alice = await t.createUser("alice@example.com", "Alice");
  bob = await t.createUser("bob@example.com", "Bob");
  carol = await t.createUser("carol@example.com", "Carol");
  aliceIds = await seedOwned(alice, "A");
  bobIds = await seedOwned(bob, "B");
  aliceSnapshot = await snapshot(alice);
}, 120_000);

afterAll(async () => {
  await t.close();
});

describe("seeding", () => {
  it("covers every owner-scoped table with a row for Alice", () => {
    for (const spec of SPECS) {
      expect(aliceIds[spec.table], spec.table).toHaveLength(1);
      expect((aliceSnapshot[spec.table] as unknown[]).length, spec.table).toBeGreaterThan(0);
    }
  });

  it("lets Alice read her own row in every table (the denials below are not vacuous)", async () => {
    for (const spec of SPECS) {
      const rows = await t.asUser(alice, (q) =>
        q.query(`select id from ${spec.table} where id = $1`, [aliceIds[spec.table][0]])
      );
      expect(rows, spec.table).toHaveLength(1);
    }
  });
});

// Feature: student-digital-notebook, Property 2: Ownership isolation
// Validates: Requirements 2.7, 4.6, 5.7, 5.10, 6.7, 7.2, 8.4, 10.4, 10.9, 11.4, 11.9, 12.6, 13.3, 13.7, 14.10, 15.11, 16.5, 17.10, 18.14, 19.11, 20.9
describe("Property 2: ownership isolation", () => {
  const specArb = fc.constantFrom(...SPECS);
  const textArb = fc.string({ minLength: 1, maxLength: 20 });

  it(
    "another student can never read, update or delete a row he does not own",
    async () => {
      await fc.assert(
        fc.asyncProperty(specArb, textArb, async (spec, value) => {
          const aliceId = aliceIds[spec.table][0];

          await t.asUser(bob, async (q) => {
            // Read: only Bob's own rows are visible, never Alice's.
            const visible = await q.query<{ id: string }>(`select id from ${spec.table}`);
            expect(sorted(visible.map((r) => r.id))).toEqual(sorted(bobIds[spec.table]));
            expect(
              await q.query(`select id from ${spec.table} where id = $1`, [aliceId])
            ).toEqual([]);
            expect(
              await q.query(`select id from ${spec.table} where ${spec.ownerCol} = $1`, [alice])
            ).toEqual([]);
          });

          // Update: matches zero rows by id and by owner.
          const updatedById = await t.asUser(bob, (q) =>
            q.query(`update ${spec.table} set ${spec.set} where id = $1 returning id`, [
              aliceId,
              value,
            ])
          );
          expect(updatedById).toEqual([]);
          const updatedByOwner = await t.asUser(bob, (q) =>
            q.query(
              `update ${spec.table} set ${spec.set} where ${spec.ownerCol} = $1 returning id`,
              [alice, value]
            )
          );
          expect(updatedByOwner).toEqual([]);

          // Delete: zero rows, or refused outright where students hold no DELETE grant.
          for (const column of ["id", spec.ownerCol]) {
            const target = column === "id" ? aliceId : alice;
            const attempt = t.asUser(bob, (q) =>
              q.query(`delete from ${spec.table} where ${column} = $1 returning id`, [target])
            );
            if (spec.deletable) {
              expect(await attempt).toEqual([]);
            } else {
              await expect(attempt).rejects.toThrow();
            }
          }
        }),
        // Each run is ~10 PGlite transactions; 100 runs completes in seconds.
        { numRuns: 100 }
      );

      // Nothing Bob tried changed any of Alice's rows.
      expect(await snapshot(alice)).toEqual(aliceSnapshot);
    },
    240_000
  );

  it(
    "forged inserts that target Alice's ownership or parents are rejected",
    async () => {
      const A = () => ({
        notebook: aliceIds.notebooks[0],
        section: aliceIds.sections[0],
        page: aliceIds.pages[0],
        tag: aliceIds.tags[0],
        task: aliceIds.tasks[0],
        deck: aliceIds.decks[0],
        card: aliceIds.flashcards[0],
        subject: aliceIds.subjects[0],
      });
      const B = () => ({
        section: bobIds.sections[0],
        page: bobIds.pages[0],
        tag: bobIds.tags[0],
        task: bobIds.tasks[0],
      });

      // [description, sql, params(value)]: every one must be refused for Bob.
      const forgeries: [string, (v: string) => [string, unknown[]]][] = [
        // Rows claiming Alice as owner.
        ...OWNER_ONLY_TABLES.map((table): [string, (v: string) => [string, unknown[]]] => {
          const sql: Record<string, string> = {
            tasks: "insert into tasks (owner_id, title) values ($1, $2)",
            events:
              "insert into events (owner_id, title, start_time, end_time) values ($1, $2, now(), now())",
            tags: "insert into tags (owner_id, name) values ($1, $2)",
            subjects: "insert into subjects (owner_id, name, color) values ($1, $2, '#fff')",
            decks: "insert into decks (owner_id, name) values ($1, $2)",
            goals: "insert into goals (owner_id, title) values ($1, $2)",
            study_plan_items:
              "insert into study_plan_items (owner_id, title, scheduled_date) values ($1, $2, current_date)",
            exam_countdowns:
              "insert into exam_countdowns (owner_id, label, exam_date) values ($1, $2, current_date)",
          };
          return [`${table} with owner_id = Alice`, (v) => [sql[table], [alice, v]]];
        }),
        ["notebooks with owner_id = Alice", (v) => ["insert into notebooks (owner_id, name) values ($1, $2)", [alice, v]]],
        [
          "sections inside Alice's notebook",
          (v) => ["insert into sections (notebook_id, name) values ($1, $2)", [A().notebook, v]],
        ],
        [
          "pages inside Alice's section",
          (v) => ["insert into pages (section_id, title) values ($1, $2)", [A().section, v]],
        ],
        [
          "checklist items on Alice's page",
          (v) => ["insert into checklist_items (page_id, label) values ($1, $2)", [A().page, v]],
        ],
        [
          "attachments on Alice's page",
          (v) => [
            "insert into attachments (page_id, filename, storage_path, size_bytes) values ($1, $2, $3, 1)",
            [A().page, v, `${A().page}/forged`],
          ],
        ],
        [
          "tag associations with Alice's tag",
          () => [
            "insert into tag_associations (tag_id, owner_id, target_type, target_id) values ($1, $2, 'page', $3)",
            [A().tag, alice, A().page],
          ],
        ],
        [
          "flashcards in Alice's deck",
          (v) => [
            "insert into flashcards (deck_id, owner_id, front, back) values ($1, $2, $3, 'b')",
            [A().deck, alice, v],
          ],
        ],
        [
          "review marks on Alice's card",
          () => [
            "insert into review_marks (flashcard_id, owner_id, mark) values ($1, $2, 'known')",
            [A().card, alice],
          ],
        ],
        [
          "reminders on Alice's task",
          () => [
            "insert into reminders (owner_id, target_type, target_id, remind_at) values ($1, 'task', $2, now())",
            [alice, A().task],
          ],
        ],
        [
          "a share of Alice's notebook",
          () => [
            "insert into shares (item_type, item_id, owner_id, recipient_id, access_level) values ('notebook', $1, $2, $3, 'edit')",
            [A().notebook, alice, bob],
          ],
        ],
        [
          "a share of Alice's notebook claiming Bob as owner",
          () => [
            "insert into shares (item_type, item_id, recipient_id, access_level) values ('notebook', $1, $2, 'edit')",
            [A().notebook, carol],
          ],
        ],
        // Rows Bob owns that point at Alice's data.
        [
          "Bob's reminder on Alice's task",
          () => [
            "insert into reminders (target_type, target_id, remind_at) values ('task', $1, now())",
            [A().task],
          ],
        ],
        [
          "Bob's tag associated with Alice's page",
          () => [
            "insert into tag_associations (tag_id, target_type, target_id) values ($1, 'page', $2)",
            [B().tag, A().page],
          ],
        ],
        [
          "Alice's tag associated with Bob's page",
          () => [
            "insert into tag_associations (tag_id, target_type, target_id) values ($1, 'page', $2)",
            [A().tag, B().page],
          ],
        ],
        [
          "Bob's flashcard in Alice's deck",
          (v) => ["insert into flashcards (deck_id, front, back) values ($1, $2, 'b')", [A().deck, v]],
        ],
        [
          "Bob's review mark on Alice's card",
          () => ["insert into review_marks (flashcard_id, mark) values ($1, 'known')", [A().card]],
        ],
        [
          "Bob's page pointing at Alice's subject",
          (v) => [
            "insert into pages (section_id, subject_id, title) values ($1, $2, $3)",
            [B().section, A().subject, v],
          ],
        ],
        [
          "Bob's study plan item pointing at Alice's subject",
          (v) => [
            "insert into study_plan_items (subject_id, title, scheduled_date) values ($1, $2, current_date)",
            [A().subject, v],
          ],
        ],
      ];

      await fc.assert(
        fc.asyncProperty(
          fc.integer({ min: 0, max: forgeries.length - 1 }),
          fc.string({ minLength: 1, maxLength: 20 }).filter((s) => s.trim().length > 0),
          async (index, value) => {
            const [description, build] = forgeries[index];
            const [sql, params] = build(value);
            await expect(
              t.asUser(bob, (q) => q.query(sql, params)),
              description
            ).rejects.toThrow();
          }
        ),
        { numRuns: 100 }
      );

      expect(await snapshot(alice)).toEqual(aliceSnapshot);
      // Nothing was left behind for Bob either (every forgery rolled back).
      for (const spec of SPECS) {
        const rows = await t.admin.query<{ id: string }>(
          `select id from ${spec.table} where ${spec.ownerCol} = $1`,
          [bob]
        );
        expect(sorted(rows.map((r) => r.id)), spec.table).toEqual(sorted(bobIds[spec.table]));
      }
    },
    240_000
  );

  it(
    "a student cannot hand a row to another owner by rewriting owner_id",
    async () => {
      const ownedTables = [...OWNER_ONLY_TABLES, "reminders"];
      await fc.assert(
        fc.asyncProperty(fc.constantFrom(...ownedTables), async (table) => {
          await expect(
            t.asUser(bob, (q) =>
              q.query(`update ${table} set owner_id = $1 where id = $2`, [
                alice,
                bobIds[table][0],
              ])
            )
          ).rejects.toThrow();
          const [row] = await t.admin.query<{ owner_id: string }>(
            `select owner_id from ${table} where id = $1`,
            [bobIds[table][0]]
          );
          expect(row.owner_id).toBe(bob);
        }),
        { numRuns: 30 }
      );
      expect(await snapshot(alice)).toEqual(aliceSnapshot);
    },
    120_000
  );

  it("denies unauthenticated access to every owner-scoped table", async () => {
    for (const spec of SPECS) {
      await expect(
        t.asAnon((q) => q.query(`select id from ${spec.table}`)),
        spec.table
      ).rejects.toThrow();
    }
  });

  it("keeps Alice's rows invisible to a student holding a share on someone else's notebook", async () => {
    // Carol is a view recipient of Alice's notebook (seeded above), which must
    // not widen her access to any of Alice's other tables.
    const ownerOnly = SPECS.map((s) => s.table).filter(
      (table) => !["notebooks", "sections", "pages", "checklist_items", "attachments", "shares", "profiles"].includes(table)
    );
    for (const table of ownerOnly) {
      const rows = await t.asUser(carol, (q) => q.query(`select id from ${table}`));
      expect(rows, table).toEqual([]);
    }
  });
});
