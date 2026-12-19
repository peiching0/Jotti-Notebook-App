import { describe, it, expect } from "vitest";
import fc from "fast-check";
import { err, ok, type AppError, type Result } from "@/lib/core/result";
import type { ReminderTargetType, ReminderTiming } from "@/lib/reminders/types";
import {
  createReminderService,
  sortReminders,
  type NewReminder,
  type ReminderChanges,
  type ReminderRecord,
  type ReminderServiceDeps,
  type ReminderStore,
  type StoreError,
  type TargetRecord,
  type TargetRow,
} from "./service";

const ME = "student-me";
const OTHER = "student-other";

const ID_MISSING = "88888888-8888-4888-8888-888888888888";
const MALFORMED_IDS = ["", "not-a-uuid", "123", "00000000-0000-4000-8000-00000000000g"];

const TARGET_NOT_ACCESSIBLE: AppError = {
  code: "not_authorized",
  message: "That item is not accessible.",
  field: "target",
};
const REMINDER_NOT_ACCESSIBLE: AppError = {
  code: "not_authorized",
  message: "That reminder is not accessible.",
  field: undefined,
};

const NOW = new Date("2030-01-01T12:00:00.000Z");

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

// --- fake deps -------------------------------------------------------------

interface Clock {
  now: Date;
}

/** A faithful fake of the documented time rule; does not import the real module. */
function fakeDueInstant(type: ReminderTargetType, due: string | null | undefined): Date | null {
  if (!due || type === "goal") return null;
  const date = type === "task" ? new Date(`${due.slice(0, 10)}T00:00:00.000Z`) : new Date(due);
  return Number.isNaN(date.getTime()) ? null : date;
}

function makeDeps(clock: Clock): ReminderServiceDeps {
  return {
    now: () => clock.now,
    dueInstant: fakeDueInstant,
    offsetFromDue: (remindAt, due) => {
      const minutes = (due.getTime() - remindAt.getTime()) / 60_000;
      return minutes >= 0 && Number.isInteger(minutes) ? minutes : null;
    },
    resolveReminderTime: ({ now, targetType, due, timing }) => {
      let remindAt: Date;
      let offsetMinutes: number | null;
      if (timing.kind === "offset") {
        if (!Number.isInteger(timing.offsetMinutes) || timing.offsetMinutes < 0) {
          return err("validation", "Choose a valid offset.", "timing");
        }
        const dueAt = fakeDueInstant(targetType, due);
        if (!dueAt) {
          return err(
            "validation",
            "This item has no due date or start time, so a reminder can't be set before it.",
            "timing"
          );
        }
        remindAt = new Date(dueAt.getTime() - timing.offsetMinutes * 60_000);
        offsetMinutes = timing.offsetMinutes;
      } else {
        remindAt = new Date(timing.at);
        if (Number.isNaN(remindAt.getTime())) {
          return err("validation", "Choose a valid reminder time.", "timing");
        }
        offsetMinutes = null;
      }
      if (remindAt.getTime() <= now.getTime()) {
        return err("validation", "The reminder time must be in the future.", "timing");
      }
      return ok({ remindAt, offsetMinutes });
    },
  };
}

// --- fake store ------------------------------------------------------------

interface StoredTarget {
  type: ReminderTargetType;
  id: string;
  owner: string;
  title: string;
  due: string | null;
  completed: boolean;
}

interface StoredReminder extends ReminderRecord {
  owner: string;
}

