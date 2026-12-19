import { describe, it, expect } from "vitest";
import fc from "fast-check";
import { err, ok, type Result } from "@/lib/core/result";
import {
  createGoalService,
  sortGoals,
  type Goal,
  type GoalStore,
  type StoreError,
} from "./service";

fc.configureGlobal({ numRuns: 100 });

const ID_FOREIGN = "99999999-9999-4999-8999-999999999999";
const ID_MISSING = "88888888-8888-4888-8888-888888888888";
const NOT_ACCESSIBLE = "That goal is not accessible.";
const PROGRESS_MESSAGE = "Progress must be a whole number from 0 to 100.";

const CHECK_VIOLATION: StoreError = { code: "23514", message: "check violation" };

function goal(overrides: Partial<Goal> & { id: string }): Goal {
  return {
    title: "Goal",
    description: "",
    progress: 0,
    completed: false,
    createdAt: "2026-01-01T00:00:00Z",
    ...overrides,
  };
}

/**
 * An in-memory store. `foreign` goals exist but are invisible to the student,
 * as under Row Level Security. Every write is checked against the table's
 * CHECK (NOT completed OR progress = 100) and reports 23514 on a violation,
 * leaving the row untouched. `failWith` makes every call fail.
 */
function makeStore(options: { failWith?: StoreError; seed?: Goal[] } = {}) {
  const goals: Goal[] = [...(options.seed ?? [])];
  const foreign = new Set<string>([ID_FOREIGN]);
  const calls: string[] = [];
  let counter = 0;
  const error = options.failWith ?? null;

  type Written = { goal: Goal | null; error: StoreError | null };

  function write(id: string, changes: Partial<Goal>): Written {
    const index = goals.findIndex((g) => g.id === id);
    if (index < 0 || foreign.has(id)) return { goal: null, error: null };
    const next = { ...goals[index], ...changes };
    if (next.completed && next.progress !== 100) return { goal: null, error: CHECK_VIOLATION };
    goals[index] = next;
    return { goal: next, error: null };
  }

  const store: GoalStore = {
    async create(values) {
      calls.push("create");
      if (error) return { goal: null, error };
      counter += 1;
      const created: Goal = {
        id: `00000000-0000-4000-8000-${String(counter).padStart(12, "0")}`,
        title: values.title,
        description: values.description,
        progress: 0,
        completed: false,
        createdAt: `2026-01-01T00:00:${String(counter % 60).padStart(2, "0")}Z`,
      };
      goals.push(created);
      return { goal: created, error: null };
    },
    async get(id) {
      calls.push(`get:${id}`);
      if (error) return { goal: null, error };
      const found = goals.find((g) => g.id === id);
      return { goal: found && !foreign.has(id) ? found : null, error: null };
    },
    async update(id, changes) {
      calls.push(`update:${id}`);
      if (error) return { goal: null, error };
      return write(id, changes);
    },
    async updateProgress(id, progress, markIncomplete) {
      calls.push(`updateProgress:${id}`);
      if (error) return { goal: null, error };
      return write(id, markIncomplete ? { progress, completed: false } : { progress });
    },
    async complete(id) {
      calls.push(`complete:${id}`);
      if (error) return { goal: null, error };
      return write(id, { completed: true, progress: 100 });
    },
    async remove(id) {
      calls.push(`remove:${id}`);
      if (error) return { deleted: false, error };
      const index = goals.findIndex((g) => g.id === id);
      if (index < 0 || foreign.has(id)) return { deleted: false, error: null };
      goals.splice(index, 1);
      return { deleted: true, error: null };
    },
    async list() {
      calls.push("list");
      if (error) return { data: null, error };
      return { data: goals.filter((g) => !foreign.has(g.id)), error: null };
    },
  };
  return { store, goals, calls };
}

/** A fake Reminder_Service dependency that rejects times at or before `now`. */
function makeReminderDep(now = Date.parse("2026-06-01T12:00:00Z")) {
  const calls: Array<{ goalId: string; at: string }> = [];
  const createGoalReminder = async (
    goalId: string,
    at: string
  ): Promise<Result<{ remindAt: string }>> => {
    calls.push({ goalId, at });
    const time = Date.parse(at);
    if (Number.isNaN(time) || time <= now) {
      return err("validation", "The reminder time must be in the future.", "timing");
    }
    return ok({ remindAt: new Date(time).toISOString() });
  };
  return { createGoalReminder, calls };
}

