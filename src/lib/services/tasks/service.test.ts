import { describe, it, expect } from "vitest";
import fc from "fast-check";
import {
  createTaskService,
  sortTasks,
  type StoreError,
  type Task,
  type TaskStore,
} from "./service";

const ID_A = "11111111-1111-4111-8111-111111111111";
const ID_B = "22222222-2222-4222-8222-222222222222";
const ID_FOREIGN = "99999999-9999-4999-8999-999999999999";
const ID_MISSING = "88888888-8888-4888-8888-888888888888";

/**
 * An in-memory store. Rows in `foreign` exist but are invisible to the
 * student, as under Row Level Security. `failWith` makes every call fail.
 */
function makeStore(options: { failWith?: StoreError; seed?: Task[] } = {}) {
  const tasks: Task[] = [...(options.seed ?? [])];
  const foreign = new Set<string>([ID_FOREIGN]);
  const calls: string[] = [];
  let counter = 0;
  const error = options.failWith ?? null;

  const store: TaskStore = {
    async create(values) {
      calls.push("create");
      if (error) return { task: null, error };
      counter += 1;
      const task: Task = {
        id: `00000000-0000-4000-8000-${String(counter).padStart(12, "0")}`,
        title: values.title,
        completed: false,
        dueDate: values.dueDate,
        priority: values.priority,
        createdAt: `2026-01-01T00:00:${String(counter % 60).padStart(2, "0")}Z`,
      };
      tasks.push(task);
      return { task, error: null };
    },
    async update(id, changes) {
      calls.push(`update:${id}`);
      if (error) return { task: null, error };
      const index = tasks.findIndex((t) => t.id === id);
      if (index < 0 || foreign.has(id)) return { task: null, error: null };
      tasks[index] = { ...tasks[index], ...changes };
      return { task: tasks[index], error: null };
    },
    async remove(id) {
      calls.push(`remove:${id}`);
      if (error) return { deleted: false, error };
      const index = tasks.findIndex((t) => t.id === id);
      if (index < 0 || foreign.has(id)) return { deleted: false, error: null };
      tasks.splice(index, 1);
      return { deleted: true, error: null };
    },
    async list() {
      calls.push("list");
      if (error) return { data: null, error };
      return { data: tasks.filter((t) => !foreign.has(t.id)), error: null };
    },
  };
  return { store, tasks, calls };
}

function task(overrides: Partial<Task> & { id: string }): Task {
  return {
    title: "Task",
    completed: false,
    dueDate: null,
    priority: null,
    createdAt: "2026-01-01T00:00:00Z",
    ...overrides,
  };
}

describe("title validation (R5.2)", () => {
  it("trims the title and stores the trimmed value", async () => {
    const { store, tasks } = makeStore();
    const result = await createTaskService(store).create({ title: "  Essay draft  " });
    expect(result).toMatchObject({ ok: true, value: { title: "Essay draft", completed: false } });
    expect(tasks.map((t) => t.title)).toEqual(["Essay draft"]);
  });

  it("rejects empty, whitespace-only and 201-character titles without calling the store", async () => {
    const { store, calls } = makeStore();
    const service = createTaskService(store);
    for (const bad of ["", "   ", "x".repeat(201), `  ${"y".repeat(201)}  `]) {
      expect(await service.create({ title: bad })).toMatchObject({
        ok: false,
        error: { code: "validation", field: "title" },
      });
      expect(await service.edit(ID_A, { title: bad })).toMatchObject({
        ok: false,
        error: { code: "validation", field: "title" },
      });
    }
    expect(calls).toEqual([]);
  });

  it("accepts the 1 and 200 character boundaries after trimming", async () => {
    const { store } = makeStore();
    const service = createTaskService(store);
    expect((await service.create({ title: "a" })).ok).toBe(true);
    expect((await service.create({ title: ` ${"b".repeat(200)} ` })).ok).toBe(true);
  });
});

describe("due date validation", () => {
  it("accepts valid calendar dates, including a leap day", async () => {
    const { store } = makeStore();
    const service = createTaskService(store);
    for (const date of ["2028-02-29", "2027-12-31", "2026-01-01"]) {
      expect(await service.create({ title: "t", dueDate: date })).toMatchObject({
        ok: true,
        value: { dueDate: date },
      });
    }
  });

  it("rejects invalid dates without calling the store", async () => {
    const { store, calls } = makeStore();
    const service = createTaskService(store);
    for (const bad of [
      "2027-02-29",
      "2027-13-01",
      "2027-1-1",
      "tomorrow",
      " 2027-01-01",
      "2027-01-01T00:00:00Z",
    ]) {
      expect(await service.create({ title: "t", dueDate: bad })).toMatchObject({
        ok: false,
        error: { code: "validation", field: "dueDate" },
      });
      expect(await service.edit(ID_A, { dueDate: bad })).toMatchObject({
        ok: false,
        error: { code: "validation", field: "dueDate" },
      });
    }
    expect(calls).toEqual([]);
  });

  it("treats an empty, null or missing due date as none", async () => {
    const { store } = makeStore();
    const service = createTaskService(store);
    for (const dueDate of ["", null, undefined]) {
      expect(await service.create({ title: "t", dueDate })).toMatchObject({
        ok: true,
        value: { dueDate: null },
      });
    }
  });
});

