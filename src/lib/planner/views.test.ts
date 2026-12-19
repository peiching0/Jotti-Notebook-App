import { describe, it, expect } from "vitest";
import * as fc from "fast-check";
import { addDays, eachDate, isFutureExamDate } from "./dates";
import {
  buildCalendar,
  dailyView,
  itemsInRange,
  progressCounts,
  sortPlanItems,
  weeklyView,
  withDaysRemaining,
} from "./views";
import type {
  AssignmentDeadline,
  ExamCountdown,
  PlannerPriority,
  StudyPlanItem,
} from "./types";

const pad = (n: number) => String(n).padStart(2, "0");
const epochDay = (date: string) =>
  Date.UTC(Number(date.slice(0, 4)), Number(date.slice(5, 7)) - 1, Number(date.slice(8, 10))) /
  86_400_000;

/** Compact window 2027-01-01..2027-03-31 (90 days) so boundaries and duplicates are common. */
const WINDOW_START = "2027-01-01";
const compactDate = fc
  .integer({ min: 0, max: 89 })
  .map((n) => addDays(WINDOW_START, n));

const wideDate = fc
  .record({
    y: fc.integer({ min: 1990, max: 2100 }),
    m: fc.integer({ min: 1, max: 12 }),
    d: fc.integer({ min: 1, max: 31 }),
  })
  .map(({ y, m, d }) => {
    const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
    return `${y}-${pad(m)}-${pad(Math.min(d, last))}`;
  });

const priority = fc.constantFrom<PlannerPriority | null>("Low", "Medium", "High", null);

const planItem = fc.record({
  id: fc.uuid(),
  title: fc.string({ maxLength: 8 }),
  scheduledDate: compactDate,
  priority,
  completed: fc.boolean(),
  subjectId: fc.constant<string | null>(null),
  subjectName: fc.constant<string | null>(null),
  subjectColor: fc.constant<string | null>(null),
});
const planItems = fc.array(planItem, { maxLength: 40 });

const deadline = fc.record({
  id: fc.uuid(),
  title: fc.string({ maxLength: 8 }),
  dueDate: compactDate,
  priority,
  completed: fc.boolean(),
});
const deadlines = fc.array(deadline, { maxLength: 25 });

const countdown = fc.record({
  id: fc.uuid(),
  label: fc.string({ maxLength: 8 }),
  examDate: compactDate,
  daysRemaining: fc.integer({ min: -100, max: 100 }),
});
const countdowns = fc.array(countdown, { maxLength: 25 });

const makeItem = (over: Partial<StudyPlanItem> & { id: string }): StudyPlanItem => ({
  title: "t",
  scheduledDate: "2027-03-08",
  priority: null,
  completed: false,
  subjectId: null,
  subjectName: null,
  subjectColor: null,
  ...over,
});

/** Independent oracle for the Monday-Sunday week using epoch-day arithmetic. */
function oracleWeek(date: string): { lo: number; hi: number } {
  const n = epochDay(date);
  const dow = (((n + 3) % 7) + 7) % 7; // 0 = Monday (1970-01-01 was Thursday)
  return { lo: n - dow, hi: n - dow + 6 };
}

const ids = (xs: readonly { id: string }[]) => xs.map((x) => x.id);

