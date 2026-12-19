import { describe, expect, it, vi } from "vitest";
import fc from "fast-check";
import type {
  AssignmentDeadline,
  CalendarDay,
  DateRange,
  ExamCountdown,
  StudyPlanItem,
} from "@/lib/planner/types";
import {
  createPlannerService,
  type CountdownRecord,
  type PlanItemChanges,
  type PlanItemRecord,
  type PlannerDeps,
  type PlannerStore,
  type StoreError,
  type SubjectRef,
} from "./service";

// ---------------------------------------------------------------------------
// Faithful fake pure dependencies (the real modules are not imported here)
// ---------------------------------------------------------------------------

const DAY_MS = 86_400_000;
const toDay = (d: string) => Date.UTC(+d.slice(0, 4), +d.slice(5, 7) - 1, +d.slice(8, 10)) / DAY_MS;
const fromDay = (n: number) => new Date(n * DAY_MS).toISOString().slice(0, 10);

function isPlainDate(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  return fromDay(toDay(value)) === value;
}

const PRIORITY_RANK = { High: 0, Medium: 1, Low: 2 } as const;
const rank = (p: StudyPlanItem["priority"]) => (p === null ? 3 : PRIORITY_RANK[p]);
const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

function sortPlanItems(items: readonly StudyPlanItem[]): StudyPlanItem[] {
  return [...items].sort(
    (a, b) =>
      cmp(a.scheduledDate, b.scheduledDate) ||
      rank(a.priority) - rank(b.priority) ||
      Number(a.completed) - Number(b.completed) ||
      cmp(a.title.toLowerCase(), b.title.toLowerCase()) ||
      cmp(a.id, b.id)
  );
}

const within = (date: string, r: DateRange) => date >= r.from && date <= r.to;
const itemsInRange = (items: readonly StudyPlanItem[], r: DateRange) =>
  sortPlanItems(items.filter((i) => within(i.scheduledDate, r)));

const dayRange = (date: string): DateRange => ({ from: date, to: date });
function weekRange(date: string): DateRange {
  const weekday = (toDay(date) + 4) % 7; // 0 = Sunday
  const monday = toDay(date) - ((weekday + 6) % 7);
  return { from: fromDay(monday), to: fromDay(monday + 6) };
}
function monthRange(date: string): DateRange {
  const year = +date.slice(0, 4);
  const month = +date.slice(5, 7);
  const last = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return { from: `${date.slice(0, 8)}01`, to: `${date.slice(0, 8)}${String(last).padStart(2, "0")}` };
}

function withDaysRemaining(
  countdowns: readonly { id: string; label: string; examDate: string }[],
  today: string
): ExamCountdown[] {
  return countdowns
    .map((c) => ({ ...c, daysRemaining: toDay(c.examDate) - toDay(today) }))
    .sort((a, b) => cmp(a.examDate, b.examDate) || cmp(a.label, b.label) || cmp(a.id, b.id));
}

function buildCalendar(input: {
  range: DateRange;
  items: readonly StudyPlanItem[];
  deadlines: readonly AssignmentDeadline[];
  countdowns: readonly ExamCountdown[];
}): CalendarDay[] {
  const days: CalendarDay[] = [];
  for (let n = toDay(input.range.from); n <= toDay(input.range.to); n++) {
    const date = fromDay(n);
    days.push({
      date,
      items: sortPlanItems(input.items.filter((i) => i.scheduledDate === date)),
      deadlines: input.deadlines.filter((d) => d.dueDate === date),
      countdowns: input.countdowns.filter((c) => c.examDate === date),
    });
  }
  return days;
}

const SERVER_TODAY = "2027-03-10";

function makeDeps(): PlannerDeps {
  return {
    today: () => SERVER_TODAY,
    isPlainDate,
    daysBetween: (from, to) => toDay(to) - toDay(from),
    dayRange,
    weekRange,
    monthRange,
    isFutureExamDate: (examDate, today) => isPlainDate(examDate) && isPlainDate(today) && examDate > today,
    sortPlanItems,
    itemsInRange,
    dailyView: (items, date) => itemsInRange(items, dayRange(date)),
    weeklyView: (items, date) => itemsInRange(items, weekRange(date)),
    progressCounts: (items) => ({
      completed: items.filter((i) => i.completed).length,
      total: items.length,
    }),
    buildCalendar,
    withDaysRemaining,
  };
}