describe("priority validation", () => {
  it("accepts Low, Medium and High and treats empty as none", async () => {
    const { store } = makeStore();
    const service = createTaskService(store);
    for (const priority of ["Low", "Medium", "High"] as const) {
      expect(await service.create({ title: "t", priority })).toMatchObject({
        ok: true,
        value: { priority },
      });
    }
    expect(await service.create({ title: "t", priority: "" })).toMatchObject({
      ok: true,
      value: { priority: null },
    });
  });

  it("rejects other values, including different casing", async () => {
    const { store, calls } = makeStore();
    const service = createTaskService(store);
    for (const bad of ["low", "HIGH", "Urgent", " High"]) {
      expect(await service.create({ title: "t", priority: bad })).toMatchObject({
        ok: false,
        error: { code: "validation", field: "priority" },
      });
    }
    expect(calls).toEqual([]);
  });
});

// Feature: student-digital-notebook, Property 36: Priority enum validity
// Validates: Requirements 19.4, 19.5
describe("Property 36: Priority enum validity", () => {
  it("create accepts a priority iff it is Low/Medium/High, and a rejection leaves the list unchanged", async () => {
    await fc.assert(
      fc.asyncProperty(
        // "" means "no priority" and is covered separately.
        fc.oneof(fc.string(), fc.constantFrom("Low", "Medium", "High", "low", "High ")),
        async (priority) => {
          fc.pre(priority !== "");
          const { store, tasks } = makeStore({
            seed: [task({ id: ID_A, title: "Existing" })],
          });
          const service = createTaskService(store);
          const before = JSON.stringify(tasks);

          const result = await service.create({ title: "New", priority });
          const valid = priority === "Low" || priority === "Medium" || priority === "High";

          expect(result.ok).toBe(valid);
          if (valid) {
            expect(tasks).toHaveLength(2);
          } else {
            expect(result).toMatchObject({ error: { code: "validation", field: "priority" } });
            expect(JSON.stringify(tasks)).toBe(before);
          }
        }
      )
    );
  });
});

describe("complete / markIncomplete (R5.4, R5.5)", () => {
  it("set the exact value, repeatedly", async () => {
    const { store } = makeStore({ seed: [task({ id: ID_A })] });
    const service = createTaskService(store);

    for (let i = 0; i < 3; i++) {
      expect(await service.complete(ID_A)).toMatchObject({ ok: true, value: { completed: true } });
    }
    for (let i = 0; i < 3; i++) {
      expect(await service.markIncomplete(ID_A)).toMatchObject({
        ok: true,
        value: { completed: false },
      });
    }
    expect(await service.complete(ID_A)).toMatchObject({ ok: true, value: { completed: true } });
  });
});

describe("edit (R5.3)", () => {
  it("updates the provided fields only", async () => {
    const { store } = makeStore({
      seed: [task({ id: ID_A, title: "Old", dueDate: "2027-01-01", priority: "Low" })],
    });
    const result = await createTaskService(store).edit(ID_A, { title: "  New  " });
    expect(result).toMatchObject({
      ok: true,
      value: { title: "New", dueDate: "2027-01-01", priority: "Low" },
    });
  });

  it("can clear the due date and the priority", async () => {
    const { store } = makeStore({
      seed: [task({ id: ID_A, dueDate: "2027-01-01", priority: "High" })],
    });
    const service = createTaskService(store);
    expect(await service.edit(ID_A, { dueDate: null, priority: null })).toMatchObject({
      ok: true,
      value: { dueDate: null, priority: null },
    });

    const second = makeStore({
      seed: [task({ id: ID_A, dueDate: "2027-01-01", priority: "High" })],
    });
    expect(await createTaskService(second.store).edit(ID_A, { dueDate: "", priority: "" })).toMatchObject({
      ok: true,
      value: { dueDate: null, priority: null },
    });
  });

  it("changes nothing when any provided field is invalid", async () => {
    const original = task({ id: ID_A, title: "Keep", dueDate: "2027-01-01", priority: "Low" });
    const { store, tasks, calls } = makeStore({ seed: [original] });
    const result = await createTaskService(store).edit(ID_A, {
      title: "Changed",
      priority: "Urgent",
    });
    expect(result).toMatchObject({ ok: false, error: { code: "validation", field: "priority" } });
    expect(tasks).toEqual([original]);
    expect(calls).toEqual([]);
  });

  it("rejects an empty patch without calling the store", async () => {
    const { store, calls } = makeStore({ seed: [task({ id: ID_A })] });
    expect(await createTaskService(store).edit(ID_A, {})).toMatchObject({
      ok: false,
      error: { code: "validation" },
    });
    expect(calls).toEqual([]);
  });
});

