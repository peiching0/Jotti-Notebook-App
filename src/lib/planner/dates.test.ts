import { describe, it, expect } from "vitest";
import * as fc from "fast-check";
import {
  addDays,
  compareDates,
  dayRange,
  daysBetween,
  daysRemaining,
  eachDate,
  fromDayNumber,
  isFutureExamDate,
  isPlainDate,
  isWithin,
  monthRange,
  todayUtc,
  toDayNumber,
  weekday,
  weekRange,
} from "./dates";

/** Independent oracle: epoch day from y/m/d via Date.UTC. */
const epochDay = (y: number, m: number, d: number) => Date.UTC(y, m - 1, d) / 86_400_000;
const pad = (n: number, w = 2) => String(n).padStart(w, "0");

/** Wide valid dates incl. leap days and year boundaries. */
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

const INVALID = ["2027-02-29", "2027-13-01", "2027-1-1", "", "tomorrow", "2027-00-10", "2027-04-31", "0999-12-31", "2027-03-08T00:00:00Z"];

describe("isPlainDate", () => {
  it("accepts valid dates incl. leap day and year bounds", () => {
    for (const d of ["2028-02-29", "1000-01-01", "9999-12-31", "2027-03-08"]) {
      expect(isPlainDate(d)).toBe(true);
    }
  });

  it("rejects invalid values", () => {
    for (const d of INVALID) expect(isPlainDate(d)).toBe(false);
    expect(isPlainDate(20270308)).toBe(false);
    expect(isPlainDate(null)).toBe(false);
    expect(isPlainDate(undefined)).toBe(false);
  });
});

describe("invalid dates throw RangeError", () => {
  it.each(INVALID)("%j", (bad) => {
    expect(() => toDayNumber(bad)).toThrow(RangeError);
    expect(() => addDays(bad, 1)).toThrow(RangeError);
    expect(() => daysBetween(bad, "2027-03-08")).toThrow(RangeError);
    expect(() => daysBetween("2027-03-08", bad)).toThrow(RangeError);
    expect(() => weekday(bad)).toThrow(RangeError);
    expect(() => weekRange(bad)).toThrow(RangeError);
    expect(() => dayRange(bad)).toThrow(RangeError);
    expect(() => monthRange(bad)).toThrow(RangeError);
    expect(() => eachDate({ from: bad, to: "2027-03-08" })).toThrow(RangeError);
    expect(() => daysRemaining(bad, "2027-03-08")).toThrow(RangeError);
    expect(isFutureExamDate(bad, "2027-03-08")).toBe(false);
    expect(isFutureExamDate("2027-03-09", bad)).toBe(false);
  });

  it("rejects non-integer days and day numbers", () => {
    expect(() => addDays("2027-03-08", 1.5)).toThrow(RangeError);
    expect(() => fromDayNumber(0.5)).toThrow(RangeError);
    expect(() => fromDayNumber(Number.NaN)).toThrow(RangeError);
  });

  it("throws when the result leaves years 1000-9999", () => {
    expect(() => addDays("1000-01-01", -1)).toThrow(RangeError);
    expect(() => addDays("9999-12-31", 1)).toThrow(RangeError);
    expect(addDays("9999-12-31", 0)).toBe("9999-12-31");
  });
});

describe("toDayNumber / fromDayNumber", () => {
  it("epoch is day 0", () => {
    expect(toDayNumber("1970-01-01")).toBe(0);
    expect(toDayNumber("1970-01-02")).toBe(1);
    expect(toDayNumber("1969-12-31")).toBe(-1);
    expect(fromDayNumber(0)).toBe("1970-01-01");
  });

  it("round trips", () => {
    fc.assert(
      fc.property(wideDate, (date) => {
        expect(fromDayNumber(toDayNumber(date))).toBe(date);
      })
    );
    fc.assert(
      fc.property(fc.integer({ min: -10_000, max: 40_000 }), (n) => {
        expect(toDayNumber(fromDayNumber(n))).toBe(n);
      })
    );
  });
});