function makeService(options: { failWith?: StoreError; seed?: Goal[] } = {}) {
  const fake = makeStore(options);
  const reminder = makeReminderDep();
  const service = createGoalService(fake.store, {
    createGoalReminder: reminder.createGoalReminder,
  });
  return { service, ...fake, reminderCalls: reminder.calls };
}

async function createOwned(service: ReturnType<typeof makeService>["service"]): Promise<Goal> {
  const created = await service.create({ title: "Owned" });
  if (!created.ok) throw new Error("setup failed");
  return created.value;
}

// Feature: student-digital-notebook, Property 40: Goal progress bounds and completion
// Validates: Requirements 20.1, 20.3, 20.4, 20.5
describe("Property 40: goal progress bounds and completion", () => {
  const progressInput = fc.oneof(
    fc.integer({ min: -300, max: 300 }),
    fc.double({ noNaN: false }),
    fc.double({ min: -200, max: 200, noNaN: true }),
    fc.constantFrom(NaN, Infinity, -Infinity, 0, 100, 101, -1, 1.5, 99.999),
    fc.string(),
    fc.constantFrom(null, undefined, true, {}, [], "50")
  );

  const accepted = (value: unknown): value is number =>
    typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 100;

  it("accepts a progress update if and only if it is an integer in [0, 100]", async () => {
    await fc.assert(
      fc.asyncProperty(progressInput, async (value) => {
        const { service, store } = makeService();
        const owned = await createOwned(service);

        const result = await service.updateProgress(owned.id, value);
        const after = (await store.get(owned.id)).goal;

        if (accepted(value)) {
          expect(result.ok).toBe(true);
          expect(after?.progress).toBe(value);
          expect(after?.completed).toBe(false);
        } else {
          expect(result.ok).toBe(false);
          if (!result.ok) {
            expect(result.error.code).toBe("validation");
            expect(result.error.message).toBe(PROGRESS_MESSAGE);
            expect(result.error.field).toBe("progress");
          }
          expect(after).toEqual(owned);
        }
      })
    );
  });

  it("never calls the store with a rejected progress value", async () => {
    await fc.assert(
      fc.asyncProperty(
        progressInput.filter((v) => !accepted(v)),
        async (value) => {
          const { service, calls } = makeService();
          await service.updateProgress("11111111-1111-4111-8111-111111111111", value);
          expect(calls).toEqual([]);
        }
      )
    );
  });

  type Op =
    | { kind: "create" }
    | { kind: "progress"; target: number; value: unknown }
    | { kind: "complete"; target: number }
    | { kind: "edit"; target: number; title: string };

  const op: fc.Arbitrary<Op> = fc.oneof(
    fc.constant<Op>({ kind: "create" }),
    fc.record({
      kind: fc.constant("progress" as const),
      target: fc.nat(10),
      value: progressInput,
    }),
    fc.record({ kind: fc.constant("complete" as const), target: fc.nat(10) }),
    fc.record({
      kind: fc.constant("edit" as const),
      target: fc.nat(10),
      title: fc.string({ maxLength: 210 }),
    })
  );

  it("keeps progress in [0, 100] and every completed goal at exactly 100 through any sequence", async () => {
    await fc.assert(
      fc.asyncProperty(fc.array(op, { maxLength: 30 }), async (ops) => {
        const { service, goals } = makeService();

        const assertInvariant = () => {
          for (const g of goals) {
            expect(Number.isInteger(g.progress)).toBe(true);
            expect(g.progress).toBeGreaterThanOrEqual(0);
            expect(g.progress).toBeLessThanOrEqual(100);
            if (g.completed) expect(g.progress).toBe(100);
          }
        };

        for (const step of ops) {
          const before = goals.map((g) => ({ ...g }));
          const target = goals.length > 0 ? goals[step.kind === "create" ? 0 : step.target % goals.length] : undefined;
          const id = target?.id ?? ID_MISSING;

          if (step.kind === "create") {
            const result = await service.create({ title: "Goal" });
            expect(result.ok).toBe(true);
            if (result.ok) {
              expect(result.value.progress).toBe(0);
              expect(result.value.completed).toBe(false);
            }
          } else if (step.kind === "progress") {
            const result = await service.updateProgress(id, step.value);
            if (!accepted(step.value)) {
              expect(result.ok).toBe(false);
              expect(goals).toEqual(before);
            } else if (target) {
              expect(result.ok).toBe(true);
              const stored = goals.find((g) => g.id === id);
              expect(stored?.progress).toBe(step.value);
              // Lowering below 100 always clears completed; 100 does not complete.
              if (step.value < 100) expect(stored?.completed).toBe(false);
              else expect(stored?.completed).toBe(target.completed);
            }
          } else if (step.kind === "complete") {
            const result = await service.complete(id);
            if (target) {
              expect(result.ok).toBe(true);
              const stored = goals.find((g) => g.id === id);
              expect(stored?.progress).toBe(100);
              expect(stored?.completed).toBe(true);
            } else {
              expect(result.ok).toBe(false);
            }
          } else {
            const result = await service.edit(id, { title: step.title });
            const length = step.title.trim().length;
            if (target && length >= 1 && length <= 200) {
              expect(result.ok).toBe(true);
              const stored = goals.find((g) => g.id === id);
              expect(stored?.progress).toBe(target.progress);
              expect(stored?.completed).toBe(target.completed);
            } else {
              expect(result.ok).toBe(false);
              expect(goals).toEqual(before);
            }
          }
          assertInvariant();
        }
      })
    );
  });

  it("marks a goal complete with progress exactly 100, from any prior progress", async () => {
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: 0, max: 100 }), async (progress) => {
        const { service, store } = makeService();
        const owned = await createOwned(service);
        await service.updateProgress(owned.id, progress);

        const result = await service.complete(owned.id);
        expect(result.ok).toBe(true);
        if (result.ok) {
          expect(result.value.progress).toBe(100);
          expect(result.value.completed).toBe(true);
        }

        const again = await service.complete(owned.id);
        expect(again).toEqual(result);
        expect((await store.get(owned.id)).goal?.progress).toBe(100);
      })
    );
  });
});

