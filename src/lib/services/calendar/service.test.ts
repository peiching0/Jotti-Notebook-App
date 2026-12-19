import { describe, it, expect } from "vitest";
import * as fc from "fast-check";
import {
  createCalendarService,
  parseInstant,
  MAX_INSTANT_MS,
  MIN_INSTANT_MS,
  NOT_AUTHENTICATED,
  type Event,
  type EventStore,
  type StoreError,
} from "./service";

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const iso = (ms: number) => new Date(ms).toISOString();
const CREATED = "2027-01-01T00:00:00.000Z";

const makeEvent = (n: number, startMs: number, endMs: number, title = "Event"): Event => ({
  id: uuid(n),
  title,
  start: iso(startMs),
  end: iso(endMs),
  createdAt: CREATED,
});

/**
 * In-memory store. `events` belong to the signed-in student; `foreign` events
 * belong to someone else and are invisible, as under Row Level Security.
 */
function makeStore(
  init: { events?: Event[]; foreign?: Event[]; error?: StoreError | null } = {}
) {
  const rows = new Map<string, Event>((init.events ?? []).map((e) => [e.id, e]));
  const foreign = new Map<string, Event>((init.foreign ?? []).map((e) => [e.id, e]));
  const state = { writes: 0, reads: 0, error: init.error ?? null };
  let seq = 100;

  const store: EventStore = {
    async insert(values) {
      state.writes++;
      if (state.error) return { event: null, error: state.error };
      const event: Event = { id: uuid(++seq), ...values, createdAt: CREATED };
      rows.set(event.id, event);
      return { event, error: null };
    },
    async get(id) {
      state.reads++;
      if (state.error) return { event: null, error: state.error };
      return { event: rows.get(id) ?? null, error: null };
    },
    async update(id, values) {
      state.writes++;
      if (state.error) return { event: null, error: state.error };
      const current = rows.get(id);
      if (!current) return { event: null, error: null };
      const next: Event = { ...current, ...values };
      rows.set(id, next);
      return { event: next, error: null };
    },
    async remove(id) {
      state.writes++;
      if (state.error) return { deleted: false, error: state.error };
      return { deleted: rows.delete(id), error: null };
    },
    async listStartingBetween(from, to) {
      state.reads++;
      if (state.error) return { events: null, error: state.error };
      const lo = Date.parse(from);
      const hi = Date.parse(to);
      return {
        events: [...rows.values()].filter((e) => {
          const s = Date.parse(e.start);
          return s >= lo && s <= hi;
        }),
        error: null,
      };
    },
  };

  const snapshot = () => JSON.stringify([...rows.values()]);
  return { store, rows, foreign, state, snapshot };
}

const T0 = Date.parse("2027-03-10T09:00:00.000Z");
const HOUR = 3_600_000;

const INPUT = { title: "Chemistry lab", start: iso(T0), end: iso(T0 + HOUR) };

// ---------------------------------------------------------------------------
// Property 7
// ---------------------------------------------------------------------------

const instantMs = fc.integer({ min: MIN_INSTANT_MS, max: MAX_INSTANT_MS });

/** Pairs [a, b] of instants, including equal values and values 1 ms apart. */
const instantPair = fc.oneof(
  fc.tuple(instantMs, instantMs),
  instantMs.map((x): [number, number] => [x, x]),
  fc
    .integer({ min: MIN_INSTANT_MS, max: MAX_INSTANT_MS - 1 })
    .map((x): [number, number] => [x, x + 1]),
  fc
    .integer({ min: MIN_INSTANT_MS, max: MAX_INSTANT_MS - 1 })
    .map((x): [number, number] => [x + 1, x])
);

