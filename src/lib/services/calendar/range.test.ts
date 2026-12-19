import { describe, it, expect } from "vitest";
import * as fc from "fast-check";
import { eventsInRange } from "./range";
import { createCalendarService, type Event, type EventStore } from "./service";

const BASE = Date.parse("2027-03-10T00:00:00.000Z");
const iso = (ms: number) => new Date(ms).toISOString();
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

/** A compact domain (offsets 0..40 ms) makes boundary hits likely. */
const SMALL = 40;

interface Spec {
  start: number;
  length: number;
}

const makeEvents = (specs: Spec[]): Event[] =>
  specs.map((spec, i) => ({
    id: uuid(i + 1),
    title: `Event ${i + 1}`,
    start: iso(BASE + spec.start),
    end: iso(BASE + spec.start + spec.length),
    createdAt: iso(BASE),
  }));

const compact = fc.array(
  fc.record({
    start: fc.integer({ min: 0, max: SMALL }),
    length: fc.integer({ min: 0, max: 5 }),
  }),
  { maxLength: 25 }
);

const WIDE = 1_000_000_000_000;

const wide = fc.array(
  fc.record({
    start: fc.integer({ min: -WIDE, max: WIDE }),
    length: fc.integer({ min: 0, max: 1_000_000_000 }),
  }),
  { maxLength: 25 }
);

/** A range with from <= to, with a good share of ranges that have from === to. */
const compactRange = fc
  .tuple(fc.integer({ min: -2, max: SMALL + 2 }), fc.integer({ min: 0, max: SMALL + 4 }))
  .map(([from, width]) => ({ from: BASE + from, to: BASE + from + width }));
const wideRange = fc
  .tuple(fc.integer({ min: -WIDE, max: WIDE }), fc.integer({ min: 0, max: 2 * WIDE }))
  .map(([from, width]) => ({ from: BASE + from, to: BASE + from + width }));

const startMs = (e: Event) => Date.parse(e.start);

function expectExactSelection(events: Event[], from: number, to: number, result: Event[]) {
  const expected = new Set(
    events.filter((e) => startMs(e) >= from && startMs(e) <= to).map((e) => e.id)
  );

  // Exactly the events starting in [from, to].
  expect(result.length).toBe(expected.size);
  expect(new Set(result.map((e) => e.id))).toEqual(expected);

  // Each result is one of the input events, unchanged.
  for (const event of result) {
    expect(events.some((e) => e === event || (e.id === event.id && e.start === event.start))).toBe(true);
  }

  // Ascending by start (then end, then id).
  for (let i = 1; i < result.length; i++) {
    const a = result[i - 1];
    const b = result[i];
    const order =
      startMs(a) - startMs(b) || Date.parse(a.end) - Date.parse(b.end) || (a.id < b.id ? -1 : 1);
    expect(order).toBeLessThan(0);
  }
}

/** A store that ignores the query and returns every row. */
const returnsEverything = (events: Event[]): EventStore => ({
  async insert() {
    throw new Error("unused");
  },
  async get() {
    throw new Error("unused");
  },
  async update() {
    throw new Error("unused");
  },
  async remove() {
    throw new Error("unused");
  },
  async listStartingBetween() {
    return { events: [...events].reverse(), error: null };
  },
});

// Feature: student-digital-notebook, Property 8: Event range query correctness
// Validates: Requirements 6.4, 6.5
describe("Property 8: Event range query correctness", () => {
  for (const [name, specs, ranges] of [
    ["a compact domain", compact, compactRange],
    ["a wide domain", wide, wideRange],
  ] as const) {
    it(`eventsInRange returns exactly the events starting in the range, ordered (${name})`, () => {
      fc.assert(
        fc.property(specs, ranges, (eventSpecs, { from, to }) => {
          const events = makeEvents(eventSpecs);
          const snapshot = JSON.stringify(events);

          const result = eventsInRange(events, iso(from), iso(to));

          expectExactSelection(events, from, to, result);
          expect(JSON.stringify(events)).toBe(snapshot);
        })
      );
    });

    it(`listInRange agrees even when the store returns every row (${name})`, async () => {
      await fc.assert(
        fc.asyncProperty(specs, ranges, async (eventSpecs, { from, to }) => {
          const events = makeEvents(eventSpecs);
          const service = createCalendarService(returnsEverything(events));

          const result = await service.listInRange({ from: iso(from), to: iso(to) });

          expect(result.ok).toBe(true);
          if (!result.ok) return;
          expectExactSelection(events, from, to, result.value);
          expect(result.value).toEqual(eventsInRange(events, iso(from), iso(to)));
        })
      );
    });
  }

  it("includes events starting exactly at the range start and the range end", () => {
    const events = makeEvents([
      { start: 9, length: 0 },
      { start: 10, length: 0 },
      { start: 15, length: 3 },
      { start: 20, length: 0 },
      { start: 21, length: 0 },
    ]);
    const result = eventsInRange(events, iso(BASE + 10), iso(BASE + 20));
    expect(result.map((e) => e.id)).toEqual([events[1].id, events[2].id, events[3].id]);
  });

  it("selects by start time only, not by whether the event overlaps the range", () => {
    const [startsBefore, startsInside] = makeEvents([
      { start: 0, length: 100 },
      { start: 50, length: 100 },
    ]);
    const result = eventsInRange([startsBefore, startsInside], iso(BASE + 10), iso(BASE + 60));
    expect(result).toEqual([startsInside]);
  });

  it("returns an empty list when nothing starts in the range, or the range is inverted", () => {
    const events = makeEvents([{ start: 5, length: 0 }]);
    expect(eventsInRange(events, iso(BASE + 6), iso(BASE + 9))).toEqual([]);
    expect(eventsInRange(events, iso(BASE + 9), iso(BASE + 1))).toEqual([]);
    expect(eventsInRange([], iso(BASE), iso(BASE + 1))).toEqual([]);
  });

  it("orders ties by end, then id", () => {
    const [a, b, c] = makeEvents([
      { start: 5, length: 9 },
      { start: 5, length: 1 },
      { start: 5, length: 1 },
    ]);
    const result = eventsInRange([a, c, b], iso(BASE), iso(BASE + 10));
    expect(result.map((e) => e.id)).toEqual([b.id, c.id, a.id]);
  });

  it("compares instants, not strings, so offsets do not affect the result", () => {
    const e: Event = {
      id: uuid(1),
      title: "x",
      start: "2027-01-01T10:00:00+02:00", // 08:00Z
      end: "2027-01-01T11:00:00+02:00",
      createdAt: iso(BASE),
    };
    expect(eventsInRange([e], "2027-01-01T08:00:00Z", "2027-01-01T08:00:00Z")).toEqual([e]);
    expect(eventsInRange([e], "2027-01-01T09:00:00Z", "2027-01-01T10:00:00Z")).toEqual([]);
  });
});