describe("remove (R5.6)", () => {
  it("deletes the task", async () => {
    const { store, tasks } = makeStore({ seed: [task({ id: ID_A }), task({ id: ID_B })] });
    expect(await createTaskService(store).remove(ID_A)).toEqual({ ok: true, value: null });
    expect(tasks.map((t) => t.id)).toEqual([ID_B]);
  });
});

describe("inaccessible tasks (R5.10)", () => {
  it("reports missing, not-owned and malformed ids identically", async () => {
    const { store } = makeStore({ seed: [task({ id: ID_FOREIGN })] });
    const service = createTaskService(store);

    const outcomes: unknown[] = [];
    for (const id of [ID_MISSING, ID_FOREIGN, "not-a-uuid", ""]) {
      outcomes.push(await service.edit(id, { title: "x" }));
      outcomes.push(await service.complete(id));
      outcomes.push(await service.markIncomplete(id));
      outcomes.push(await service.remove(id));
    }

    for (const outcome of outcomes) {
      expect(outcome).toEqual({
        ok: false,
        error: { code: "not_authorized", message: "That task is not accessible.", field: undefined },
      });
    }
  });

  it("does not call the store for malformed ids", async () => {
    const { store, calls } = makeStore();
    const service = createTaskService(store);
    await service.edit("nope", { title: "x" });
    await service.complete("nope");
    await service.markIncomplete("nope");
    await service.remove("nope");
    expect(calls).toEqual([]);
  });

  it("leaves a not-owned task untouched", async () => {
    const foreign = task({ id: ID_FOREIGN, title: "Theirs" });
    const { store, tasks } = makeStore({ seed: [foreign] });
    const service = createTaskService(store);
    await service.edit(ID_FOREIGN, { title: "Mine now" });
    await service.remove(ID_FOREIGN);
    expect(tasks).toEqual([foreign]);
  });
});

describe("list (R5.7-R5.9)", () => {
  it("returns an empty list when the student has no tasks", async () => {
    const { store } = makeStore();
    expect(await createTaskService(store).list()).toEqual({ ok: true, value: [] });
  });

  it("returns only the student's tasks, sorted", async () => {
    const { store } = makeStore({
      seed: [
        task({ id: ID_A, completed: true }),
        task({ id: ID_B }),
        task({ id: ID_FOREIGN }),
      ],
    });
    const result = await createTaskService(store).list();
    expect(result.ok && result.value.map((t) => t.id)).toEqual([ID_B, ID_A]);
  });
});

describe("sortTasks", () => {
  it("puts incomplete tasks first, then earliest due date, undated last, then oldest", () => {
    const tasks = [
      task({ id: "a", completed: true, dueDate: "2026-01-01" }),
      task({ id: "b", dueDate: null, createdAt: "2026-01-02T00:00:00Z" }),
      task({ id: "c", dueDate: "2026-03-01" }),
      task({ id: "d", dueDate: "2026-02-01" }),
      task({ id: "e", dueDate: null, createdAt: "2026-01-01T00:00:00Z" }),
      task({ id: "f", dueDate: "2026-02-01", createdAt: "2025-12-01T00:00:00Z" }),
      task({ id: "g", completed: true, dueDate: null }),
    ];
    expect(sortTasks(tasks).map((t) => t.id)).toEqual(["f", "d", "c", "e", "b", "a", "g"]);
  });

  it("does not mutate its input", () => {
    const tasks = [task({ id: "b", dueDate: "2026-02-01" }), task({ id: "a", dueDate: "2026-01-01" })];
    const copy = [...tasks];
    sortTasks(tasks);
    expect(tasks).toEqual(copy);
  });
});

describe("store failures", () => {
  it("map to service_unavailable", async () => {
    const { store } = makeStore({ failWith: { code: "08006", message: "down" } });
    const service = createTaskService(store);
    const results = [
      await service.create({ title: "t" }),
      await service.edit(ID_A, { title: "t" }),
      await service.complete(ID_A),
      await service.markIncomplete(ID_A),
      await service.remove(ID_A),
      await service.list(),
    ];
    for (const result of results) {
      expect(result).toMatchObject({ ok: false, error: { code: "service_unavailable" } });
    }
  });

  it("maps a check violation to a validation error", async () => {
    const { store } = makeStore({ failWith: { code: "23514", message: "check" } });
    const service = createTaskService(store);
    expect(await service.create({ title: "t" })).toMatchObject({
      ok: false,
      error: { code: "validation" },
    });
    expect(await service.complete(ID_A)).toMatchObject({
      ok: false,
      error: { code: "validation" },
    });
  });
});