// ---------------------------------------------------------------------------
// In-memory fake store
// ---------------------------------------------------------------------------

const ME = "11111111-1111-4111-8111-111111111111";
const SUBJECT = "22222222-2222-4222-8222-222222222222";
const FOREIGN_SUBJECT = "33333333-3333-4333-8333-333333333333";
const MISSING = "44444444-4444-4444-8444-444444444444";
const FOREIGN_ITEM = "55555555-5555-4555-8555-555555555555";
const FOREIGN_COUNTDOWN = "66666666-6666-4666-8666-666666666666";

interface Harness {
  store: PlannerStore;
  items: Map<string, PlanItemRecord & { owner: string }>;
  countdowns: Map<string, CountdownRecord & { owner: string }>;
  deadlines: AssignmentDeadline[];
  subjects: SubjectRef[];
  calls: { count: number };
  failWith: { error: StoreError | null };
}

function makeHarness(): Harness {
  const items = new Map<string, PlanItemRecord & { owner: string }>();
  const countdowns = new Map<string, CountdownRecord & { owner: string }>();
  const deadlines: AssignmentDeadline[] = [];
  const subjects: SubjectRef[] = [{ id: SUBJECT, name: "Biology", color: "#A5D8FF" }];
  const calls = { count: 0 };
  const failWith: { error: StoreError | null } = { error: null };
  let seq = 0;
  const nextId = () => `00000000-0000-4000-8000-${String(++seq).padStart(12, "0")}`;

  items.set(FOREIGN_ITEM, {
    id: FOREIGN_ITEM,
    title: "Not mine",
    scheduledDate: "2027-03-10",
    priority: null,
    completed: false,
    subjectId: null,
    owner: "someone-else",
  });
  countdowns.set(FOREIGN_COUNTDOWN, {
    id: FOREIGN_COUNTDOWN,
    label: "Not mine",
    examDate: "2027-05-01",
    owner: "someone-else",
  });

  const mine = <T extends { owner: string }>(rows: Iterable<T>) =>
    [...rows].filter((r) => r.owner === ME);
  const strip = ({ owner: _owner, ...rest }: PlanItemRecord & { owner: string }): PlanItemRecord =>
    rest;
  const subjectOwned = (id: string | null) => id === null || subjects.some((s) => s.id === id);
  const fkError: StoreError = { code: "23503", message: "fk" };
  const track = () => {
    calls.count++;
    return failWith.error;
  };

  const store: PlannerStore = {
    async insertItem(values) {
      const failure = track();
      if (failure) return { item: null, error: failure };
      if (!subjectOwned(values.subjectId)) return { item: null, error: fkError };
      const row = { id: nextId(), completed: false, owner: ME, ...values };
      items.set(row.id, row);
      return { item: strip(row), error: null };
    },
    async updateItem(id, changes: PlanItemChanges) {
      const failure = track();
      if (failure) return { item: null, error: failure };
      const row = items.get(id);
      if (!row || row.owner !== ME) return { item: null, error: null };
      if (changes.subjectId !== undefined && !subjectOwned(changes.subjectId)) {
        return { item: null, error: fkError };
      }
      Object.assign(row, changes);
      return { item: strip(row), error: null };
    },
    async removeItem(id) {
      const failure = track();
      if (failure) return { deleted: false, error: failure };
      const row = items.get(id);
      if (!row || row.owner !== ME) return { deleted: false, error: null };
      items.delete(id);
      return { deleted: true, error: null };
    },
    async listItems(range) {
      const failure = track();
      if (failure) return { data: null, error: failure };
      const rows = mine(items.values()).filter((r) => !range || within(r.scheduledDate, range));
      return { data: rows.map(strip), error: null };
    },
    async listSubjects(ids) {
      const failure = track();
      if (failure) return { data: null, error: failure };
      return { data: subjects.filter((s) => ids.includes(s.id)), error: null };
    },
    async listDeadlines(range) {
      const failure = track();
      if (failure) return { data: null, error: failure };
      return { data: deadlines.filter((d) => within(d.dueDate, range)), error: null };
    },
    async insertCountdown(values) {
      const failure = track();
      if (failure) return { countdown: null, error: failure };
      const row = { id: nextId(), owner: ME, ...values };
      countdowns.set(row.id, row);
      return { countdown: { id: row.id, label: row.label, examDate: row.examDate }, error: null };
    },
    async removeCountdown(id) {
      const failure = track();
      if (failure) return { deleted: false, error: failure };
      const row = countdowns.get(id);
      if (!row || row.owner !== ME) return { deleted: false, error: null };
      countdowns.delete(id);
      return { deleted: true, error: null };
    },
    async listCountdowns(range) {
      const failure = track();
      if (failure) return { data: null, error: failure };
      const rows = mine(countdowns.values()).filter((r) => !range || within(r.examDate, range));
      return {
        data: rows.map(({ id, label, examDate }) => ({ id, label, examDate })),
        error: null,
      };
    },
  };

  return { store, items, countdowns, deadlines, subjects, calls, failWith };
}