// Feature: student-digital-notebook, Property 37: Study plan date-range view
// Validates: Requirements 19.6, 19.9
describe("Property 37: study plan date-range view", () => {
  it("dailyView returns exactly the items on that day, sorted, no duplicates", () => {
    fc.assert(
      fc.property(planItems, compactDate, (items, day) => {
        const view = dailyView(items, day);
        const expected = items.filter((i) => epochDay(i.scheduledDate) === epochDay(day));
        expect(view).toHaveLength(expected.length);
        expect(new Set(ids(view))).toEqual(new Set(ids(expected)));
        expect(new Set(ids(view)).size).toBe(view.length);
        expect(view).toEqual(sortPlanItems(expected));
      })
    );
  });

  it("weeklyView returns exactly the items in the Monday-Sunday week, sorted, no duplicates", () => {
    fc.assert(
      fc.property(planItems, compactDate, (items, day) => {
        const { lo, hi } = oracleWeek(day);
        const view = weeklyView(items, day);
        const expected = items.filter((i) => {
          const n = epochDay(i.scheduledDate);
          return n >= lo && n <= hi;
        });
        expect(view).toHaveLength(expected.length);
        expect(new Set(ids(view))).toEqual(new Set(ids(expected)));
        expect(new Set(ids(view)).size).toBe(view.length);
        expect(view).toEqual(sortPlanItems(expected));
        for (let k = 1; k < view.length; k++) {
          expect(view[k - 1].scheduledDate <= view[k].scheduledDate).toBe(true);
        }
      })
    );
  });

  it("the weekly view of any date in a week equals that of every other date in it", () => {
    fc.assert(
      fc.property(planItems, compactDate, (items, day) => {
        const { lo } = oracleWeek(day);
        const monday = addDays("1970-01-01", lo);
        const base = weeklyView(items, monday);
        for (let k = 0; k < 7; k++) {
          expect(weeklyView(items, addDays(monday, k))).toEqual(base);
        }
      })
    );
  });

  it("buildCalendar: one day per date, each entry only on its own date, outside items absent", () => {
    fc.assert(
      fc.property(
        planItems,
        deadlines,
        countdowns,
        compactDate,
        fc.integer({ min: 0, max: 40 }),
        (items, dls, cds, from, span) => {
          const range = { from, to: addDays(from, span) };
          const cal = buildCalendar({ range, items, deadlines: dls, countdowns: cds });

          expect(cal.map((d) => d.date)).toEqual(eachDate(range));
          expect(cal).toHaveLength(span + 1);

          const lo = epochDay(range.from);
          const hi = epochDay(range.to);
          const inRange = (d: string) => epochDay(d) >= lo && epochDay(d) <= hi;

          for (const day of cal) {
            for (const i of day.items) expect(i.scheduledDate).toBe(day.date);
            for (const d of day.deadlines) expect(d.dueDate).toBe(day.date);
            for (const c of day.countdowns) expect(c.examDate).toBe(day.date);
          }

          const expItems = items.filter((i) => inRange(i.scheduledDate));
          const expDls = dls.filter((d) => inRange(d.dueDate));
          const expCds = cds.filter((c) => inRange(c.examDate));
          const flatItems = cal.flatMap((d) => d.items);
          const flatDls = cal.flatMap((d) => d.deadlines);
          const flatCds = cal.flatMap((d) => d.countdowns);
          expect(flatItems).toHaveLength(expItems.length);
          expect(flatDls).toHaveLength(expDls.length);
          expect(flatCds).toHaveLength(expCds.length);
          expect(new Set(ids(flatItems))).toEqual(new Set(ids(expItems)));
          expect(new Set(ids(flatDls))).toEqual(new Set(ids(expDls)));
          expect(new Set(ids(flatCds))).toEqual(new Set(ids(expCds)));
        }
      )
    );
  });

  it("buildCalendar sorts entries within a day and leaves inputs untouched", () => {
    const items = Object.freeze([
      Object.freeze(makeItem({ id: "b", title: "Beta", priority: "Low" })),
      Object.freeze(makeItem({ id: "a", title: "alpha", priority: "High" })),
    ]);
    const dls: readonly AssignmentDeadline[] = Object.freeze([
      Object.freeze({ id: "d2", title: "Z", dueDate: "2027-03-08", priority: null, completed: false }),
      Object.freeze({ id: "d1", title: "A", dueDate: "2027-03-08", priority: "Low" as const, completed: false }),
    ]);
    const cds: readonly ExamCountdown[] = Object.freeze([
      Object.freeze({ id: "c2", label: "Physics", examDate: "2027-03-08", daysRemaining: 0 }),
      Object.freeze({ id: "c1", label: "Maths", examDate: "2027-03-08", daysRemaining: 0 }),
    ]);
    const cal = buildCalendar({
      range: { from: "2027-03-07", to: "2027-03-09" },
      items,
      deadlines: dls,
      countdowns: cds,
    });
    expect(cal.map((d) => d.date)).toEqual(["2027-03-07", "2027-03-08", "2027-03-09"]);
    expect(cal[0]).toEqual({ date: "2027-03-07", items: [], deadlines: [], countdowns: [] });
    expect(ids(cal[1].items)).toEqual(["a", "b"]);
    expect(ids(cal[1].deadlines)).toEqual(["d1", "d2"]);
    expect(ids(cal[1].countdowns)).toEqual(["c1", "c2"]);
    expect(ids(items)).toEqual(["b", "a"]);
  });

  it("buildCalendar throws RangeError beyond 400 days", () => {
    expect(() =>
      buildCalendar({
        range: { from: "2027-01-01", to: "2028-06-01" },
        items: [],
        deadlines: [],
        countdowns: [],
      })
    ).toThrow(RangeError);
  });

  it("views return new arrays and do not mutate frozen input", () => {
    const items = Object.freeze([
      Object.freeze(makeItem({ id: "2", scheduledDate: "2027-03-09" })),
      Object.freeze(makeItem({ id: "1", scheduledDate: "2027-03-08" })),
    ]);
    const view = dailyView(items, "2027-03-08");
    expect(ids(view)).toEqual(["1"]);
    expect(view).not.toBe(items);
    expect(ids(sortPlanItems(items))).toEqual(["1", "2"]);
    expect(ids(items)).toEqual(["2", "1"]);
    expect(itemsInRange(items, { from: "2027-03-08", to: "2027-03-09" })).toHaveLength(2);
  });

  it("weekly view example: Sunday 2027-03-07 closes the week of 2027-03-01", () => {
    const items = [
      makeItem({ id: "mon", scheduledDate: "2027-03-01" }),
      makeItem({ id: "sun", scheduledDate: "2027-03-07" }),
      makeItem({ id: "next", scheduledDate: "2027-03-08" }),
      makeItem({ id: "prev", scheduledDate: "2027-02-28" }),
    ];
    expect(ids(weeklyView(items, "2027-03-07"))).toEqual(["mon", "sun"]);
    expect(ids(weeklyView(items, "2027-03-08"))).toEqual(["next"]);
  });
});