describe("create (R20.1, R20.2)", () => {
  it("creates a goal with progress 0, not completed, and a trimmed title", async () => {
    const { service } = makeService();
    const result = await service.create({ title: "  Read more  " });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.title).toBe("Read more");
      expect(result.value.description).toBe("");
      expect(result.value.progress).toBe(0);
      expect(result.value.completed).toBe(false);
    }
  });

  it.each([
    ["1 character", "a", true],
    ["200 characters", "a".repeat(200), true],
    ["201 characters", "a".repeat(201), false],
    ["empty", "", false],
    ["whitespace only", "   \t ", false],
  ])("title of %s", async (_name, title, valid) => {
    const { service, calls } = makeService();
    const result = await service.create({ title });
    expect(result.ok).toBe(valid);
    if (!result.ok) {
      expect(result.error.code).toBe("validation");
      expect(result.error.field).toBe("title");
      expect(calls).toEqual([]);
    }
  });

  it("counts the trimmed title length", async () => {
    const { service } = makeService();
    expect((await service.create({ title: ` ${"a".repeat(200)} ` })).ok).toBe(true);
    expect((await service.create({ title: ` ${"a".repeat(201)} ` })).ok).toBe(false);
  });

  it.each([
    ["omitted", undefined, true],
    ["empty", "", true],
    ["1000 characters", "d".repeat(1000), true],
    ["1001 characters", "d".repeat(1001), false],
  ])("description %s", async (_name, description, valid) => {
    const { service, calls } = makeService();
    const result = await service.create({ title: "Goal", description });
    expect(result.ok).toBe(valid);
    if (!result.ok) {
      expect(result.error.field).toBe("description");
      expect(calls).toEqual([]);
    }
  });

  it("stores a trimmed description", async () => {
    const { service } = makeService();
    const result = await service.create({ title: "Goal", description: "  notes  " });
    expect(result.ok && result.value.description).toBe("notes");
  });
});

