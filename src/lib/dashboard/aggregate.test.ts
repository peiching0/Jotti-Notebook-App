import { describe, expect, it } from "vitest";
import fc from "fast-check";
import { assembleDashboard, progressPercent, type OwnedRows } from "./aggregate";
import {
  ALL_DONE_MESSAGES,
  FIRST_NOTE_MESSAGE,
  MOTIVATIONAL_MESSAGES,
} from "./messages";
import { DAILY_GOALS_LIMIT, RECENT_PAGES_LIMIT, UPCOMING_LIMIT } from "./types";

const ME = "me";
const NOW = new Date("2026-06-15T12:00:00.000Z");
const TODAY = "2026-06-15";
const DAY_MS = 86_400_000;

function emptyRows(): OwnedRows {
  return { profile: null, pages: [], subjects: [], tasks: [], events: [], goals: [], planItems: [] };
}

function run(rows: Partial<OwnedRows>, now: Date = NOW) {
  return assembleDashboard({ userId: ME, now, rows: { ...emptyRows(), ...rows } });
}

const dateAt = (offsetDays: number): string =>
  new Date(Date.UTC(2026, 5, 15) + offsetDays * DAY_MS).toISOString().slice(0, 10);
const iso = (ms: number): string => new Date(ms).toISOString();

const task = (
  id: string,
  dueDate: string | null,
  extra: Partial<OwnedRows["tasks"][number]> = {}
): OwnedRows["tasks"][number] => ({
  ownerId: ME,
  id,
  title: id,
  completed: false,
  dueDate,
  ...extra,
});
const event = (
  id: string,
  startTime: string,
  extra: Partial<OwnedRows["events"][number]> = {}
): OwnedRows["events"][number] => ({ ownerId: ME, id, title: id, startTime, ...extra });
const page = (
  id: string,
  lastEditedAt: string,
  extra: Partial<OwnedRows["pages"][number]> = {}
): OwnedRows["pages"][number] => ({ ownerId: ME, id, title: id, lastEditedAt, ...extra });
const goal = (
  id: string,
  extra: Partial<OwnedRows["goals"][number]> = {}
): OwnedRows["goals"][number] => ({
  ownerId: ME,
  id,
  title: id,
  progress: 10,
  completed: false,
  createdAt: iso(NOW.getTime()),
  ...extra,
});
const planItem = (
  id: string,
  scheduledDate: string,
  extra: Partial<OwnedRows["planItems"][number]> = {}
): OwnedRows["planItems"][number] => ({
  ownerId: ME,
  id,
  title: id,
  scheduledDate,
  completed: false,
  ...extra,
});

// ---------------------------------------------------------------------------
// Property 24
// ---------------------------------------------------------------------------

const owner = fc.constantFrom(ME, ME, "other-1", "other-2");
const title = fc.constantFrom("a", "A", "b", "B", "Essay", "essay", "");

interface Spec {
  owner: string;
  title: string;
  n: number;
  flag: boolean;
}
const spec = (minN: number, maxN: number): fc.Arbitrary<Spec> =>
  fc.record({ owner, title, n: fc.integer({ min: minN, max: maxN }), flag: fc.boolean() });

const corpus = fc.record({
  profile: fc.option(
    fc.record({ owner, name: fc.constantFrom("Ada", "  ", "", " Bo ") }),
    { nil: null }
  ),
  pages: fc.array(spec(0, 40), { maxLength: 14 }),
  subjects: fc.array(spec(0, 0), { maxLength: 8 }),
  tasks: fc.array(
    fc.record({
      owner,
      title,
      offset: fc.integer({ min: -3, max: 12 }),
      noDate: fc.boolean(),
      flag: fc.boolean(),
    }),
    { maxLength: 14 }
  ),
  events: fc.array(spec(-3 * DAY_MS, 12 * DAY_MS), { maxLength: 14 }),
  goals: fc.array(spec(0, 20), { maxLength: 8 }),
  plans: fc.array(
    fc.record({ owner, title, offset: fc.integer({ min: -1, max: 1 }), flag: fc.boolean() }),
    { maxLength: 8 }
  ),
});

type Corpus = typeof corpus extends fc.Arbitrary<infer T> ? T : never;

