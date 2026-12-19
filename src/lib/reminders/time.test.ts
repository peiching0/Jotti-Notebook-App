import { describe, it, expect } from "vitest";
import * as fc from "fast-check";
import {
  dueInstant,
  isFutureTime,
  offsetFromDue,
  parseReminderInstant,
  resolveReminderTime,
} from "./time";
import { MAX_OFFSET_MINUTES, type ReminderTargetType, type ReminderTiming } from "./types";

const MINUTE = 60_000;
const DAY = 86_400_000;
const BASE = Date.parse("2027-03-10T12:00:00.000Z");
const iso = (ms: number) => new Date(ms).toISOString();

const NO_DUE = "This item has no due date or start time, so a reminder can't be set before it.";
const FUTURE = "The reminder time must be in the future.";

function resolve(
  now: number,
  targetType: ReminderTargetType,
  due: string | null | undefined,
  timing: ReminderTiming
) {
  return resolveReminderTime({ now: new Date(now), targetType, due, timing });
}

// ---------------------------------------------------------------------------
// Property 22
// ---------------------------------------------------------------------------

type TargetKind = "task" | "taskNoDue" | "event" | "goal";

interface Target {
  type: ReminderTargetType;
  due: string | null | undefined;
  /** Independently computed due/start instant in ms, or null. */
  dueMs: number | null;
}

const nowArb = fc.integer({
  min: Date.parse("2020-01-01T00:00:00.000Z"),
  max: Date.parse("2040-01-01T00:00:00.000Z"),
});

/** Integer-ms distance from `now`, hitting now, now±1ms, and far values. */
const deltaArb = fc.oneof(
  fc.constantFrom(0, 1, -1, MINUTE, -MINUTE, DAY, -DAY),
  fc.integer({ min: -5, max: 5 }),
  fc.integer({ min: -3 * DAY, max: 3 * DAY }),
  fc.integer({ min: -1e13, max: 1e13 })
);

const targetArb = (now: number) =>
  fc
    .tuple(
      fc.constantFrom<TargetKind>("task", "taskNoDue", "event", "goal"),
      deltaArb,
      fc.boolean()
    )
    .map(([kind, delta, useNullForMissing]): Target => {
      switch (kind) {
        case "task": {
          const dayMs = Math.floor((now + delta) / DAY) * DAY;
          return { type: "task", due: iso(dayMs).slice(0, 10), dueMs: dayMs };
        }
        case "event":
          return { type: "event", due: iso(now + delta), dueMs: now + delta };
        case "taskNoDue":
          return { type: "task", due: useNullForMissing ? null : undefined, dueMs: null };
        case "goal":
          // A goal never has a due instant, even if a value is passed.
          return {
            type: "goal",
            due: useNullForMissing ? null : iso(now + delta),
            dueMs: null,
          };
      }
    });

const offsetArb = fc.oneof(
  fc.integer({ min: 0, max: MAX_OFFSET_MINUTES }),
  fc.integer({ min: 0, max: 3 }),
  fc.constantFrom(0, 1, 60, 1440, MAX_OFFSET_MINUTES),
  fc.constantFrom(-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, MAX_OFFSET_MINUTES + 1)
);

const isValidOffset = (n: number) =>
  Number.isFinite(n) && Number.isInteger(n) && n >= 0 && n <= MAX_OFFSET_MINUTES;

type Scenario =
  | { now: number; target: Target; timing: { kind: "offset"; offsetMinutes: number } }
  | { now: number; target: Target; timing: { kind: "absolute"; atMs: number } };

const scenarioArb: fc.Arbitrary<Scenario> = nowArb.chain((now) =>
  fc.oneof(
    fc.tuple(targetArb(now), offsetArb).map(
      ([target, offsetMinutes]): Scenario => ({
        now,
        target,
        timing: { kind: "offset", offsetMinutes },
      })
    ),
    fc.tuple(targetArb(now), deltaArb).map(
      ([target, delta]): Scenario => ({
        now,
        target,
        timing: { kind: "absolute", atMs: now + delta },
      })
    )
  )
);