describe("edit (R20.2)", () => {
  it("changes only the provided fields", async () => {
    const { service } = makeService();
    const owned = await service.create({ title: "Old", description: "keep" });
    if (!owned.ok) throw new Error("setup failed");

    const result = await service.edit(owned.value.id, { title: "  New " });
    expect(result.ok && result.value.title).toBe("New");
    expect(result.ok && result.value.description).toBe("keep");
  });

  it("leaves the goal unchanged on a validation failure", async () => {
    const { service, goals, calls } = makeService();
    const owned = await createOwned(service);
    const before = goals.map((g) => ({ ...g }));
    calls.length = 0;

    const badTitle = await service.edit(owned.id, { title: "   ", description: "ok" });
    const badDescription = await service.edit(owned.id, { description: "d".repeat(1001) });

    expect(!badTitle.ok && badTitle.error.field).toBe("title");
    expect(!badDescription.ok && badDescription.error.field).toBe("description");
    expect(goals).toEqual(before);
    expect(calls).toEqual([]);
  });

  it("rejects an empty patch", async () => {
    const { service, calls } = makeService();
    const owned = await createOwned(service);
    calls.length = 0;
    const result = await service.edit(owned.id, {});
    expect(!result.ok && result.error.code).toBe("validation");
    expect(calls).toEqual([]);
  });
});

describe("not accessible goals (R20.9)", () => {
  const ids = [
    ["missing", ID_MISSING],
    ["not owned", ID_FOREIGN],
    ["malformed", "not-a-uuid"],
    ["empty", ""],
  ] as const;

  const actions: Array<
    [string, (s: ReturnType<typeof makeService>["service"], id: string) => Promise<Result<unknown>>]
  > = [
    ["edit", (s, id) => s.edit(id, { title: "New" })],
    ["remove", (s, id) => s.remove(id)],
    ["updateProgress", (s, id) => s.updateProgress(id, 50)],
    ["complete", (s, id) => s.complete(id)],
    ["setReminder", (s, id) => s.setReminder(id, "2030-01-01T00:00:00Z")],
  ];

  it.each(actions)("%s gives an identical not_authorized error for every kind of id", async (_name, run) => {
    const { service, goals } = makeService({ seed: [goal({ id: ID_FOREIGN })] });
    const errors: unknown[] = [];
    for (const [, id] of ids) {
      const result = await run(service, id);
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error.code).toBe("not_authorized");
        expect(result.error.message).toBe(NOT_ACCESSIBLE);
        errors.push(result);
      }
    }
    expect(new Set(errors.map((e) => JSON.stringify(e))).size).toBe(1);
    expect(goals).toEqual([goal({ id: ID_FOREIGN })]);
  });

  it("never calls the store for a malformed id", async () => {
    const { service, calls } = makeService();
    await service.edit("nope", { title: "x" });
    await service.remove("nope");
    await service.updateProgress("nope", 10);
    await service.complete("nope");
    await service.setReminder("nope", "2030-01-01T00:00:00Z");
    expect(calls).toEqual([]);
  });

  it("does not create a reminder for an inaccessible goal", async () => {
    const { service, reminderCalls } = makeService({ seed: [goal({ id: ID_FOREIGN })] });
    await service.setReminder(ID_MISSING, "2030-01-01T00:00:00Z");
    await service.setReminder(ID_FOREIGN, "2030-01-01T00:00:00Z");
    await service.setReminder("bad", "2030-01-01T00:00:00Z");
    expect(reminderCalls).toEqual([]);
  });
});

describe("remove", () => {
  it("deletes an owned goal", async () => {
    const { service, goals } = makeService();
    const owned = await createOwned(service);
    expect((await service.remove(owned.id)).ok).toBe(true);
    expect(goals).toEqual([]);
  });
});

describe("updateProgress on a completed goal (consistency)", () => {
  it("makes a completed goal incomplete when progress drops below 100", async () => {
    const { service } = makeService();
    const owned = await createOwned(service);
    await service.complete(owned.id);

    const result = await service.updateProgress(owned.id, 40);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.progress).toBe(40);
      expect(result.value.completed).toBe(false);
    }
  });

  it("keeps a completed goal completed when progress is set to 100", async () => {
    const { service } = makeService();
    const owned = await createOwned(service);
    await service.complete(owned.id);
    const result = await service.updateProgress(owned.id, 100);
    expect(result.ok && result.value.completed).toBe(true);
  });

  it("does not complete an incomplete goal when progress reaches 100", async () => {
    const { service } = makeService();
    const owned = await createOwned(service);
    const result = await service.updateProgress(owned.id, 100);
    expect(result.ok && result.value.progress).toBe(100);
    expect(result.ok && result.value.completed).toBe(false);
  });
});