describe("addDays", () => {
  it("crosses month and year boundaries", () => {
    expect(addDays("2027-01-31", 1)).toBe("2027-02-01");
    expect(addDays("2027-12-31", 1)).toBe("2028-01-01");
    expect(addDays("2028-01-01", -1)).toBe("2027-12-31");
    expect(addDays("2028-02-28", 1)).toBe("2028-02-29");
    expect(addDays("2027-02-28", 1)).toBe("2027-03-01");
    expect(addDays("2027-03-01", -1)).toBe("2027-02-28");
    expect(addDays("2027-03-08", 0)).toBe("2027-03-08");
    expect(addDays("2027-03-08", -365)).toBe("2026-03-08");
  });

  it("agrees with daysBetween", () => {
    fc.assert(
      fc.property(wideDate, fc.integer({ min: -2000, max: 2000 }), (date, n) => {
        expect(daysBetween(date, addDays(date, n))).toBe(n);
      })
    );
  });
});

describe("daysBetween / compareDates / isWithin", () => {
  it("daysBetween examples", () => {
    expect(daysBetween("2027-03-08", "2027-03-08")).toBe(0);
    expect(daysBetween("2027-03-08", "2027-03-15")).toBe(7);
    expect(daysBetween("2027-03-15", "2027-03-08")).toBe(-7);
    expect(daysBetween("2027-12-31", "2028-01-01")).toBe(1);
    expect(daysBetween("2027-01-01", "2028-01-01")).toBe(365);
    expect(daysBetween("2028-01-01", "2029-01-01")).toBe(366);
  });

  it("compareDates", () => {
    expect(compareDates("2027-03-08", "2027-03-09")).toBe(-1);
    expect(compareDates("2027-03-09", "2027-03-08")).toBe(1);
    expect(compareDates("2027-03-08", "2027-03-08")).toBe(0);
  });

  it("compareDates agrees with day numbers", () => {
    fc.assert(
      fc.property(wideDate, wideDate, (a, b) => {
        expect(compareDates(a, b)).toBe(Math.sign(toDayNumber(a) - toDayNumber(b)));
      })
    );
  });

  it("isWithin is inclusive at both ends", () => {
    const r = { from: "2027-03-01", to: "2027-03-07" };
    expect(isWithin("2027-03-01", r)).toBe(true);
    expect(isWithin("2027-03-07", r)).toBe(true);
    expect(isWithin("2027-02-28", r)).toBe(false);
    expect(isWithin("2027-03-08", r)).toBe(false);
  });
});

describe("todayUtc", () => {
  it("uses the UTC date regardless of local time", () => {
    expect(todayUtc(new Date("2027-03-08T00:00:00.000Z"))).toBe("2027-03-08");
    expect(todayUtc(new Date("2027-03-08T23:59:59.999Z"))).toBe("2027-03-08");
    expect(todayUtc(new Date("2027-03-09T00:00:00.000Z"))).toBe("2027-03-09");
    expect(isPlainDate(todayUtc())).toBe(true);
  });
});

describe("weekday / weekRange / dayRange", () => {
  it("weekday", () => {
    expect(weekday("1970-01-01")).toBe(4); // Thursday
    expect(weekday("2027-03-07")).toBe(0); // Sunday
    expect(weekday("2027-03-08")).toBe(1); // Monday
    expect(weekday("1969-12-28")).toBe(0); // Sunday, before epoch
  });

  it("weekday agrees with Date.getUTCDay", () => {
    fc.assert(
      fc.property(wideDate, (date) => {
        expect(weekday(date)).toBe(new Date(`${date}T00:00:00Z`).getUTCDay());
      })
    );
  });

  it("weekRange for Monday, Wednesday and Sunday", () => {
    const week = { from: "2027-03-01", to: "2027-03-07" };
    expect(weekRange("2027-03-01")).toEqual(week); // Monday
    expect(weekRange("2027-03-03")).toEqual(week); // Wednesday
    expect(weekRange("2027-03-07")).toEqual(week); // Sunday
    expect(weekRange("2027-03-08")).toEqual({ from: "2027-03-08", to: "2027-03-14" });
  });

  it("weekRange crosses month and year boundaries", () => {
    expect(weekRange("2027-12-31")).toEqual({ from: "2027-12-27", to: "2028-01-02" });
    expect(weekRange("2027-03-31")).toEqual({ from: "2027-03-29", to: "2027-04-04" });
  });

  it("weekRange is a Monday-Sunday span containing the date", () => {
    fc.assert(
      fc.property(wideDate, (date) => {
        const r = weekRange(date);
        expect(weekday(r.from)).toBe(1);
        expect(weekday(r.to)).toBe(0);
        expect(daysBetween(r.from, r.to)).toBe(6);
        expect(isWithin(date, r)).toBe(true);
      })
    );
  });

  it("dayRange", () => {
    expect(dayRange("2027-03-08")).toEqual({ from: "2027-03-08", to: "2027-03-08" });
  });
});