function fakeStore() {
  const targets: StoredTarget[] = [];
  const reminders: StoredReminder[] = [];
  const calls = { insert: 0, update: 0, delete: 0 };
  let nextId = 1000;
  let failWith: StoreError | null = null;
  let failGoals = false;

  const fail = () => failWith;

  const store: ReminderStore = {
    async getTarget(type, id) {
      if (fail()) return { target: null, error: failWith };
      const t = targets.find((x) => x.type === type && x.id === id && x.owner === ME);
      const target: TargetRecord | null = t ? { title: t.title, due: t.due } : null;
      return { target, error: null };
    },
    async insert(reminder: NewReminder) {
      calls.insert += 1;
      if (fail()) return { reminder: null, error: failWith };
      const owned = targets.some(
        (x) => x.type === reminder.targetType && x.id === reminder.targetId && x.owner === ME
      );
      if (!owned) return { reminder: null, error: { code: "23503", message: "fk" } };
      const row: StoredReminder = {
        id: uuid(nextId++),
        owner: ME,
        targetType: reminder.targetType,
        targetId: reminder.targetId,
        remindAt: reminder.remindAt,
        offsetMinutes: reminder.offsetMinutes,
        status: "active",
        createdAt: NOW.toISOString(),
      };
      reminders.push(row);
      return { reminder: toRecord(row), error: null };
    },
    async getReminder(id) {
      if (fail()) return { reminder: null, error: failWith };
      const r = reminders.find((x) => x.id === id && x.owner === ME);
      return { reminder: r ? toRecord(r) : null, error: null };
    },
    async update(id, changes: ReminderChanges) {
      calls.update += 1;
      if (fail()) return { reminder: null, error: failWith };
      const r = reminders.find((x) => x.id === id && x.owner === ME && x.status === "active");
      if (!r) return { reminder: null, error: null };
      r.remindAt = changes.remindAt;
      r.offsetMinutes = changes.offsetMinutes;
      return { reminder: toRecord(r), error: null };
    },
    async delete(id) {
      calls.delete += 1;
      if (fail()) return { deleted: false, error: failWith };
      const index = reminders.findIndex((x) => x.id === id && x.owner === ME);
      if (index < 0) return { deleted: false, error: null };
      reminders.splice(index, 1);
      return { deleted: true, error: null };
    },
    async listReminders() {
      if (fail()) return { data: null, error: failWith };
      const mine = reminders.filter((x) => x.owner === ME).map(toRecord);
      // Deliberately unordered: the service sorts.
      return { data: mine.reverse(), error: null };
    },
    async listTargetTitles(type, ids) {
      if (fail()) return { data: null, error: failWith };
      const rows = targets
        .filter((x) => x.type === type && x.owner === ME && ids.includes(x.id))
        .map((x) => ({ id: x.id, title: x.title }));
      return { data: rows, error: null };
    },
    async listTargets(type) {
      if (type === "goal" && failGoals) {
        return { data: null, error: { code: "42P01", message: "no goals table" } };
      }
      if (fail()) return { data: null, error: failWith };
      const rows: TargetRow[] = targets
        .filter((x) => x.type === type && x.owner === ME && !(type === "task" && x.completed))
        .map((x) => ({ id: x.id, title: x.title, due: x.due }));
      return { data: rows, error: null };
    },
  };

  function toRecord(row: StoredReminder): ReminderRecord {
    const { owner: _owner, ...record } = row;
    void _owner;
    return record;
  }

  return {
    store,
    targets,
    reminders,
    calls,
    setFailure(error: StoreError | null) {
      failWith = error;
    },
    setGoalsUnreadable(value: boolean) {
      failGoals = value;
    },
    addTarget(
      type: ReminderTargetType,
      n: number,
      opts: { owner?: string; title?: string; due?: string | null; completed?: boolean } = {}
    ): string {
      const id = uuid(n);
      targets.push({
        type,
        id,
        owner: opts.owner ?? ME,
        title: opts.title ?? `${type}-${n}`,
        due: opts.due === undefined ? null : opts.due,
        completed: opts.completed ?? false,
      });
      return id;
    },
    addReminder(
      n: number,
      targetType: ReminderTargetType,
      targetId: string,
      opts: {
        owner?: string;
        remindAt?: string;
        status?: ReminderRecord["status"];
        offsetMinutes?: number | null;
      } = {}
    ): string {
      const id = uuid(n);
      reminders.push({
        id,
        owner: opts.owner ?? ME,
        targetType,
        targetId,
        remindAt: opts.remindAt ?? "2030-02-01T00:00:00.000Z",
        offsetMinutes: opts.offsetMinutes ?? null,
        status: opts.status ?? "active",
        createdAt: NOW.toISOString(),
      });
      return id;
    },
    snapshot: () => JSON.stringify(reminders),
  };
}