function setup() {
  const h = makeHarness();
  return { h, service: createPlannerService(h.store, makeDeps()) };
}

const UNAVAILABLE = { ok: false, error: { code: "service_unavailable" } };

// ---------------------------------------------------------------------------
// createItem
// ---------------------------------------------------------------------------

describe("createItem", () => {
  it("stores a trimmed title and returns the item (R19.1)", async () => {
    const { service } = setup();
    const result = await service.createItem({ title: "  Read ch. 4  ", scheduledDate: "2027-03-12" });
    expect(result).toMatchObject({
      ok: true,
      value: { title: "Read ch. 4", scheduledDate: "2027-03-12", priority: null, completed: false },
    });
  });

  it("resolves the subject name and color (R19.1)", async () => {
    const { service } = setup();
    const result = await service.createItem({
      title: "Flashcards",
      scheduledDate: "2027-03-12",
      subjectId: SUBJECT,
    });
    expect(result).toMatchObject({
      ok: true,
      value: { subjectId: SUBJECT, subjectName: "Biology", subjectColor: "#A5D8FF" },
    });
  });

  it.each([
    ["one character", "a", true],
    ["200 characters", "a".repeat(200), true],
    ["201 characters", "a".repeat(201), false],
    ["empty", "", false],
    ["whitespace only", "   \t ", false],
    ["200 plus padding", `  ${"a".repeat(200)}  `, true],
  ])("title boundary: %s", async (_name, title, accepted) => {
    const { h, service } = setup();
    const result = await service.createItem({ title, scheduledDate: "2027-03-12" });
    expect(result.ok).toBe(accepted);
    if (!result.ok) {
      expect(result.error).toMatchObject({ code: "validation", field: "title" });
      expect(h.calls.count).toBe(0);
    }
  });

  it.each(["2027-02-29", "2027-13-01", "27-03-12", "2027-3-12", "", "tomorrow", "2027-03-12T00:00"])(
    "rejects the invalid date %j without touching the store (R19.2)",
    async (scheduledDate) => {
      const { h, service } = setup();
      const result = await service.createItem({ title: "Read", scheduledDate });
      expect(result).toMatchObject({ ok: false, error: { code: "validation", field: "scheduledDate" } });
      expect(h.calls.count).toBe(0);
      expect(h.items.size).toBe(1);
    }
  );

  it("accepts 2028-02-29 (leap day)", async () => {
    const { service } = setup();
    expect(await service.createItem({ title: "Read", scheduledDate: "2028-02-29" })).toMatchObject({
      ok: true,
    });
  });

  it("accepts a priority only if it is Low, Medium or High (R19.4, R19.5)", async () => {
    await fc.assert(
      fc.asyncProperty(fc.oneof(fc.constantFrom("Low", "Medium", "High", "low", "HIGH", "Urgent", " High"), fc.string()), async (priority) => {
        const { h, service } = setup();
        const result = await service.createItem({ title: "Read", scheduledDate: "2027-03-12", priority });
        const valid = priority === "" || ["Low", "Medium", "High"].includes(priority);
        expect(result.ok).toBe(valid);
        if (!result.ok) {
          expect(result.error.field).toBe("priority");
          expect(result.error.message).toContain("Low, Medium or High");
          expect(h.calls.count).toBe(0);
        } else {
          expect(result.value.priority).toBe(priority === "" ? null : priority);
        }
      }),
      { numRuns: 60 }
    );
  });

  it("treats null, undefined and empty priority/subject as none", async () => {
    const { service } = setup();
    for (const none of [null, undefined, ""]) {
      const result = await service.createItem({
        title: "Read",
        scheduledDate: "2027-03-12",
        priority: none,
        subjectId: none,
      });
      expect(result).toMatchObject({ ok: true, value: { priority: null, subjectId: null } });
    }
  });

  it("rejects a malformed subject id before the store (field subjectId)", async () => {
    const { h, service } = setup();
    const result = await service.createItem({
      title: "Read",
      scheduledDate: "2027-03-12",
      subjectId: "not-a-uuid",
    });
    expect(result).toMatchObject({ ok: false, error: { code: "validation", field: "subjectId" } });
    expect(h.calls.count).toBe(0);
  });

  it.each([FOREIGN_SUBJECT, MISSING])(
    "a subject that is not accessible (%s) creates nothing (R19.3)",
    async (subjectId) => {
      const { h, service } = setup();
      const before = h.items.size;
      const result = await service.createItem({ title: "Read", scheduledDate: "2027-03-12", subjectId });
      expect(result).toEqual({
        ok: false,
        error: { code: "not_authorized", message: "That subject is not accessible.", field: "subjectId" },
      });
      expect(h.items.size).toBe(before);
    }
  );

  it("maps a store failure to service_unavailable", async () => {
    const { h, service } = setup();
    h.failWith.error = { code: "08006", message: "down" };
    expect(await service.createItem({ title: "Read", scheduledDate: "2027-03-12" })).toMatchObject(
      UNAVAILABLE
    );
  });

  it("maps a check violation to validation", async () => {
    const { h, service } = setup();
    h.failWith.error = { code: "23514", message: "check" };
    expect(await service.createItem({ title: "Read", scheduledDate: "2027-03-12" })).toMatchObject({
      ok: false,
      error: { code: "validation" },
    });
  });
});