// Feature: student-digital-notebook, Property 7: Event time ordering
// Validates: Requirements 6.2
describe("Property 7: Event time ordering", () => {
  const everyEventIsOrdered = (rows: Map<string, Event>) =>
    [...rows.values()].every((e) => Date.parse(e.end) >= Date.parse(e.start));

  it("create is accepted iff end >= start, and a rejection changes nothing", async () => {
    await fc.assert(
      fc.asyncProperty(instantPair, async ([a, b]) => {
        const { store, rows, state, snapshot } = makeStore();
        const before = snapshot();

        const result = await createCalendarService(store).create({
          title: "Study",
          start: iso(a),
          end: iso(b),
        });

        expect(result.ok).toBe(b >= a);
        if (result.ok) {
          expect(result.value.start).toBe(iso(a));
          expect(result.value.end).toBe(iso(b));
          expect(rows.size).toBe(1);
        } else {
          expect(result.error).toMatchObject({ code: "validation", field: "end" });
          expect(snapshot()).toBe(before);
          expect(state.writes).toBe(0);
        }
        expect(everyEventIsOrdered(rows)).toBe(true);
      })
    );
  });

  it("editing both times is accepted iff end >= start, and a rejection changes nothing", async () => {
    await fc.assert(
      fc.asyncProperty(instantPair, async ([a, b]) => {
        const seed = makeEvent(1, T0, T0 + HOUR);
        const { store, rows, state, snapshot } = makeStore({ events: [seed] });
        const before = snapshot();

        const result = await createCalendarService(store).edit(seed.id, {
          start: iso(a),
          end: iso(b),
        });

        expect(result.ok).toBe(b >= a);
        if (!result.ok) {
          expect(result.error).toMatchObject({ code: "validation", field: "end" });
          expect(snapshot()).toBe(before);
          expect(state.writes).toBe(0);
        }
        expect(everyEventIsOrdered(rows)).toBe(true);
      })
    );
  });

  it("editing one time is checked against the stored other time", async () => {
    await fc.assert(
      fc.asyncProperty(instantPair, fc.boolean(), async ([a, b], editStart) => {
        // Stored event is the single instant `b` when editing start, `a` when editing end.
        const stored = editStart ? b : a;
        const seed = makeEvent(1, stored, stored);
        const { store, rows, state, snapshot } = makeStore({ events: [seed] });
        const before = snapshot();

        const patch = editStart ? { start: iso(a) } : { end: iso(b) };
        const result = await createCalendarService(store).edit(seed.id, patch);

        expect(result.ok).toBe(b >= a);
        if (!result.ok) {
          expect(result.error).toMatchObject({ code: "validation", field: "end" });
          expect(snapshot()).toBe(before);
          expect(state.writes).toBe(0);
        }
        expect(everyEventIsOrdered(rows)).toBe(true);
      })
    );
  });
});

// ---------------------------------------------------------------------------
// Examples
// ---------------------------------------------------------------------------

describe("parseInstant", () => {
  it("accepts ISO date-times with an explicit offset", () => {
    for (const good of [
      "2027-01-01T10:00Z",
      "2027-01-01T10:00:30Z",
      "2027-01-01T10:00:00.123Z",
      "2027-01-01T10:00:00+02:00",
      "2027-01-01T10:00:00-05:30",
      "2028-02-29T23:59:59Z",
    ]) {
      expect(parseInstant(good), good).toBeInstanceOf(Date);
    }
  });

  it("rejects impossible dates, impossible times, missing parts and garbage", () => {
    for (const bad of [
      "2027-02-30T10:00:00Z",
      "2027-02-29T10:00:00Z",
      "2027-13-01T10:00:00Z",
      "2027-00-10T10:00:00Z",
      "2027-01-01",
      "2027-01-01T10",
      "2027-01-01T10:00:00",
      "2027-01-01 10:00:00Z",
      "10:00:00Z",
      "",
      "   ",
      "garbage",
      "2027-01-01T24:00:00Z",
      "2027-01-01T10:60:00Z",
      "2027-01-01T10:00:60Z",
      "2027-01-01T10:00:00+24:00",
      "2027-01-01T10:00:00+02:60",
      "2027-01-01T10:00:00.1234Z",
      " 2027-01-01T10:00:00Z",
      "2027-01-01T10:00:00Z ",
      "9999-12-31T23:00:00-05:00",
    ]) {
      expect(parseInstant(bad), JSON.stringify(bad)).toBeNull();
    }
    expect(parseInstant(null)).toBeNull();
    expect(parseInstant(undefined)).toBeNull();
    expect(parseInstant(1_800_000_000_000)).toBeNull();
  });

  it("normalizes offsets to UTC", () => {
    expect(parseInstant("2027-01-01T10:00:00+02:00")?.toISOString()).toBe(
      "2027-01-01T08:00:00.000Z"
    );
  });
});