// Feature: student-digital-notebook, Property 22: Reminder future-time rule
// Validates: Requirements 13.1, 13.2, 13.4, 13.5, 20.7, 20.8
describe("Property 22: Reminder future-time rule", () => {
  it("succeeds iff the resolved time is strictly after now and inputs are valid", () => {
    fc.assert(
      fc.property(scenarioArb, (s) => {
        const timing: ReminderTiming =
          s.timing.kind === "offset"
            ? { kind: "offset", offsetMinutes: s.timing.offsetMinutes }
            : { kind: "absolute", at: iso(s.timing.atMs) };

        const result = resolve(s.now, s.target.type, s.target.due, timing);

        // Independent oracle.
        let expectedMs: number | null;
        let expectedOffset: number | null;
        if (s.timing.kind === "offset") {
          const valid = isValidOffset(s.timing.offsetMinutes) && s.target.dueMs !== null;
          expectedMs = valid ? s.target.dueMs! - s.timing.offsetMinutes * MINUTE : null;
          expectedOffset = s.timing.offsetMinutes;
        } else {
          expectedMs = s.timing.atMs;
          expectedOffset = null;
        }
        const shouldSucceed = expectedMs !== null && expectedMs > s.now;

        expect(result.ok).toBe(shouldSucceed);
        if (result.ok) {
          expect(result.value.remindAt.getTime()).toBe(expectedMs);
          expect(result.value.remindAt.getTime()).toBeGreaterThan(s.now);
          expect(result.value.offsetMinutes).toBe(expectedOffset);
        } else {
          expect(result).not.toHaveProperty("value");
          expect(result.error.code).toBe("validation");
        }
      })
    );
  });

  it("does not mutate its inputs", () => {
    const now = new Date(BASE);
    const timing: ReminderTiming = { kind: "offset", offsetMinutes: 30 };
    const frozen = Object.freeze({ ...timing });
    const nowMs = now.getTime();
    resolveReminderTime({ now, targetType: "event", due: iso(BASE + DAY), timing: frozen });
    expect(now.getTime()).toBe(nowMs);
    expect(timing).toEqual({ kind: "offset", offsetMinutes: 30 });
  });

  it("rejects a reminder exactly equal to now (R13.2)", () => {
    const r = resolve(BASE, "event", iso(BASE + DAY), { kind: "absolute", at: iso(BASE) });
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.error.code).toBe("validation");
      expect(r.error.message).toBe(FUTURE);
      expect(r.error.field).toBe("timing");
    }
  });

  it("accepts a reminder one millisecond after now (R13.1)", () => {
    const r = resolve(BASE, "event", null, { kind: "absolute", at: iso(BASE + 1) });
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.value.remindAt.getTime()).toBe(BASE + 1);
      expect(r.value.offsetMinutes).toBeNull();
    }
  });

  it("rejects a reminder one millisecond before now", () => {
    expect(resolve(BASE, "task", null, { kind: "absolute", at: iso(BASE - 1) }).ok).toBe(false);
  });

  it("rejects an offset reminder on a goal even if the offset is fine (R20.7)", () => {
    const r = resolve(BASE, "goal", iso(BASE + DAY), { kind: "offset", offsetMinutes: 10 });
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.error.message).toBe(NO_DUE);
      expect(r.error.field).toBe("timing");
    }
  });

  it("accepts a future absolute reminder on a goal (R20.7)", () => {
    const r = resolve(BASE, "goal", null, { kind: "absolute", at: iso(BASE + MINUTE) });
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.value.remindAt.toISOString()).toBe(iso(BASE + MINUTE));
  });

  it("rejects a past or equal absolute reminder on a goal with the future message (R20.8)", () => {
    for (const at of [iso(BASE), iso(BASE - MINUTE)]) {
      const r = resolve(BASE, "goal", null, { kind: "absolute", at });
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.error.message).toBe(FUTURE);
    }
  });

  it("task due 2027-03-10 with a 1440-minute offset reminds at 2027-03-09T00:00:00.000Z", () => {
    const now = Date.parse("2027-03-01T00:00:00.000Z");
    const r = resolve(now, "task", "2027-03-10", { kind: "offset", offsetMinutes: 1440 });
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.value.remindAt.toISOString()).toBe("2027-03-09T00:00:00.000Z");
      expect(r.value.offsetMinutes).toBe(1440);
    }
  });

  it("an event with offset 0 reminds at its start", () => {
    const start = iso(BASE + 5 * MINUTE);
    const r = resolve(BASE, "event", start, { kind: "offset", offsetMinutes: 0 });
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.value.remindAt.toISOString()).toBe(start);
      expect(r.value.offsetMinutes).toBe(0);
    }
  });

  it("an offset that lands exactly on now is rejected", () => {
    const r = resolve(BASE, "event", iso(BASE + 10 * MINUTE), {
      kind: "offset",
      offsetMinutes: 10,
    });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.message).toBe(FUTURE);
  });

  it("a task without a due date rejects an offset but accepts a future absolute time (R13.4)", () => {
    const offset = resolve(BASE, "task", null, { kind: "offset", offsetMinutes: 5 });
    expect(offset.ok).toBe(false);
    if (!offset.ok) {
      expect(offset.error.message).toBe(NO_DUE);
      expect(offset.error.field).toBe("timing");
    }
    expect(resolve(BASE, "task", undefined, { kind: "offset", offsetMinutes: 5 }).ok).toBe(false);
    expect(resolve(BASE, "task", null, { kind: "absolute", at: iso(BASE + DAY) }).ok).toBe(true);
  });

  it("reports an invalid offset before a missing due date", () => {
    for (const offsetMinutes of [-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, MAX_OFFSET_MINUTES + 1]) {
      const r = resolve(BASE, "goal", null, { kind: "offset", offsetMinutes });
      expect(r.ok).toBe(false);
      if (!r.ok) {
        expect(r.error.field).toBe("offsetMinutes");
        expect(r.error.message).not.toBe(NO_DUE);
      }
    }
  });

  it("reports a missing due date before the future rule", () => {
    const r = resolve(BASE, "task", null, { kind: "offset", offsetMinutes: 0 });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.message).toBe(NO_DUE);
  });

  it("accepts the maximum offset and rejects one more", () => {
    const due = iso(BASE + 400 * DAY);
    expect(
      resolve(BASE, "event", due, { kind: "offset", offsetMinutes: MAX_OFFSET_MINUTES }).ok
    ).toBe(true);
    const r = resolve(BASE, "event", due, {
      kind: "offset",
      offsetMinutes: MAX_OFFSET_MINUTES + 1,
    });
    expect(r.ok).toBe(false);
  });

  it("rejects an invalid absolute instant with field 'at'", () => {
    for (const at of ["", "garbage", "2027-02-30T10:00:00Z", "2030-01-01"]) {
      const r = resolve(BASE, "goal", null, { kind: "absolute", at });
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.error.field).toBe("at");
    }
  });

  it("handles malformed input without throwing", () => {
    const bad = [
      undefined,
      null,
      "x",
      42,
      {},
      { kind: "offset" },
      { kind: "offset", offsetMinutes: "5" },
      { kind: "absolute" },
      { kind: "absolute", at: 5 },
      { kind: "other" },
    ] as unknown as ReminderTiming[];
    for (const timing of bad) {
      const r = resolve(BASE, "event", iso(BASE + DAY), timing);
      expect(r.ok).toBe(false);
    }
  });
});