describe("sortPlanItems tie-breakers", () => {
  it("orders by date, priority, completion, title (case-insensitive), id", () => {
    const items = [
      makeItem({ id: "9", scheduledDate: "2027-03-09" }),
      makeItem({ id: "n", priority: null }),
      makeItem({ id: "l", priority: "Low" }),
      makeItem({ id: "m", priority: "Medium" }),
      makeItem({ id: "h-done", priority: "High", completed: true }),
      makeItem({ id: "h-open-b", priority: "High", title: "banana" }),
      makeItem({ id: "h-open-a", priority: "High", title: "Apple" }),
      makeItem({ id: "h-open-a2", priority: "High", title: "apple" }),
    ];
    expect(ids(sortPlanItems(items))).toEqual([
      "h-open-a",
      "h-open-a2",
      "h-open-b",
      "h-done",
      "m",
      "l",
      "n",
      "9",
    ]);
  });
});

// Feature: student-digital-notebook, Property 38: Exam countdown days-remaining
// Validates: Requirements 19.7, 19.8
describe("Property 38: withDaysRemaining", () => {
  it("attaches the whole-day difference and sorts by exam date", () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.record({ id: fc.uuid(), label: fc.string({ maxLength: 6 }), examDate: wideDate }),
          { maxLength: 20 }
        ),
        wideDate,
        (raw, today) => {
          const out = withDaysRemaining(raw, today);
          expect(out).toHaveLength(raw.length);
          for (const c of out) {
            expect(c.daysRemaining).toBe(epochDay(c.examDate) - epochDay(today));
            expect(isFutureExamDate(c.examDate, today)).toBe(c.daysRemaining >= 1);
          }
          for (let k = 1; k < out.length; k++) {
            expect(out[k - 1].examDate <= out[k].examDate).toBe(true);
          }
          expect(new Set(ids(out))).toEqual(new Set(ids(raw)));
        }
      )
    );
  });

  it("example with tie-breakers and today's exam", () => {
    const out = withDaysRemaining(
      [
        { id: "3", label: "B", examDate: "2027-03-10" },
        { id: "2", label: "a", examDate: "2027-03-10" },
        { id: "1", label: "Z", examDate: "2027-03-08" },
        { id: "0", label: "Old", examDate: "2027-03-01" },
      ],
      "2027-03-08"
    );
    expect(out.map((c) => [c.id, c.daysRemaining])).toEqual([
      ["0", -7],
      ["1", 0],
      ["2", 2],
      ["3", 2],
    ]);
  });
});

// Feature: student-digital-notebook, Property 39: Study progress counts
// Validates: Requirements 19.10
describe("Property 39: study progress counts", () => {
  it("completed equals the number of completed items and total the list length", () => {
    fc.assert(
      fc.property(planItems, (items) => {
        const counts = progressCounts(items);
        expect(counts.completed).toBe(items.filter((i) => i.completed === true).length);
        expect(counts.total).toBe(items.length);
        expect(counts.completed).toBeLessThanOrEqual(counts.total);
      })
    );
  });

  it("empty list gives zero counts", () => {
    expect(progressCounts([])).toEqual({ completed: 0, total: 0 });
  });

  it("counts of a range view equal the counts of the filtered subset", () => {
    fc.assert(
      fc.property(planItems, compactDate, (items, day) => {
        const { lo, hi } = oracleWeek(day);
        const subset = items.filter((i) => {
          const n = epochDay(i.scheduledDate);
          return n >= lo && n <= hi;
        });
        expect(progressCounts(weeklyView(items, day))).toEqual({
          completed: subset.filter((i) => i.completed).length,
          total: subset.length,
        });
      })
    );
  });
});