function buildRows(c: Corpus): OwnedRows {
  return {
    profile: c.profile ? { ownerId: c.profile.owner, displayName: c.profile.name } : null,
    // lastEditedAt: now minus a few seconds, with deliberate collisions
    pages: c.pages.map((s, i) => ({
      ownerId: s.owner,
      id: `p${i}`,
      title: s.title,
      lastEditedAt: iso(NOW.getTime() - s.n * 1000),
    })),
    subjects: c.subjects.map((s, i) => ({ ownerId: s.owner, id: `s${i}` })),
    tasks: c.tasks.map((t, i) => ({
      ownerId: t.owner,
      id: `t${i}`,
      title: t.title,
      completed: t.flag,
      dueDate: t.noDate ? null : dateAt(t.offset),
    })),
    events: c.events.map((s, i) => ({
      ownerId: s.owner,
      id: `e${i}`,
      title: s.title,
      startTime: iso(NOW.getTime() + s.n),
    })),
    goals: c.goals.map((s, i) => ({
      ownerId: s.owner,
      id: `g${i}`,
      title: s.title,
      progress: s.n * 5,
      completed: s.flag,
      createdAt: iso(NOW.getTime() - s.n * 60_000),
    })),
    planItems: c.plans.map((p, i) => ({
      ownerId: p.owner,
      id: `i${i}`,
      title: p.title,
      scheduledDate: dateAt(p.offset),
      completed: p.flag,
    })),
  };
}

const cmpText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

// Feature: student-digital-notebook, Property 24: Dashboard aggregates are owner-scoped and ordered
// Validates: Requirements 14.2, 14.4, 14.5, 14.9, 14.10
describe("Property 24: Dashboard aggregates are owner-scoped and ordered", () => {
  it("counts, orderings and isolation match an independent oracle", () => {
    fc.assert(
      fc.property(corpus, (c) => {
        const rows = buildRows(c);
        const before = JSON.stringify(rows);
        const out = assembleDashboard({ userId: ME, now: NOW, rows });
        expect(JSON.stringify(rows)).toBe(before); // never mutates input

        const mine = <T extends { ownerId: string }>(l: T[]) => l.filter((r) => r.ownerId === ME);
        const myPages = mine(rows.pages);
        const mySubjects = mine(rows.subjects);
        const myTasks = mine(rows.tasks);
        const myEvents = mine(rows.events);
        const myGoals = mine(rows.goals);
        const myPlans = mine(rows.planItems);

        expect(out.pageCount).toBe(myPages.length);
        expect(out.subjectCount).toBe(mySubjects.length);

        // recent pages (oracle)
        const recent = [...myPages]
          .sort(
            (a, b) =>
              Date.parse(b.lastEditedAt) - Date.parse(a.lastEditedAt) || cmpText(a.id, b.id)
          )
          .slice(0, RECENT_PAGES_LIMIT)
          .map((p) => p.id);
        expect(out.recentPages.map((p) => p.id)).toEqual(recent);

        // upcoming (oracle)
        const startOfToday = Date.UTC(2026, 5, 15);
        const candidates = [
          ...myTasks
            .filter((t) => t.dueDate !== null && Date.parse(`${t.dueDate}T00:00:00Z`) >= startOfToday)
            .map((t) => ({
              id: t.id,
              ms: Date.parse(`${t.dueDate}T00:00:00Z`),
              rank: 0,
              title: t.title,
            })),
          ...myEvents
            .filter((e) => Date.parse(e.startTime) >= NOW.getTime())
            .map((e) => ({ id: e.id, ms: Date.parse(e.startTime), rank: 1, title: e.title })),
        ].sort(
          (a, b) =>
            a.ms - b.ms ||
            a.rank - b.rank ||
            cmpText(a.title.toLowerCase(), b.title.toLowerCase()) ||
            cmpText(a.id, b.id)
        );
        expect(out.upcoming.map((u) => u.id)).toEqual(
          candidates.slice(0, UPCOMING_LIMIT).map((u) => u.id)
        );
        expect(out.upcoming.length).toBeLessThanOrEqual(UPCOMING_LIMIT);

        // nothing of another student appears anywhere
        const ownedIds = new Set(
          [...myPages, ...mySubjects, ...myTasks, ...myEvents, ...myGoals, ...myPlans].map(
            (r) => r.id
          )
        );
        const outputIds = [
          ...out.upcoming.map((u) => u.id),
          ...out.recentPages.map((p) => p.id),
          ...out.dailyGoals.map((g) => g.id),
          ...out.todayPlan.map((p) => p.id),
        ];
        for (const id of outputIds) expect(ownedIds.has(id)).toBe(true);

        // progress counts
        const done = (l: { completed: boolean }[]) => ({
          completed: l.filter((r) => r.completed).length,
          total: l.length,
        });
        expect(out.progress.tasks).toEqual(done(myTasks));
        expect(out.progress.goals).toEqual(done(myGoals));
        expect(out.progress.planItems).toEqual(done(myPlans));

        // R14.9
        const empty =
          myPages.length + mySubjects.length + myTasks.length + myEvents.length + myGoals.length ===
          0;
        expect(out.isEmpty).toBe(empty);
        if (empty) {
          expect(out.pageCount).toBe(0);
          expect(out.subjectCount).toBe(0);
          expect(out.upcoming).toEqual([]);
          expect(out.recentPages).toEqual([]);
          expect(out.dailyGoals).toEqual([]);
          expect(out.motivationalMessage).toBe(FIRST_NOTE_MESSAGE);
        } else {
          expect(out.motivationalMessage).not.toBe(FIRST_NOTE_MESSAGE);
        }
      }),
      { numRuns: 200 }
    );
  });
});

