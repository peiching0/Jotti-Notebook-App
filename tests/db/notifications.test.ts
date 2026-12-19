import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import { createTestDb, type TestDb } from "./harness";

/**
 * Runs the real `public.notifications` table (migration 20261127000009) in
 * PGlite under Row Level Security. Rows are inserted as the superuser, which
 * stands in for the service-role dispatcher.
 */

let t: TestDb;
let alice: string;
let bob: string;

interface NotificationRow {
  id: string;
  owner_id: string;
  title: string;
  body: string;
  read_at: string | null;
}

async function seed(owner: string, title: string, reminderId: string | null = null): Promise<string> {
  const rows = await t.admin.query<{ id: string }>(
    "insert into notifications (owner_id, reminder_id, title, body) values ($1, $2, $3, 'body') returning id",
    [owner, reminderId, title]
  );
  return rows[0].id;
}

/** A task and a reminder on it, created as the superuser. */
async function seedReminder(owner: string): Promise<string> {
  const [task] = await t.admin.query<{ id: string }>(
    "insert into tasks (owner_id, title) values ($1, 'A task') returning id",
    [owner]
  );
  const [reminder] = await t.admin.query<{ id: string }>(
    `insert into reminders (owner_id, target_type, target_id, remind_at)
     values ($1, 'task', $2, now()) returning id`,
    [owner, task.id]
  );
  return reminder.id;
}

beforeAll(async () => {
  t = await createTestDb();
  alice = await t.createUser("alice@example.com");
  bob = await t.createUser("bob@example.com");
}, 60_000);

afterAll(async () => {
  await t.close();
});

beforeEach(async () => {
  await t.db.exec("delete from notifications; delete from reminders; delete from tasks;");
});

describe("notifications row level security", () => {
  it("lets the owner see only their own notifications", async () => {
    await seed(alice, "for alice 1");
    await seed(alice, "for alice 2");
    await seed(bob, "for bob");

    const mine = await t.asUser(alice, (q) =>
      q.query<NotificationRow>("select * from notifications order by title")
    );
    expect(mine.map((r) => r.title)).toEqual(["for alice 1", "for alice 2"]);
    expect(mine.every((r) => r.owner_id === alice)).toBe(true);
  });

  it("shows another student nothing", async () => {
    await seed(alice, "private");
    const seen = await t.asUser(bob, (q) => q.query("select id from notifications"));
    expect(seen).toEqual([]);
  });

  it("denies insert to authenticated students, even for themselves", async () => {
    await expect(
      t.asUser(alice, (q) =>
        q.query("insert into notifications (owner_id, title) values ($1, 'forged')", [alice])
      )
    ).rejects.toThrow();
    await expect(
      t.asUser(alice, (q) =>
        q.query("insert into notifications (owner_id, title) values ($1, 'forged')", [bob])
      )
    ).rejects.toThrow();
    expect(await t.admin.query("select id from notifications")).toEqual([]);
  });

  it("lets the owner mark a notification read", async () => {
    const id = await seed(alice, "unread");
    const rows = await t.asUser(alice, (q) =>
      q.query<{ read_at: string | null }>(
        "update notifications set read_at = now() where id = $1 returning read_at",
        [id]
      )
    );
    expect(rows).toHaveLength(1);
    expect(rows[0].read_at).not.toBeNull();
  });

  it("does not let another student mark it read", async () => {
    const id = await seed(alice, "unread");
    const rows = await t.asUser(bob, (q) =>
      q.query("update notifications set read_at = now() where id = $1 returning id", [id])
    );
    expect(rows).toEqual([]);
    const [row] = await t.admin.query<{ read_at: string | null }>(
      "select read_at from notifications where id = $1",
      [id]
    );
    expect(row.read_at).toBeNull();
  });

  it("does not let the owner change title, body or owner", async () => {
    const id = await seed(alice, "original");
    for (const sql of [
      "update notifications set title = 'changed' where id = $1",
      "update notifications set body = 'changed' where id = $1",
      `update notifications set owner_id = '${bob}' where id = $1`,
    ]) {
      await expect(t.asUser(alice, (q) => q.query(sql, [id]))).rejects.toThrow();
    }
    const [row] = await t.admin.query<NotificationRow>("select * from notifications where id = $1", [id]);
    expect(row).toMatchObject({ title: "original", body: "body", owner_id: alice });
  });

  it("lets the owner delete their own notification and nobody else's", async () => {
    const mine = await seed(alice, "mine");
    const theirs = await seed(bob, "theirs");

    const refused = await t.asUser(alice, (q) =>
      q.query("delete from notifications where id = $1 returning id", [theirs])
    );
    expect(refused).toEqual([]);

    const deleted = await t.asUser(alice, (q) =>
      q.query("delete from notifications where id = $1 returning id", [mine])
    );
    expect(deleted).toHaveLength(1);

    const left = await t.admin.query<{ id: string }>("select id from notifications");
    expect(left.map((r) => r.id)).toEqual([theirs]);
  });

  it("denies anonymous access", async () => {
    await seed(alice, "private");
    await expect(t.asAnon((q) => q.query("select id from notifications"))).rejects.toThrow();
    await expect(
      t.asAnon((q) => q.query("insert into notifications (owner_id, title) values ($1, 'x')", [alice]))
    ).rejects.toThrow();
    await expect(t.asAnon((q) => q.query("delete from notifications"))).rejects.toThrow();
  });
});

describe("notifications constraints", () => {
  it("allows at most one notification per reminder", async () => {
    const reminderId = await seedReminder(alice);
    await seed(alice, "first", reminderId);
    await expect(seed(alice, "second", reminderId)).rejects.toThrow();
    const rows = await t.admin.query("select id from notifications where reminder_id = $1", [reminderId]);
    expect(rows).toHaveLength(1);
  });

  it("allows many notifications that have no reminder", async () => {
    await seed(alice, "a");
    await seed(alice, "b");
    expect(await t.admin.query("select id from notifications")).toHaveLength(2);
  });

  it("keeps the notification when its reminder is cancelled", async () => {
    const reminderId = await seedReminder(alice);
    const id = await seed(alice, "kept", reminderId);
    await t.admin.query("delete from reminders where id = $1", [reminderId]);
    const [row] = await t.admin.query<{ reminder_id: string | null }>(
      "select reminder_id from notifications where id = $1",
      [id]
    );
    expect(row.reminder_id).toBeNull();
  });

  it("rejects a blank title and an over-long title or body", async () => {
    await expect(seed(alice, "   ")).rejects.toThrow();
    await expect(seed(alice, "x".repeat(201))).rejects.toThrow();
    await expect(
      t.admin.query("insert into notifications (owner_id, title, body) values ($1, 't', $2)", [
        alice,
        "x".repeat(1001),
      ])
    ).rejects.toThrow();
    await seed(alice, "x".repeat(200));
  });
});