function setup() {
  const clock: Clock = { now: NOW };
  const fake = fakeStore();
  const service = createReminderService(fake.store, makeDeps(clock));
  return { clock, fake, service };
}

const offset = (offsetMinutes: number): ReminderTiming => ({ kind: "offset", offsetMinutes });
const absolute = (at: string): ReminderTiming => ({ kind: "absolute", at });

const TASK_DUE = "2030-03-10";
const EVENT_START = "2030-03-10T15:00:00.000Z";

// --- create ----------------------------------------------------------------

describe("create", () => {
  it("creates absolute and offset reminders for tasks, events and goals", async () => {
    const { fake, service } = setup();
    const task = fake.addTarget("task", 1, { title: "Essay", due: TASK_DUE });
    const event = fake.addTarget("event", 2, { title: "Lecture", due: EVENT_START });
    const goal = fake.addTarget("goal", 3, { title: "Read more" });

    const t = valueOf(await service.create({ targetType: "task", targetId: task, timing: offset(60) }));
    expect(t).toMatchObject({
      targetId: task,
      targetTitle: "Essay",
      status: "active",
      offsetMinutes: 60,
      remindAt: "2030-03-09T23:00:00.000Z",
    });

    const e = valueOf(
      await service.create({ targetType: "event", targetId: event, timing: offset(15) })
    );
    expect(e.remindAt).toBe("2030-03-10T14:45:00.000Z");
    expect(e.targetTitle).toBe("Lecture");

    const g = valueOf(
      await service.create({
        targetType: "goal",
        targetId: goal,
        timing: absolute("2030-06-01T09:00:00.000Z"),
      })
    );
    expect(g).toMatchObject({
      targetType: "goal",
      targetTitle: "Read more",
      offsetMinutes: null,
      remindAt: "2030-06-01T09:00:00.000Z",
      status: "active",
    });

    const abs = valueOf(
      await service.create({
        targetType: "task",
        targetId: task,
        timing: absolute("2030-01-02T00:00:00.000Z"),
      })
    );
    expect(abs.offsetMinutes).toBeNull();
    expect(fake.reminders).toHaveLength(4);
  });

  it("rejects a time that is not in the future without calling insert (R13.2)", async () => {
    const { fake, service } = setup();
    const task = fake.addTarget("task", 1, { due: TASK_DUE });
    const before = fake.snapshot();

    for (const timing of [
      absolute(NOW.toISOString()),
      absolute("2029-12-31T00:00:00.000Z"),
      offset(60 * 24 * 365), // before now
    ]) {
      const error = errorOf(await service.create({ targetType: "task", targetId: task, timing }));
      expect(error).toMatchObject({
        code: "validation",
        message: "The reminder time must be in the future.",
        field: "timing",
      });
    }
    expect(fake.calls.insert).toBe(0);
    expect(fake.snapshot()).toBe(before);
  });

  it("rejects an offset on a target without a due date or start (R13.4, R20.8)", async () => {
    const { fake, service } = setup();
    const undated = fake.addTarget("task", 1, { due: null });
    const goal = fake.addTarget("goal", 2);

    for (const [targetType, targetId] of [
      ["task", undated],
      ["goal", goal],
    ] as const) {
      const error = errorOf(await service.create({ targetType, targetId, timing: offset(10) }));
      expect(error).toMatchObject({ code: "validation", field: "timing" });
      expect(error.message).toContain("no due date or start time");
    }
    expect(fake.calls.insert).toBe(0);
    expect(fake.reminders).toHaveLength(0);
  });

  it("allows an absolute reminder on an undated task", async () => {
    const { fake, service } = setup();
    const undated = fake.addTarget("task", 1, { due: null });
    const created = valueOf(
      await service.create({
        targetType: "task",
        targetId: undated,
        timing: absolute("2030-05-01T00:00:00.000Z"),
      })
    );
    expect(created.offsetMinutes).toBeNull();
  });

  it("reports foreign, missing and malformed targets as not accessible (R13.3)", async () => {
    const { fake, service } = setup();
    const foreign = fake.addTarget("task", 1, { owner: OTHER, due: TASK_DUE });
    // The same id exists as an event of someone else; wrong type must not leak either.
    const ids = [foreign, ID_MISSING, ...MALFORMED_IDS];

    for (const targetId of ids) {
      const error = errorOf(
        await service.create({ targetType: "task", targetId, timing: absolute("2030-05-01T00:00:00.000Z") })
      );
      expect(error).toEqual(TARGET_NOT_ACCESSIBLE);
    }
    expect(fake.reminders).toHaveLength(0);
    expect(fake.calls.insert).toBe(0);
  });

  it("does not call the store for a malformed target id", async () => {
    const { fake, service } = setup();
    let reads = 0;
    const original = fake.store.getTarget;
    fake.store.getTarget = async (...args) => {
      reads += 1;
      return original(...args);
    };
    await service.create({ targetType: "task", targetId: "nope", timing: offset(5) });
    expect(reads).toBe(0);
  });

  it("rejects an unknown target type", async () => {
    const { fake, service } = setup();
    const task = fake.addTarget("task", 1, { due: TASK_DUE });
    const error = errorOf(
      await service.create({
        targetType: "page" as unknown as ReminderTargetType,
        targetId: task,
        timing: offset(5),
      })
    );
    expect(error.code).toBe("validation");
    expect(fake.calls.insert).toBe(0);
  });

  it("maps a foreign key violation from insert to not accessible", async () => {
    const { fake, service } = setup();
    const task = fake.addTarget("task", 1, { due: TASK_DUE });
    // Target is readable, but the database rejects the insert (e.g. deleted in between).
    const original = fake.store.insert;
    fake.store.insert = async () => ({ reminder: null, error: { code: "42501", message: "rls" } });
    const error = errorOf(
      await service.create({ targetType: "task", targetId: task, timing: offset(5) })
    );
    expect(error).toEqual(TARGET_NOT_ACCESSIBLE);
    fake.store.insert = original;
  });

  it("only ever stores future reminders (property)", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: -100_000, max: 100_000 }),
        fc.integer({ min: 0, max: 100_000 }),
        async (minutesFromNow, offsetMinutes) => {
          const { fake, service } = setup();
          const task = fake.addTarget("task", 1, { due: TASK_DUE });
          const at = new Date(NOW.getTime() + minutesFromNow * 60_000).toISOString();
          for (const timing of [absolute(at), offset(offsetMinutes)]) {
            await service.create({ targetType: "task", targetId: task, timing });
          }
          for (const r of fake.reminders) {
            expect(new Date(r.remindAt).getTime()).toBeGreaterThan(NOW.getTime());
          }
        }
      ),
      { numRuns: 50 }
    );
  });
});