// ---------------------------------------------------------------------------
// Examples
// ---------------------------------------------------------------------------

describe("assembleDashboard examples", () => {
  it("uses the profile display name and falls back to Student", () => {
    expect(run({ profile: { ownerId: ME, displayName: "Ada" } }).displayName).toBe("Ada");
    expect(run({ profile: { ownerId: ME, displayName: "   " } }).displayName).toBe("Student");
    expect(run({ profile: null }).displayName).toBe("Student");
    expect(run({ profile: { ownerId: "other", displayName: "Eve" } }).displayName).toBe("Student");
  });

  it("includes a task due today and excludes one due yesterday", () => {
    const out = run({ tasks: [task("today", TODAY), task("yesterday", dateAt(-1))] });
    expect(out.today).toBe(TODAY);
    expect(out.upcoming.map((u) => u.id)).toEqual(["today"]);
    expect(out.upcoming[0]).toEqual({
      type: "task",
      id: "today",
      title: "today",
      when: TODAY,
      completed: false,
    });
  });

  it("ignores tasks without a due date or with an invalid one", () => {
    const out = run({ tasks: [task("none", null), task("bad", "2026-13-40"), task("ok", dateAt(1))] });
    expect(out.upcoming.map((u) => u.id)).toEqual(["ok"]);
  });

  it("includes an event at exactly now and excludes one 1 ms earlier", () => {
    const out = run({
      events: [
        event("exact", iso(NOW.getTime())),
        event("before", iso(NOW.getTime() - 1)),
        event("bad", "not a date"),
      ],
    });
    expect(out.upcoming.map((u) => u.id)).toEqual(["exact"]);
    expect(out.upcoming[0]).toMatchObject({ type: "event", when: iso(NOW.getTime()), completed: false });
  });

  it("merges tasks and events in ascending order, tasks first on ties, then title, then id", () => {
    const out = run({
      tasks: [task("t-b", dateAt(1), { title: "b" }), task("t-a", dateAt(1), { title: "A" })],
      events: [
        event("e-mid", iso(Date.UTC(2026, 5, 16, 0, 0, 0))), // same instant as the tasks
        event("e-late", iso(Date.UTC(2026, 5, 16, 8))),
        event("e-soon", iso(Date.UTC(2026, 5, 15, 13))),
      ],
    });
    expect(out.upcoming.map((u) => u.id)).toEqual(["e-soon", "t-a", "t-b", "e-mid", "e-late"]);
    const ties = run({ tasks: [task("2", dateAt(1), { title: "x" }), task("1", dateAt(1), { title: "x" })] });
    expect(ties.upcoming.map((u) => u.id)).toEqual(["1", "2"]);
  });

  it("carries completed tasks with completed = true", () => {
    const out = run({ tasks: [task("done", dateAt(2), { completed: true })] });
    expect(out.upcoming[0].completed).toBe(true);
  });

  it("caps upcoming after ordering", () => {
    const tasks = Array.from({ length: UPCOMING_LIMIT + 4 }, (_, i) => task(`t${i}`, dateAt(20 - i)));
    const out = run({ tasks });
    expect(out.upcoming).toHaveLength(UPCOMING_LIMIT);
    expect(out.upcoming[0].id).toBe(`t${UPCOMING_LIMIT + 3}`); // the earliest date
  });

  it("lists the five most recently edited pages, newest first, ties by id", () => {
    const pages = Array.from({ length: 7 }, (_, i) => page(`p${i}`, iso(NOW.getTime() - i * 1000)));
    pages.push(page("a-tie", iso(NOW.getTime() - 1000)));
    const out = run({ pages });
    expect(out.pageCount).toBe(8);
    expect(out.recentPages.map((p) => p.id)).toEqual(["p0", "a-tie", "p1", "p2", "p3"]);
  });

  it("drops other students' rows, including a shared page", () => {
    const out = run({
      pages: [page("mine", iso(NOW.getTime() - 5)), page("shared", iso(NOW.getTime()), { ownerId: "other" })],
      subjects: [{ ownerId: "other", id: "s" }],
      tasks: [task("t", dateAt(1), { ownerId: "other" })],
    });
    expect(out.pageCount).toBe(1);
    expect(out.subjectCount).toBe(0);
    expect(out.recentPages.map((p) => p.id)).toEqual(["mine"]);
    expect(out.upcoming).toEqual([]);
    expect(out.isEmpty).toBe(false);
  });

  it("lists only incomplete goals, newest first, capped", () => {
    const goals = [
      goal("old", { createdAt: iso(NOW.getTime() - 3000) }),
      goal("new", { createdAt: iso(NOW.getTime() - 1000), progress: 40 }),
      goal("finished", { completed: true, progress: 100 }),
      ...Array.from({ length: 6 }, (_, i) => goal(`x${i}`, { createdAt: iso(NOW.getTime() - 10_000 - i) })),
    ];
    const out = run({ goals });
    expect(out.dailyGoals).toHaveLength(DAILY_GOALS_LIMIT);
    expect(out.dailyGoals.map((g) => g.id).slice(0, 2)).toEqual(["new", "old"]);
    expect(out.dailyGoals[0]).toEqual({ id: "new", title: "new", progress: 40 });
    expect(out.dailyGoals.some((g) => g.id === "finished")).toBe(false);
  });

  it("lists today's plan items, incomplete first then by title", () => {
    const out = run({
      planItems: [
        planItem("c", TODAY, { title: "Alpha", completed: true }),
        planItem("b", TODAY, { title: "Zed" }),
        planItem("a", TODAY, { title: "Beta" }),
        planItem("tomorrow", dateAt(1)),
      ],
    });
    expect(out.todayPlan).toEqual([
      { id: "a", title: "Beta", completed: false },
      { id: "b", title: "Zed", completed: false },
      { id: "c", title: "Alpha", completed: true },
    ]);
  });

  it("computes progress counts and the overall percent", () => {
    const out = run({
      tasks: [task("t1", null, { completed: true }), task("t2", null)],
      goals: [goal("g1", { completed: true })],
      planItems: [planItem("i1", TODAY)],
    });
    expect(out.progress).toEqual({
      tasks: { completed: 1, total: 2 },
      goals: { completed: 1, total: 1 },
      planItems: { completed: 0, total: 1 },
      overallPercent: 50,
    });
    expect(run({ planItems: [planItem("i", TODAY)] }).progress.overallPercent).toBe(0);
    expect(run({}).progress.overallPercent).toBeNull();
  });

  it("does not count plan items toward isEmpty", () => {
    const out = run({ planItems: [planItem("i", TODAY)] });
    expect(out.isEmpty).toBe(true);
    expect(out.motivationalMessage).toBe(FIRST_NOTE_MESSAGE);
    expect(out.todayPlan).toHaveLength(1);
  });

  it("uses a motivational message when not empty and a congratulation at 100%", () => {
    const some = run({ pages: [page("p", iso(NOW.getTime()))] });
    expect(MOTIVATIONAL_MESSAGES).toContain(some.motivationalMessage);
    const done = run({ tasks: [task("t", null, { completed: true })] });
    expect(done.progress.overallPercent).toBe(100);
    expect(ALL_DONE_MESSAGES).toContain(done.motivationalMessage);
  });

  it("derives today from now in UTC", () => {
    expect(run({}, new Date("2026-01-01T00:00:00.000Z")).today).toBe("2026-01-01");
    expect(run({}, new Date("2025-12-31T23:59:59.999Z")).today).toBe("2025-12-31");
  });

  it("does not mutate its input", () => {
    const rows: OwnedRows = {
      ...emptyRows(),
      pages: [page("b", iso(1000)), page("a", iso(2000))],
      tasks: [task("t2", dateAt(2)), task("t1", dateAt(1))],
      goals: [goal("g2", { createdAt: iso(1) }), goal("g1", { createdAt: iso(2) })],
    };
    const copy = structuredClone(rows);
    assembleDashboard({ userId: ME, now: NOW, rows });
    expect(rows).toEqual(copy);
  });
});

describe("progressPercent", () => {
  it("rounds and handles edge cases", () => {
    expect(progressPercent(0, 0)).toBeNull();
    expect(progressPercent(5, 0)).toBeNull();
    expect(progressPercent(0, 4)).toBe(0);
    expect(progressPercent(1, 3)).toBe(33);
    expect(progressPercent(2, 3)).toBe(67);
    expect(progressPercent(4, 4)).toBe(100);
  });
});