// ---------------------------------------------------------------------------
// editItem / setCompleted / deleteItem
// ---------------------------------------------------------------------------

async function seed(service: ReturnType<typeof setup>["service"]) {
  const created = await service.createItem({
    title: "Original",
    scheduledDate: "2027-03-12",
    priority: "Low",
    subjectId: SUBJECT,
  });
  if (!created.ok) throw new Error("seed failed");
  return created.value;
}

describe("editItem", () => {
  it("changes only the provided fields", async () => {
    const { service } = setup();
    const item = await seed(service);
    const result = await service.editItem(item.id, { title: "  Renamed " });
    expect(result).toMatchObject({
      ok: true,
      value: { title: "Renamed", scheduledDate: "2027-03-12", priority: "Low", subjectId: SUBJECT },
    });
  });

  it("clears priority and subject with null or empty string", async () => {
    const { service } = setup();
    const item = await seed(service);
    const result = await service.editItem(item.id, { priority: "", subjectId: null });
    expect(result).toMatchObject({
      ok: true,
      value: { priority: null, subjectId: null, subjectName: null, subjectColor: null },
    });
  });

  it("rejects invalid fields and leaves the item unchanged without calling the store (R19.2, R19.5)", async () => {
    const patches = [
      { title: "" },
      { title: "a".repeat(201) },
      { scheduledDate: "2027-02-29" },
      { priority: "Urgent" },
      { subjectId: "nope" },
      { completed: "yes" as unknown as boolean },
    ];
    for (const patch of patches) {
      const { h, service } = setup();
      const item = await seed(service);
      const calls = h.calls.count;
      const result = await service.editItem(item.id, patch);
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.error.code).toBe("validation");
      expect(h.calls.count).toBe(calls);
      expect(h.items.get(item.id)).toMatchObject({ title: "Original", priority: "Low" });
    }
  });

  it("rejects an empty patch", async () => {
    const { h, service } = setup();
    const item = await seed(service);
    const calls = h.calls.count;
    expect(await service.editItem(item.id, {})).toMatchObject({
      ok: false,
      error: { code: "validation" },
    });
    expect(h.calls.count).toBe(calls);
  });

  it("an inaccessible subject leaves the item unchanged (R19.3)", async () => {
    const { h, service } = setup();
    const item = await seed(service);
    const result = await service.editItem(item.id, { subjectId: FOREIGN_SUBJECT });
    expect(result).toMatchObject({
      ok: false,
      error: { code: "not_authorized", field: "subjectId" },
    });
    expect(h.items.get(item.id)?.subjectId).toBe(SUBJECT);
  });

  it("reports the same not-accessible error for missing, foreign and malformed ids (R19.11)", async () => {
    const { service } = setup();
    const results = await Promise.all(
      [MISSING, FOREIGN_ITEM, "not-a-uuid", ""].map((id) => service.editItem(id, { title: "Hi" }))
    );
    for (const result of results) expect(result).toEqual(results[0]);
    expect(results[0]).toEqual({
      ok: false,
      error: { code: "not_authorized", message: "That plan item is not accessible.", field: undefined },
    });
  });
});