// --- edit ------------------------------------------------------------------

describe("edit", () => {
  it("updates an absolute reminder to a later time (R13.5)", async () => {
    const { fake, service } = setup();
    const task = fake.addTarget("task", 1, { title: "Essay", due: TASK_DUE });
    const id = fake.addReminder(10, "task", task, { remindAt: "2030-02-01T00:00:00.000Z" });

    const edited = valueOf(await service.edit(id, absolute("2030-02-15T08:00:00.000Z")));
    expect(edited).toMatchObject({
      id,
      remindAt: "2030-02-15T08:00:00.000Z",
      offsetMinutes: null,
      targetTitle: "Essay",
      status: "active",
    });
    expect(fake.reminders[0].remindAt).toBe("2030-02-15T08:00:00.000Z");
  });

  it("recomputes an offset reminder from the target's current due date", async () => {
    const { fake, service } = setup();
    const task = fake.addTarget("task", 1, { due: "2030-03-10" });
    const created = valueOf(
      await service.create({ targetType: "task", targetId: task, timing: offset(60) })
    );
    expect(created.remindAt).toBe("2030-03-09T23:00:00.000Z");

    // The due date moves; re-saving the same offset follows it.
    fake.targets[0].due = "2030-04-20";
    const edited = valueOf(await service.edit(created.id, offset(60)));
    expect(edited.remindAt).toBe("2030-04-19T23:00:00.000Z");
    expect(edited.offsetMinutes).toBe(60);
  });

  it("switches between absolute and offset timing", async () => {
    const { fake, service } = setup();
    const event = fake.addTarget("event", 1, { due: EVENT_START });
    const id = fake.addReminder(10, "event", event, { offsetMinutes: null });
    const edited = valueOf(await service.edit(id, offset(30)));
    expect(edited.offsetMinutes).toBe(30);
    expect(edited.remindAt).toBe("2030-03-10T14:30:00.000Z");
  });

  it("rejects a past time and leaves the reminder unchanged without calling update", async () => {
    const { fake, service } = setup();
    const task = fake.addTarget("task", 1, { due: TASK_DUE });
    const id = fake.addReminder(10, "task", task);
    const before = fake.snapshot();

    const error = errorOf(await service.edit(id, absolute("2020-01-01T00:00:00.000Z")));
    expect(error).toMatchObject({
      code: "validation",
      message: "The reminder time must be in the future.",
      field: "timing",
    });
    expect(fake.calls.update).toBe(0);
    expect(fake.snapshot()).toBe(before);
  });

  it("rejects an offset when the target has no due date", async () => {
    const { fake, service } = setup();
    const goal = fake.addTarget("goal", 1);
    const id = fake.addReminder(10, "goal", goal);
    const before = fake.snapshot();
    const error = errorOf(await service.edit(id, offset(5)));
    expect(error).toMatchObject({ code: "validation", field: "timing" });
    expect(fake.calls.update).toBe(0);
    expect(fake.snapshot()).toBe(before);
  });

  it("rejects editing a delivered or failed reminder", async () => {
    const { fake, service } = setup();
    const task = fake.addTarget("task", 1, { due: TASK_DUE });
    const delivered = fake.addReminder(10, "task", task, { status: "delivered" });
    const failed = fake.addReminder(11, "task", task, { status: "failed" });
    const before = fake.snapshot();

    for (const id of [delivered, failed]) {
      const error = errorOf(await service.edit(id, absolute("2030-08-01T00:00:00.000Z")));
      expect(error).toEqual({
        code: "validation",
        message: "This reminder has already been sent and can't be changed.",
        field: "reminder",
      });
    }
    expect(fake.calls.update).toBe(0);
    expect(fake.snapshot()).toBe(before);
  });

  it("reports foreign, missing and malformed reminders identically (R13.7)", async () => {
    const { fake, service } = setup();
    const task = fake.addTarget("task", 1, { due: TASK_DUE });
    const foreign = fake.addReminder(10, "task", task, { owner: OTHER });
    const before = fake.snapshot();

    for (const id of [foreign, ID_MISSING, ...MALFORMED_IDS]) {
      const error = errorOf(await service.edit(id, absolute("2030-08-01T00:00:00.000Z")));
      expect(error).toEqual(REMINDER_NOT_ACCESSIBLE);
    }
    expect(fake.calls.update).toBe(0);
    expect(fake.snapshot()).toBe(before);
  });

  it("reports not accessible when the target is gone", async () => {
    const { fake, service } = setup();
    const id = fake.addReminder(10, "task", uuid(999));
    const error = errorOf(await service.edit(id, absolute("2030-08-01T00:00:00.000Z")));
    expect(error).toEqual(REMINDER_NOT_ACCESSIBLE);
    expect(fake.calls.update).toBe(0);
  });

  it("reports not accessible when no row was updated", async () => {
    const { fake, service } = setup();
    const task = fake.addTarget("task", 1, { due: TASK_DUE });
    const id = fake.addReminder(10, "task", task);
    fake.store.update = async () => ({ reminder: null, error: null });
    const error = errorOf(await service.edit(id, absolute("2030-08-01T00:00:00.000Z")));
    expect(error).toEqual(REMINDER_NOT_ACCESSIBLE);
  });
});