describe("create (R6.1, R6.3)", () => {
  it("stores the trimmed title and UTC times", async () => {
    const { store, rows } = makeStore();
    const result = await createCalendarService(store).create({
      title: "  Chemistry lab  ",
      start: "2027-01-01T10:00:00+02:00",
      end: "2027-01-01T12:30Z",
    });
    expect(result).toMatchObject({
      ok: true,
      value: {
        title: "Chemistry lab",
        start: "2027-01-01T08:00:00.000Z",
        end: "2027-01-01T12:30:00.000Z",
      },
    });
    expect(rows.size).toBe(1);
  });

  it("accepts 1 and 200 character titles, including padded with whitespace", async () => {
    const { store } = makeStore();
    const service = createCalendarService(store);
    expect((await service.create({ ...INPUT, title: "a" })).ok).toBe(true);
    expect((await service.create({ ...INPUT, title: ` ${"b".repeat(200)} ` })).ok).toBe(true);
  });

  it("rejects empty, whitespace-only and 201 character titles without touching the store", async () => {
    const { store, state } = makeStore();
    const service = createCalendarService(store);
    for (const title of ["", "   ", "\t\n", "x".repeat(201), `  ${"y".repeat(201)}  `]) {
      expect(await service.create({ ...INPUT, title })).toMatchObject({
        ok: false,
        error: {
          code: "validation",
          field: "title",
          message: expect.stringContaining("between 1 and 200"),
        },
      });
    }
    expect(state.writes).toBe(0);
  });

  it("rejects invalid or malformed times on the right field", async () => {
    const { store, state } = makeStore();
    const service = createCalendarService(store);
    for (const bad of ["2027-02-30T10:00:00Z", "garbage", "", "2027-03-10", "2027-03-10T09:00"]) {
      expect(await service.create({ ...INPUT, start: bad })).toMatchObject({
        ok: false,
        error: { code: "validation", field: "start" },
      });
      expect(await service.create({ ...INPUT, end: bad })).toMatchObject({
        ok: false,
        error: { code: "validation", field: "end" },
      });
    }
    expect(state.writes).toBe(0);
  });

  it("accepts an end equal to the start", async () => {
    const { store } = makeStore();
    const result = await createCalendarService(store).create({
      ...INPUT,
      end: INPUT.start,
    });
    expect(result.ok).toBe(true);
  });

  it("rejects an end before the start with an explanatory message", async () => {
    const { store, state } = makeStore();
    const result = await createCalendarService(store).create({
      ...INPUT,
      end: iso(T0 - 1),
    });
    expect(result).toMatchObject({
      ok: false,
      error: {
        code: "validation",
        field: "end",
        message: expect.stringContaining("end time must not be before the start time"),
      },
    });
    expect(state.writes).toBe(0);
  });

  it("maps a database check violation to validation and other failures to service_unavailable", async () => {
    const check = makeStore({ error: { code: "23514", message: "check" } });
    expect(await createCalendarService(check.store).create(INPUT)).toMatchObject({
      ok: false,
      error: { code: "validation" },
    });
    const down = makeStore({ error: { code: "08006", message: "down" } });
    expect(await createCalendarService(down.store).create(INPUT)).toMatchObject({
      ok: false,
      error: { code: "service_unavailable" },
    });
    const noCode = makeStore({ error: { message: "boom" } });
    expect(await createCalendarService(noCode.store).create(INPUT)).toMatchObject({
      ok: false,
      error: { code: "service_unavailable" },
    });
  });
});