describe("setCompleted", () => {
  it("toggles completion (R19.5)", async () => {
    const { service } = setup();
    const item = await seed(service);
    expect(await service.setCompleted(item.id, true)).toMatchObject({ ok: true, value: { completed: true } });
    expect(await service.setCompleted(item.id, false)).toMatchObject({ ok: true, value: { completed: false } });
  });

  it("is not accessible for a foreign item", async () => {
    const { h, service } = setup();
    expect(await service.setCompleted(FOREIGN_ITEM, true)).toMatchObject({
      ok: false,
      error: { code: "not_authorized" },
    });
    expect(h.items.get(FOREIGN_ITEM)?.completed).toBe(false);
  });
});

describe("deleteItem", () => {
  it("deletes an owned item", async () => {
    const { h, service } = setup();
    const item = await seed(service);
    expect(await service.deleteItem(item.id)).toEqual({ ok: true, value: null });
    expect(h.items.has(item.id)).toBe(false);
  });

  it("reports the same error for missing, foreign and malformed ids (R19.11)", async () => {
    const { h, service } = setup();
    const results = await Promise.all([MISSING, FOREIGN_ITEM, "x"].map((id) => service.deleteItem(id)));
    for (const result of results) expect(result).toEqual(results[0]);
    expect(results[0]).toMatchObject({ ok: false, error: { code: "not_authorized" } });
    expect(h.items.has(FOREIGN_ITEM)).toBe(true);
  });

  it("maps a store failure to service_unavailable", async () => {
    const { h, service } = setup();
    h.failWith.error = { message: "down" };
    expect(await service.deleteItem(MISSING)).toMatchObject(UNAVAILABLE);
  });
});

// ---------------------------------------------------------------------------
// Views
// ---------------------------------------------------------------------------

async function add(
  service: ReturnType<typeof setup>["service"],
  title: string,
  scheduledDate: string,
  extra: { priority?: string; subjectId?: string } = {}
) {
  const result = await service.createItem({ title, scheduledDate, ...extra });
  if (!result.ok) throw new Error(`could not add ${title}`);
  return result.value;
}

describe("listItems", () => {
  it("is empty when the student has none (R19.12)", async () => {
    const { h, service } = setup();
    h.items.clear();
    expect(await service.listItems()).toEqual({ ok: true, value: [] });
  });

  it("limits to the range and never includes other students' items", async () => {
    const { service } = setup();
    await add(service, "in", "2027-03-10");
    await add(service, "out", "2027-04-10");
    const result = await service.listItems({ from: "2027-03-01", to: "2027-03-31" });
    expect(result.ok && result.value.map((i) => i.title)).toEqual(["in"]);
    const all = await service.listItems();
    expect(all.ok && all.value.map((i) => i.title)).toEqual(["in", "out"]);
  });

  it("sorts by date, then priority, then title", async () => {
    const { service } = setup();
    await add(service, "b", "2027-03-11");
    await add(service, "a", "2027-03-11");
    await add(service, "z", "2027-03-11", { priority: "High" });
    await add(service, "early", "2027-03-01");
    const result = await service.listItems();
    expect(result.ok && result.value.map((i) => i.title)).toEqual(["early", "z", "a", "b"]);
  });

  it("rejects an inverted or malformed range", async () => {
    const { service } = setup();
    expect(await service.listItems({ from: "2027-04-01", to: "2027-03-01" })).toMatchObject({
      ok: false,
      error: { code: "validation" },
    });
    expect(await service.listItems({ from: "2027-02-30", to: "2027-03-01" })).toMatchObject({
      ok: false,
      error: { code: "validation" },
    });
  });

  it("maps a store failure to service_unavailable", async () => {
    const { h, service } = setup();
    h.failWith.error = { message: "down" };
    expect(await service.listItems()).toMatchObject(UNAVAILABLE);
  });
});