// --- cancel ----------------------------------------------------------------

describe("cancel", () => {
  it("removes the reminder row (R13.6)", async () => {
    const { fake, service } = setup();
    const task = fake.addTarget("task", 1, { due: TASK_DUE });
    const keep = fake.addReminder(11, "task", task);
    const id = fake.addReminder(10, "task", task);

    expect(valueOf(await service.cancel(id))).toBeNull();
    expect(fake.reminders.map((r) => r.id)).toEqual([keep]);
    expect(valueOf(await service.list()).map((r) => r.id)).toEqual([keep]);
  });

  it("allows cancelling a delivered reminder", async () => {
    const { fake, service } = setup();
    const task = fake.addTarget("task", 1, { due: TASK_DUE });
    const id = fake.addReminder(10, "task", task, { status: "delivered" });
    expect(valueOf(await service.cancel(id))).toBeNull();
    expect(fake.reminders).toHaveLength(0);
  });

  it("reports foreign, missing and malformed reminders identically (R13.7)", async () => {
    const { fake, service } = setup();
    const task = fake.addTarget("task", 1, { due: TASK_DUE });
    const foreign = fake.addReminder(10, "task", task, { owner: OTHER });

    for (const id of [foreign, ID_MISSING, ...MALFORMED_IDS]) {
      expect(errorOf(await service.cancel(id))).toEqual(REMINDER_NOT_ACCESSIBLE);
    }
    expect(fake.reminders).toHaveLength(1);
  });

  it("does not delete twice", async () => {
    const { fake, service } = setup();
    const task = fake.addTarget("task", 1, { due: TASK_DUE });
    const id = fake.addReminder(10, "task", task);
    valueOf(await service.cancel(id));
    expect(errorOf(await service.cancel(id))).toEqual(REMINDER_NOT_ACCESSIBLE);
  });
});