// ---------------------------------------------------------------------------
// parseReminderInstant
// ---------------------------------------------------------------------------

describe("parseReminderInstant", () => {
  it("parses valid forms with Z and numeric offsets", () => {
    expect(parseReminderInstant("2027-03-10T10:00Z")?.toISOString()).toBe(
      "2027-03-10T10:00:00.000Z"
    );
    expect(parseReminderInstant("2027-03-10T10:00:30Z")?.toISOString()).toBe(
      "2027-03-10T10:00:30.000Z"
    );
    expect(parseReminderInstant("2027-03-10T10:00:30.5Z")?.getTime()).toBe(
      Date.parse("2027-03-10T10:00:30.500Z")
    );
    expect(parseReminderInstant("2027-03-10T10:00:30.123Z")?.toISOString()).toBe(
      "2027-03-10T10:00:30.123Z"
    );
    expect(parseReminderInstant("2027-03-10T10:00:00+02:00")?.toISOString()).toBe(
      "2027-03-10T08:00:00.000Z"
    );
    expect(parseReminderInstant("2027-03-10T10:00:00-05:30")?.toISOString()).toBe(
      "2027-03-10T15:30:00.000Z"
    );
    expect(parseReminderInstant("2028-02-29T00:00:00Z")?.toISOString()).toBe(
      "2028-02-29T00:00:00.000Z"
    );
  });

  it("round-trips toISOString output", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: Date.UTC(100, 0, 1) + 0, max: Date.parse("9999-12-31T23:59:59.999Z") }),
        (ms) => {
          expect(parseReminderInstant(new Date(ms).toISOString())?.getTime()).toBe(ms);
        }
      )
    );
  });

  it("rejects invalid dates and times", () => {
    const bad = [
      "2027-02-30T10:00:00Z",
      "2027-02-29T10:00:00Z",
      "2027-13-01T10:00:00Z",
      "2027-00-10T10:00:00Z",
      "2027-03-10T24:00:00Z",
      "2027-03-10T10:60:00Z",
      "2027-03-10T10:00:60Z",
      "2027-03-10T10:00:00+24:00",
      "2027-03-10T10:00:00+02:60",
      "0099-03-10T10:00:00Z",
    ];
    for (const s of bad) expect(parseReminderInstant(s)).toBeNull();
  });

  it("rejects dates without time, missing zone, garbage and empty strings", () => {
    const bad = [
      "2027-03-10",
      "2027-03-10T10:00",
      "2027-03-10T10:00:00",
      "2027-03-10 10:00:00Z",
      "2027-03-10T10:00:00.Z",
      "2027-03-10T10:00:00.1234Z",
      "2027-03-10T10:00:00+0200",
      " 2027-03-10T10:00:00Z",
      "garbage",
      "",
    ];
    for (const s of bad) expect(parseReminderInstant(s)).toBeNull();
  });

  it("returns null for non-string input", () => {
    for (const v of [undefined, null, 5, {}, Number.NaN]) {
      expect(parseReminderInstant(v as unknown as string)).toBeNull();
    }
  });
});