describe("dayView and weekView", () => {
  // 2027-03-10 is a Wednesday; its week is Mon 2027-03-08 .. Sun 2027-03-14.
  async function populate() {
    const ctx = setup();
    ctx.h.items.clear();
    const a = await add(ctx.service, "wed", "2027-03-10");
    await add(ctx.service, "mon", "2027-03-08");
    await add(ctx.service, "sun", "2027-03-14");
    await add(ctx.service, "prev sun", "2027-03-07");
    await add(ctx.service, "next mon", "2027-03-15");
    await ctx.service.setCompleted(a.id, true);
    return ctx;
  }

  it("dayView returns exactly that day's items with progress (R19.6, R19.10)", async () => {
    const { service } = await populate();
    const result = await service.dayView("2027-03-10");
    expect(result).toMatchObject({
      ok: true,
      value: { date: "2027-03-10", range: { from: "2027-03-10", to: "2027-03-10" } },
    });
    if (!result.ok) return;
    expect(result.value.items.map((i) => i.title)).toEqual(["wed"]);
    expect(result.value.progress).toEqual({ completed: 1, total: 1 });
  });

  it("weekView returns the Monday-Sunday items with progress (R19.6, R19.10)", async () => {
    const { service } = await populate();
    const result = await service.weekView("2027-03-10");
    if (!result.ok) throw new Error("expected ok");
    expect(result.value.range).toEqual({ from: "2027-03-08", to: "2027-03-14" });
    expect(result.value.items.map((i) => i.title)).toEqual(["mon", "wed", "sun"]);
    expect(result.value.progress).toEqual({ completed: 1, total: 3 });
  });

  it("weekView gives the same week for every day of it", async () => {
    const { service } = await populate();
    for (const date of ["2027-03-08", "2027-03-12", "2027-03-14"]) {
      const result = await service.weekView(date);
      expect(result.ok && result.value.range).toEqual({ from: "2027-03-08", to: "2027-03-14" });
    }
  });

  it("returns empty items and 0 of 0 progress when nothing is planned (R19.12)", async () => {
    const { service } = await populate();
    const result = await service.dayView("2027-06-01");
    expect(result).toMatchObject({ ok: true, value: { items: [], progress: { completed: 0, total: 0 } } });
  });

  it("rejects an invalid date with field date", async () => {
    const { h, service } = setup();
    for (const date of ["2027-02-29", "", "x"]) {
      expect(await service.dayView(date)).toMatchObject({ ok: false, error: { code: "validation", field: "date" } });
      expect(await service.weekView(date)).toMatchObject({ ok: false, error: { code: "validation", field: "date" } });
      expect(await service.calendarView(date)).toMatchObject({ ok: false, error: { code: "validation", field: "date" } });
    }
    expect(h.calls.count).toBe(0);
  });

  it("progress counts match the returned items (property)", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(fc.record({ day: fc.integer({ min: 1, max: 28 }), done: fc.boolean() }), { maxLength: 12 }),
        async (specs) => {
          const { h, service } = setup();
          h.items.clear();
          for (const [index, spec] of specs.entries()) {
            const item = await add(service, `t${index}`, `2027-03-${String(spec.day).padStart(2, "0")}`);
            if (spec.done) await service.setCompleted(item.id, true);
          }
          const result = await service.weekView("2027-03-10");
          if (!result.ok) throw new Error("expected ok");
          const inWeek = specs.filter((s) => s.day >= 8 && s.day <= 14);
          expect(result.value.items).toHaveLength(inWeek.length);
          expect(result.value.progress).toEqual({
            completed: inWeek.filter((s) => s.done).length,
            total: inWeek.length,
          });
        }
      ),
      { numRuns: 25 }
    );
  });
});