// --- list ------------------------------------------------------------------

describe("list", () => {
  it("is empty when the student has no reminders", async () => {
    const { service } = setup();
    expect(valueOf(await service.list())).toEqual([]);
  });

  it("orders by time then id and resolves target titles", async () => {
    const { fake, service } = setup();
    const task = fake.addTarget("task", 1, { title: "Essay" });
    const goal = fake.addTarget("goal", 2, { title: "Read" });
    fake.addReminder(13, "task", task, { remindAt: "2030-02-02T00:00:00.000Z" });
    fake.addReminder(12, "goal", goal, { remindAt: "2030-02-01T00:00:00.000Z" });
    fake.addReminder(11, "task", task, { remindAt: "2030-02-02T00:00:00.000Z" });
    fake.addReminder(14, "task", uuid(777), { remindAt: "2030-03-01T00:00:00.000Z" }); // gone
    fake.addReminder(15, "task", task, { owner: OTHER });

    const listed = valueOf(await service.list());
    expect(listed.map((r) => r.id)).toEqual([uuid(12), uuid(11), uuid(13), uuid(14)]);
    expect(listed.map((r) => r.targetTitle)).toEqual(["Read", "Essay", "Essay", ""]);
  });

  it("looks titles up in chunks of at most 500", async () => {
    const { fake, service } = setup();
    const sizes: number[] = [];
    const original = fake.store.listTargetTitles;
    fake.store.listTargetTitles = async (type, ids) => {
      sizes.push(ids.length);
      return original(type, ids);
    };
    for (let i = 0; i < 1100; i += 1) {
      const t = fake.addTarget("task", 10_000 + i);
      fake.addReminder(20_000 + i, "task", t);
    }
    expect(valueOf(await service.list())).toHaveLength(1100);
    expect(sizes).toEqual([500, 500, 100]);
  });

  it("sorts by instant then id (property)", () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.record({
            id: fc.uuid(),
            remindAt: fc
              .date({ min: new Date("2030-01-01"), max: new Date("2031-01-01"), noInvalidDate: true })
              .map((d) => d.toISOString()),
          })
        ),
        (items) => {
          const sorted = sortReminders(items);
          expect(sorted).toHaveLength(items.length);
          for (let i = 1; i < sorted.length; i += 1) {
            const a = sorted[i - 1];
            const b = sorted[i];
            const diff = Date.parse(a.remindAt) - Date.parse(b.remindAt);
            expect(diff < 0 || (diff === 0 && a.id <= b.id)).toBe(true);
          }
        }
      )
    );
  });
});