describe("edit (R6.2, R6.3, R6.6)", () => {
  const seed = makeEvent(1, T0, T0 + HOUR, "Seminar");

  it("updates only the supplied fields", async () => {
    const { store, rows } = makeStore({ events: [seed] });
    const service = createCalendarService(store);

    const renamed = await service.edit(seed.id, { title: "  Lecture  " });
    expect(renamed).toMatchObject({ ok: true, value: { title: "Lecture", start: seed.start, end: seed.end } });

    const moved = await service.edit(seed.id, {
      start: iso(T0 + HOUR),
      end: iso(T0 + 2 * HOUR),
    });
    expect(moved).toMatchObject({ ok: true, value: { start: iso(T0 + HOUR), end: iso(T0 + 2 * HOUR) } });
    expect(rows.get(seed.id)?.title).toBe("Lecture");
  });

  it("checks a lone start against the stored end", async () => {
    const { store, snapshot } = makeStore({ events: [seed] });
    const service = createCalendarService(store);
    const before = snapshot();

    expect(await service.edit(seed.id, { start: iso(T0 + HOUR + 1) })).toMatchObject({
      ok: false,
      error: { code: "validation", field: "end" },
    });
    expect(snapshot()).toBe(before);

    expect((await service.edit(seed.id, { start: iso(T0 + HOUR) })).ok).toBe(true);
  });

  it("checks a lone end against the stored start", async () => {
    const { store, snapshot } = makeStore({ events: [seed] });
    const service = createCalendarService(store);
    const before = snapshot();

    expect(await service.edit(seed.id, { end: iso(T0 - 1) })).toMatchObject({
      ok: false,
      error: { code: "validation", field: "end" },
    });
    expect(snapshot()).toBe(before);

    expect((await service.edit(seed.id, { end: iso(T0) })).ok).toBe(true);
  });

  it("rejects bad titles and times without changing the event", async () => {
    const { store, state, snapshot } = makeStore({ events: [seed] });
    const service = createCalendarService(store);
    const before = snapshot();

    expect(await service.edit(seed.id, { title: "" })).toMatchObject({
      ok: false,
      error: { code: "validation", field: "title" },
    });
    expect(await service.edit(seed.id, { title: "z".repeat(201) })).toMatchObject({
      ok: false,
      error: { code: "validation", field: "title" },
    });
    expect(await service.edit(seed.id, { start: "2027-02-30T10:00:00Z" })).toMatchObject({
      ok: false,
      error: { code: "validation", field: "start" },
    });
    expect(await service.edit(seed.id, {})).toMatchObject({
      ok: false,
      error: { code: "validation" },
    });
    expect(snapshot()).toBe(before);
    expect(state.writes).toBe(0);
  });

  it("reports an event that is missing, not owned or malformed identically (R6.7)", async () => {
    const other = makeEvent(2, T0, T0 + HOUR, "Not mine");
    const { store, foreign, snapshot } = makeStore({ events: [seed], foreign: [other] });
    const service = createCalendarService(store);
    const before = snapshot();

    const ids = [other.id, uuid(999), "not-a-uuid", "", "../../etc"];
    const patches = [{ title: "Hijack" }, { start: iso(T0) }, { end: iso(T0 + 5 * HOUR) }];

    const messages = new Set<string>();
    for (const id of ids) {
      for (const patch of patches) {
        const result = await service.edit(id, patch);
        expect(result).toMatchObject({ ok: false, error: { code: "not_authorized" } });
        if (!result.ok) messages.add(result.error.message);
      }
    }
    expect([...messages]).toEqual(["That event is not accessible."]);
    expect(snapshot()).toBe(before);
    expect(foreign.get(other.id)).toEqual(other);
  });

  it("does not call the store for malformed ids", async () => {
    const { store, state } = makeStore();
    const service = createCalendarService(store);
    await service.edit("nope", { title: "x" });
    await service.remove("nope");
    expect(state.reads + state.writes).toBe(0);
  });

  it("maps store failures to service_unavailable", async () => {
    const { store } = makeStore({ events: [seed], error: { code: "08006", message: "down" } });
    const service = createCalendarService(store);
    expect(await service.edit(seed.id, { title: "x" })).toMatchObject({
      ok: false,
      error: { code: "service_unavailable" },
    });
    // The read of the stored other time fails.
    expect(await service.edit(seed.id, { start: iso(T0) })).toMatchObject({
      ok: false,
      error: { code: "service_unavailable" },
    });
  });
});