describe("monthRange", () => {
  it("handles February in leap and non-leap years", () => {
    expect(monthRange("2028-02-10")).toEqual({ from: "2028-02-01", to: "2028-02-29" });
    expect(monthRange("2027-02-10")).toEqual({ from: "2027-02-01", to: "2027-02-28" });
    expect(monthRange("2100-02-10")).toEqual({ from: "2100-02-01", to: "2100-02-28" });
  });

  it("handles 30/31-day months", () => {
    expect(monthRange("2027-04-15")).toEqual({ from: "2027-04-01", to: "2027-04-30" });
    expect(monthRange("2027-12-31")).toEqual({ from: "2027-12-01", to: "2027-12-31" });
  });

  it("contains the date and the next day after `to` is the 1st of the next month", () => {
    fc.assert(
      fc.property(wideDate, (date) => {
        const r = monthRange(date);
        expect(isWithin(date, r)).toBe(true);
        expect(r.from.endsWith("-01")).toBe(true);
        expect(addDays(r.to, 1).endsWith("-01")).toBe(true);
      })
    );
  });
});

describe("eachDate", () => {
  it("lists dates inclusively", () => {
    expect(eachDate({ from: "2027-02-27", to: "2027-03-02" })).toEqual([
      "2027-02-27",
      "2027-02-28",
      "2027-03-01",
      "2027-03-02",
    ]);
    expect(eachDate({ from: "2027-03-08", to: "2027-03-08" })).toEqual(["2027-03-08"]);
  });

  it("returns an empty list for an inverted range", () => {
    expect(eachDate({ from: "2027-03-09", to: "2027-03-08" })).toEqual([]);
  });

  it("caps at 400 days", () => {
    expect(eachDate({ from: "2027-01-01", to: addDays("2027-01-01", 399) })).toHaveLength(400);
    expect(() => eachDate({ from: "2027-01-01", to: addDays("2027-01-01", 400) })).toThrow(RangeError);
  });
});

// Feature: student-digital-notebook, Property 38: Exam countdown days-remaining
// Validates: Requirements 19.7, 19.8
describe("Property 38: exam countdown days-remaining", () => {
  const parts = (d: string) => [Number(d.slice(0, 4)), Number(d.slice(5, 7)), Number(d.slice(8, 10))] as const;

  it("future iff strictly after today; days remaining equals the whole-day difference", () => {
    fc.assert(
      fc.property(wideDate, wideDate, (examDate, today) => {
        const oracle = epochDay(...parts(examDate)) - epochDay(...parts(today));
        expect(daysRemaining(examDate, today)).toBe(oracle);
        const future = isFutureExamDate(examDate, today);
        expect(future).toBe(oracle > 0);
        if (future) expect(daysRemaining(examDate, today)).toBeGreaterThanOrEqual(1);
      })
    );
  });

  it("equal dates give 0 and are not future", () => {
    fc.assert(
      fc.property(wideDate, (date) => {
        expect(daysRemaining(date, date)).toBe(0);
        expect(isFutureExamDate(date, date)).toBe(false);
      })
    );
  });

  it("examples around leap days and year boundaries", () => {
    expect(daysRemaining("2028-03-01", "2028-02-28")).toBe(2);
    expect(daysRemaining("2027-03-01", "2027-02-28")).toBe(1);
    expect(daysRemaining("2028-01-01", "2027-12-31")).toBe(1);
    expect(isFutureExamDate("2028-01-01", "2027-12-31")).toBe(true);
    expect(isFutureExamDate("2027-12-31", "2028-01-01")).toBe(false);
    expect(daysRemaining("2027-03-01", "2027-03-08")).toBe(-7);
  });
});