// --- listTargets -----------------------------------------------------------

describe("listTargets", () => {
  it("excludes completed tasks, resolves due instants and orders results", async () => {
    const { fake, service } = setup();
    fake.addTarget("task", 1, { title: "banana", due: "2030-03-10" });
    fake.addTarget("task", 2, { title: "Apple", due: null });
    fake.addTarget("task", 3, { title: "done", completed: true });
    fake.addTarget("task", 4, { title: "foreign", owner: OTHER });
    fake.addTarget("event", 5, { title: "Lecture", due: EVENT_START });
    fake.addTarget("goal", 6, { title: "Goal" });

    const options = valueOf(await service.listTargets());
    expect(options).toEqual([
      { type: "task", id: uuid(2), title: "Apple", dueAt: null },
      { type: "task", id: uuid(1), title: "banana", dueAt: "2030-03-10T00:00:00.000Z" },
      { type: "event", id: uuid(5), title: "Lecture", dueAt: EVENT_START },
      { type: "goal", id: uuid(6), title: "Goal", dueAt: null },
    ]);
  });

  it("is empty when there is nothing to remind about", async () => {
    const { service } = setup();
    expect(valueOf(await service.listTargets())).toEqual([]);
  });

  it("treats an unreadable goals table as empty", async () => {
    const { fake, service } = setup();
    fake.addTarget("task", 1, { title: "Essay" });
    fake.setGoalsUnreadable(true);
    const options = valueOf(await service.listTargets());
    expect(options.map((o) => o.type)).toEqual(["task"]);
  });
});

// --- failures --------------------------------------------------------------

describe("store failures", () => {
  it("maps unexpected store errors to service_unavailable", async () => {
    const { fake, service } = setup();
    const task = fake.addTarget("task", 1, { due: TASK_DUE });
    const id = fake.addReminder(10, "task", task);
    fake.setFailure({ code: "XX000", message: "boom" });

    const unavailable = { code: "service_unavailable" };
    expect(
      errorOf(await service.create({ targetType: "task", targetId: task, timing: offset(5) }))
    ).toMatchObject(unavailable);
    expect(errorOf(await service.edit(id, offset(5)))).toMatchObject(unavailable);
    expect(errorOf(await service.cancel(id))).toMatchObject(unavailable);
    expect(errorOf(await service.list())).toMatchObject(unavailable);
    expect(errorOf(await service.listTargets())).toMatchObject(unavailable);
  });

  it("does not create anything when the insert fails", async () => {
    const { fake, service } = setup();
    const task = fake.addTarget("task", 1, { due: TASK_DUE });
    fake.store.insert = async () => ({ reminder: null, error: { code: "XX000", message: "boom" } });
    const error = errorOf(
      await service.create({ targetType: "task", targetId: task, timing: offset(5) })
    );
    expect(error.code).toBe("service_unavailable");
    expect(fake.reminders).toHaveLength(0);
  });
});