describe("calendarView", () => {
  it("positions items, deadlines and countdowns on their dates (R19.9)", async () => {
    const { h, service } = setup();
    h.items.clear();
    await add(service, "study", "2027-03-15", { subjectId: SUBJECT });
    await add(service, "april", "2027-04-02");
    h.deadlines.push(
      { id: "d1", title: "Essay", dueDate: "2027-03-20", priority: "High", completed: false },
      { id: "d2", title: "April essay", dueDate: "2027-04-20", priority: null, completed: false }
    );
    await service.createCountdown({ label: "Exam", examDate: "2027-03-25" });
    await service.createCountdown({ label: "Later exam", examDate: "2027-05-25" });

    const result = await service.calendarView("2027-03-10");
    if (!result.ok) throw new Error("expected ok");
    expect(result.value.range).toEqual({ from: "2027-03-01", to: "2027-03-31" });
    expect(result.value.days).toHaveLength(31);
    const byDate = new Map(result.value.days.map((d) => [d.date, d]));
    expect(byDate.get("2027-03-15")?.items.map((i) => i.title)).toEqual(["study"]);
    expect(byDate.get("2027-03-15")?.items[0].subjectName).toBe("Biology");
    expect(byDate.get("2027-03-20")?.deadlines.map((d) => d.title)).toEqual(["Essay"]);
    expect(byDate.get("2027-03-25")?.countdowns).toMatchObject([{ label: "Exam", daysRemaining: 15 }]);
    const total = result.value.days.reduce(
      (n, d) => n + d.items.length + d.deadlines.length + d.countdowns.length,
      0
    );
    expect(total).toBe(3);
  });

  it("maps a store failure to service_unavailable", async () => {
    const { h, service } = setup();
    h.failWith.error = { message: "down" };
    expect(await service.calendarView("2027-03-10")).toMatchObject(UNAVAILABLE);
  });
});

// ---------------------------------------------------------------------------
// Countdowns
// ---------------------------------------------------------------------------

describe("createCountdown", () => {
  it("accepts a date one day after today with daysRemaining 1 (R19.7)", async () => {
    const { service } = setup();
    const result = await service.createCountdown({ label: "  Biology exam ", examDate: "2027-03-11" });
    expect(result).toMatchObject({
      ok: true,
      value: { label: "Biology exam", examDate: "2027-03-11", daysRemaining: 1 },
    });
  });

  it("rejects today and the past, creating nothing (R19.8)", async () => {
    for (const examDate of [SERVER_TODAY, "2027-03-09", "2020-01-01"]) {
      const { h, service } = setup();
      const before = h.countdowns.size;
      const result = await service.createCountdown({ label: "Exam", examDate });
      expect(result).toEqual({
        ok: false,
        error: { code: "validation", message: "The exam date must be in the future.", field: "examDate" },
      });
      expect(h.countdowns.size).toBe(before);
    }
  });

  it("validates the label and the date shape before the store", async () => {
    const { h, service } = setup();
    expect(await service.createCountdown({ label: "  ", examDate: "2027-05-01" })).toMatchObject({
      ok: false,
      error: { code: "validation", field: "label" },
    });
    expect(await service.createCountdown({ label: "a".repeat(201), examDate: "2027-05-01" })).toMatchObject({
      ok: false,
      error: { field: "label" },
    });
    expect(await service.createCountdown({ label: "Exam", examDate: "2027-02-29" })).toMatchObject({
      ok: false,
      error: { code: "validation", field: "examDate" },
    });
    expect(h.calls.count).toBe(0);
    const max = await service.createCountdown({ label: "a".repeat(200), examDate: "2027-05-01" });
    expect(max.ok).toBe(true);
  });

  it("honours the client's date only within one day of the server's (R19.7)", async () => {
    // Client is a day behind (e.g. UTC-8 late evening): 2027-03-09. Exam 2027-03-10 is future for them.
    const behind = await setup().service.createCountdown({
      label: "Exam",
      examDate: "2027-03-10",
      today: "2027-03-09",
    });
    expect(behind).toMatchObject({ ok: true, value: { daysRemaining: 1 } });

    // Client is a day ahead: 2027-03-11. Exam 2027-03-11 is today for them -> rejected.
    const ahead = await setup().service.createCountdown({
      label: "Exam",
      examDate: "2027-03-11",
      today: "2027-03-11",
    });
    expect(ahead).toMatchObject({ ok: false, error: { field: "examDate" } });

    // A client date two days away is ignored: the server date applies.
    const far = await setup().service.createCountdown({
      label: "Exam",
      examDate: "2027-03-09",
      today: "2027-03-08",
    });
    expect(far).toMatchObject({ ok: false, error: { field: "examDate" } });
    const farFuture = await setup().service.createCountdown({
      label: "Exam",
      examDate: "2027-03-11",
      today: "2027-03-13",
    });
    expect(farFuture).toMatchObject({ ok: true, value: { daysRemaining: 1 } });
  });

  it("ignores a malformed client date", async () => {
    const { service } = setup();
    const result = await service.createCountdown({ label: "Exam", examDate: "2027-03-11", today: "garbage" });
    expect(result).toMatchObject({ ok: true, value: { daysRemaining: 1 } });
  });

  it("maps a store failure to service_unavailable", async () => {
    const { h, service } = setup();
    h.failWith.error = { message: "down" };
    expect(await service.createCountdown({ label: "Exam", examDate: "2027-05-01" })).toMatchObject(UNAVAILABLE);
  });
});