// ---------------------------------------------------------------------------
// dueInstant
// ---------------------------------------------------------------------------

describe("dueInstant", () => {
  it("treats a task due date as the start of that day in UTC", () => {
    expect(dueInstant("task", "2027-03-10")?.toISOString()).toBe("2027-03-10T00:00:00.000Z");
  });

  it("uses an event's start instant", () => {
    expect(dueInstant("event", "2027-03-10T09:30:00+01:00")?.toISOString()).toBe(
      "2027-03-10T08:30:00.000Z"
    );
  });

  it("returns null for goals regardless of value", () => {
    expect(dueInstant("goal", "2027-03-10")).toBeNull();
    expect(dueInstant("goal", "2027-03-10T09:30:00Z")).toBeNull();
    expect(dueInstant("goal", null)).toBeNull();
  });

  it("returns null when absent or invalid", () => {
    expect(dueInstant("task", null)).toBeNull();
    expect(dueInstant("task", undefined)).toBeNull();
    expect(dueInstant("task", "")).toBeNull();
    expect(dueInstant("task", "2027-02-30")).toBeNull();
    expect(dueInstant("task", "soon")).toBeNull();
    expect(dueInstant("event", null)).toBeNull();
    expect(dueInstant("event", "2027-03-10")).toBeNull();
    expect(dueInstant("event", "nonsense")).toBeNull();
    expect(dueInstant("event", 5 as unknown as string)).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// isFutureTime
// ---------------------------------------------------------------------------

describe("isFutureTime", () => {
  it("is true only when strictly after now", () => {
    const now = new Date(BASE);
    expect(isFutureTime(new Date(BASE + 1), now)).toBe(true);
    expect(isFutureTime(new Date(BASE), now)).toBe(false);
    expect(isFutureTime(new Date(BASE - 1), now)).toBe(false);
  });

  it("agrees with comparison for any pair of instants", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: -1e13, max: 1e13 }),
        fc.integer({ min: -1e13, max: 1e13 }),
        (a, b) => {
          expect(isFutureTime(new Date(a), new Date(b))).toBe(a > b);
        }
      )
    );
  });

  it("is false for invalid dates", () => {
    expect(isFutureTime(new Date(Number.NaN), new Date(BASE))).toBe(false);
    expect(isFutureTime(new Date(BASE), new Date(Number.NaN))).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// offsetFromDue
// ---------------------------------------------------------------------------

describe("offsetFromDue", () => {
  it("returns whole minutes before the due instant", () => {
    const due = new Date(BASE);
    expect(offsetFromDue(new Date(BASE - 90 * MINUTE), due)).toBe(90);
    expect(offsetFromDue(new Date(BASE), due)).toBe(0);
  });

  it("returns null when after the due instant or off a minute boundary", () => {
    const due = new Date(BASE);
    expect(offsetFromDue(new Date(BASE + 1), due)).toBeNull();
    expect(offsetFromDue(new Date(BASE - MINUTE - 1), due)).toBeNull();
    expect(offsetFromDue(new Date(BASE - 1), due)).toBeNull();
  });

  it("returns null for invalid dates", () => {
    expect(offsetFromDue(new Date(Number.NaN), new Date(BASE))).toBeNull();
    expect(offsetFromDue(new Date(BASE), new Date(Number.NaN))).toBeNull();
  });

  it("inverts resolveReminderTime for offset timing", () => {
    fc.assert(
      fc.property(fc.integer({ min: 0, max: MAX_OFFSET_MINUTES }), (offset) => {
        const due = new Date(BASE + 400 * DAY);
        const r = resolveReminderTime({
          now: new Date(BASE),
          targetType: "event",
          due: due.toISOString(),
          timing: { kind: "offset", offsetMinutes: offset },
        });
        expect(r.ok).toBe(true);
        if (r.ok) expect(offsetFromDue(r.value.remindAt, due)).toBe(offset);
      })
    );
  });
});