describe("setReminder (R20.7, R20.8)", () => {
  it("delegates to the dependency with the goal id and time", async () => {
    const { service, reminderCalls } = makeService();
    const owned = await createOwned(service);
    const result = await service.setReminder(owned.id, "2026-07-01T09:00:00.000Z");
    expect(result).toEqual(ok({ remindAt: "2026-07-01T09:00:00.000Z" }));
    expect(reminderCalls).toEqual([{ goalId: owned.id, at: "2026-07-01T09:00:00.000Z" }]);
  });

  it.each([
    ["past", "2026-05-01T09:00:00.000Z"],
    ["equal to now", "2026-06-01T12:00:00.000Z"],
  ])("returns the dependency's validation error unchanged for a %s time", async (_name, at) => {
    const { service, reminderCalls } = makeService();
    const owned = await createOwned(service);
    const result = await service.setReminder(owned.id, at);
    expect(result).toEqual(err("validation", "The reminder time must be in the future.", "timing"));
    expect(reminderCalls).toEqual([{ goalId: owned.id, at }]);
  });
});

describe("list (R20.6, R20.10)", () => {
  it("returns an empty array when there are no goals", async () => {
    const { service } = makeService();
    expect(await service.list()).toEqual(ok([]));
  });

  it("orders incomplete first, then newest first, and excludes foreign goals", async () => {
    const a = goal({ id: "00000000-0000-4000-8000-00000000000a", createdAt: "2026-01-01T00:00:00Z" });
    const b = goal({ id: "00000000-0000-4000-8000-00000000000b", createdAt: "2026-01-03T00:00:00Z", completed: true, progress: 100 });
    const c = goal({ id: "00000000-0000-4000-8000-00000000000c", createdAt: "2026-01-02T00:00:00Z", progress: 30 });
    const foreign = goal({ id: ID_FOREIGN, createdAt: "2026-02-01T00:00:00Z" });
    const { service } = makeService({ seed: [a, b, c, foreign] });

    const result = await service.list();
    expect(result.ok && result.value.map((g) => g.id)).toEqual([c.id, a.id, b.id]);
    expect(result.ok && result.value.find((g) => g.id === c.id)?.progress).toBe(30);
  });
});

describe("store failures", () => {
  const failure: StoreError = { code: "08006", message: "connection lost" };

  it("reports service_unavailable for every operation", async () => {
    const { service } = makeService({ failWith: failure });
    const id = "11111111-1111-4111-8111-111111111111";
    const results = [
      await service.create({ title: "Goal" }),
      await service.edit(id, { title: "New" }),
      await service.remove(id),
      await service.updateProgress(id, 10),
      await service.complete(id),
      await service.list(),
      await service.setReminder(id, "2030-01-01T00:00:00Z"),
    ];
    for (const result of results) {
      expect(!result.ok && result.error.code).toBe("service_unavailable");
    }
  });

  it("maps a check violation to a validation error", async () => {
    const { service } = makeService({ failWith: CHECK_VIOLATION });
    const result = await service.create({ title: "Goal" });
    expect(!result.ok && result.error.code).toBe("validation");
  });
});

describe("sortGoals", () => {
  it("is pure and deterministic", () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.record({
            id: fc.uuid(),
            title: fc.constant("g"),
            description: fc.constant(""),
            progress: fc.integer({ min: 0, max: 100 }),
            completed: fc.boolean(),
            createdAt: fc.constantFrom("2026-01-01T00:00:00Z", "2026-01-02T00:00:00Z", "2026-01-03T00:00:00Z"),
          }),
          { maxLength: 20 }
        ),
        (goals) => {
          const snapshot = JSON.stringify(goals);
          const sorted = sortGoals(goals);

          expect(JSON.stringify(goals)).toBe(snapshot);
          expect(sorted).toHaveLength(goals.length);
          expect(sortGoals(sorted)).toEqual(sorted);
          expect(sortGoals([...goals].reverse())).toEqual(sorted);

          const firstCompleted = sorted.findIndex((g) => g.completed);
          if (firstCompleted >= 0) {
            expect(sorted.slice(firstCompleted).every((g) => g.completed)).toBe(true);
          }
          for (let i = 1; i < sorted.length; i += 1) {
            const prev = sorted[i - 1];
            const cur = sorted[i];
            if (prev.completed === cur.completed) {
              expect(prev.createdAt >= cur.createdAt).toBe(true);
            }
          }
        }
      )
    );
  });
});