describe("remove (R6.7, R6.8)", () => {
  it("removes an owned event", async () => {
    const seed = makeEvent(1, T0, T0 + HOUR);
    const { store, rows } = makeStore({ events: [seed] });
    expect(await createCalendarService(store).remove(seed.id)).toEqual({ ok: true, value: null });
    expect(rows.size).toBe(0);
  });

  it("reports a missing, not-owned or malformed event identically and changes nothing", async () => {
    const mine = makeEvent(1, T0, T0 + HOUR);
    const other = makeEvent(2, T0, T0 + HOUR);
    const { store, rows, foreign } = makeStore({ events: [mine], foreign: [other] });
    const service = createCalendarService(store);

    const results = await Promise.all(
      [other.id, uuid(999), "not-a-uuid", ""].map((id) => service.remove(id))
    );
    for (const result of results) {
      expect(result).toEqual({
        ok: false,
        error: {
          code: "not_authorized",
          message: "That event is not accessible.",
          field: undefined,
        },
      });
    }
    expect([...rows.keys()]).toEqual([mine.id]);
    expect(foreign.has(other.id)).toBe(true);
  });

  it("maps store failures to service_unavailable", async () => {
    const { store } = makeStore({ error: { code: "08006", message: "down" } });
    expect(await createCalendarService(store).remove(uuid(1))).toMatchObject({
      ok: false,
      error: { code: "service_unavailable" },
    });
  });
});

describe("listInRange (R6.4, R6.5)", () => {
  it("returns an empty list when nothing falls in the range", async () => {
    const { store } = makeStore({ events: [makeEvent(1, T0, T0 + HOUR)] });
    const result = await createCalendarService(store).listInRange({
      from: iso(T0 + 1),
      to: iso(T0 + HOUR),
    });
    expect(result).toEqual({ ok: true, value: [] });

    const empty = makeStore();
    expect(
      await createCalendarService(empty.store).listInRange({ from: iso(T0), to: iso(T0) })
    ).toEqual({ ok: true, value: [] });
  });

  it("includes events starting exactly at either end and orders them by start", async () => {
    const atTo = makeEvent(1, T0 + 2 * HOUR, T0 + 3 * HOUR);
    const atFrom = makeEvent(2, T0, T0 + HOUR);
    const middle = makeEvent(3, T0 + HOUR, T0 + HOUR);
    const before = makeEvent(4, T0 - 1, T0 + 10 * HOUR);
    const after = makeEvent(5, T0 + 2 * HOUR + 1, T0 + 4 * HOUR);
    const { store } = makeStore({ events: [atTo, after, middle, before, atFrom] });

    const result = await createCalendarService(store).listInRange({
      from: iso(T0),
      to: iso(T0 + 2 * HOUR),
    });
    expect(result.ok && result.value.map((e) => e.id)).toEqual([atFrom.id, middle.id, atTo.id]);
  });

  it("accepts a single-instant range and offset bounds", async () => {
    const e = makeEvent(1, Date.parse("2027-01-01T08:00:00.000Z"), Date.parse("2027-01-01T09:00:00.000Z"));
    const { store } = makeStore({ events: [e] });
    const result = await createCalendarService(store).listInRange({
      from: "2027-01-01T10:00:00+02:00",
      to: "2027-01-01T08:00:00Z",
    });
    expect(result.ok && result.value).toEqual([e]);
  });

  it("rejects from > to and invalid bounds without querying the store", async () => {
    const { store, state } = makeStore();
    const service = createCalendarService(store);

    expect(await service.listInRange({ from: iso(T0 + 1), to: iso(T0) })).toMatchObject({
      ok: false,
      error: { code: "validation", field: "to" },
    });
    expect(await service.listInRange({ from: "garbage", to: iso(T0) })).toMatchObject({
      ok: false,
      error: { code: "validation", field: "from" },
    });
    expect(await service.listInRange({ from: iso(T0), to: "2027-02-30T00:00:00Z" })).toMatchObject({
      ok: false,
      error: { code: "validation", field: "to" },
    });
    expect(state.reads).toBe(0);
  });

  it("maps store failures to service_unavailable and a missing session to not_authorized", async () => {
    const down = makeStore({ error: { code: "08006", message: "down" } });
    expect(
      await createCalendarService(down.store).listInRange({ from: iso(T0), to: iso(T0 + 1) })
    ).toMatchObject({ ok: false, error: { code: "service_unavailable" } });

    const signedOut = makeStore({ error: { code: NOT_AUTHENTICATED, message: "Not signed in" } });
    expect(
      await createCalendarService(signedOut.store).listInRange({ from: iso(T0), to: iso(T0 + 1) })
    ).toMatchObject({ ok: false, error: { code: "not_authorized" } });
  });
});