describe("deleteCountdown", () => {
  it("deletes an owned countdown", async () => {
    const { h, service } = setup();
    const created = await service.createCountdown({ label: "Exam", examDate: "2027-05-01" });
    if (!created.ok) throw new Error("expected ok");
    expect(await service.deleteCountdown(created.value.id)).toEqual({ ok: true, value: null });
    expect(h.countdowns.has(created.value.id)).toBe(false);
  });

  it("reports the same error for missing, foreign and malformed ids (R19.11)", async () => {
    const { h, service } = setup();
    const results = await Promise.all(
      [MISSING, FOREIGN_COUNTDOWN, "bad"].map((id) => service.deleteCountdown(id))
    );
    for (const result of results) expect(result).toEqual(results[0]);
    expect(results[0]).toEqual({
      ok: false,
      error: { code: "not_authorized", message: "That countdown is not accessible.", field: undefined },
    });
    expect(h.countdowns.has(FOREIGN_COUNTDOWN)).toBe(true);
  });
});

describe("listCountdowns", () => {
  it("is empty when there are none (R19.12)", async () => {
    const { h, service } = setup();
    h.countdowns.clear();
    expect(await service.listCountdowns()).toEqual({ ok: true, value: [] });
  });

  it("sorts by exam date and computes daysRemaining from the supplied local date", async () => {
    const { service } = setup();
    await service.createCountdown({ label: "Later", examDate: "2027-06-01" });
    await service.createCountdown({ label: "Sooner", examDate: "2027-03-12" });
    const result = await service.listCountdowns("2027-03-09");
    if (!result.ok) throw new Error("expected ok");
    expect(result.value.map((c) => [c.label, c.daysRemaining])).toEqual([
      ["Sooner", 3],
      ["Later", 84],
    ]);
    const server = await service.listCountdowns();
    expect(server.ok && server.value[0].daysRemaining).toBe(2);
  });

  it("reports 0 for an exam today and negative for a past exam", async () => {
    const { h, service } = setup();
    h.countdowns.set("77777777-7777-4777-8777-777777777777", {
      id: "77777777-7777-4777-8777-777777777777",
      label: "Today",
      examDate: SERVER_TODAY,
      owner: ME,
    });
    h.countdowns.set("88888888-8888-4888-8888-888888888888", {
      id: "88888888-8888-4888-8888-888888888888",
      label: "Past",
      examDate: "2027-03-01",
      owner: ME,
    });
    const result = await service.listCountdowns();
    expect(result.ok && result.value.map((c) => c.daysRemaining)).toEqual([-9, 0]);
  });

  it("maps a store failure to service_unavailable", async () => {
    const { h, service } = setup();
    h.failWith.error = { message: "down" };
    expect(await service.listCountdowns()).toMatchObject(UNAVAILABLE);
  });
});

describe("store is not called for validation failures", () => {
  it("spies confirm zero calls", async () => {
    const h = makeHarness();
    const spy = vi.spyOn(h.store, "insertItem");
    const service = createPlannerService(h.store, makeDeps());
    await service.createItem({ title: "", scheduledDate: "2027-03-12" });
    await service.createItem({ title: "x", scheduledDate: "2027-02-29" });
    await service.createItem({ title: "x", scheduledDate: "2027-03-12", priority: "Nope" });
    expect(spy).not.toHaveBeenCalled();
  });
});
