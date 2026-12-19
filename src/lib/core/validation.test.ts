import { describe, it, expect } from "vitest";
import * as fc from "fast-check";
import {
  validateTrimmedLength,
  isValidCalendarDate,
  isValidUrl,
  isValidColorCode,
  isValidPriority,
  isValidProgress,
  PRIORITIES,
} from "./validation";
import { isOk } from "./result";

// Feature: student-digital-notebook, Property 3: Trimmed-length validation
// Validates: Requirements 1.2, 2.1, 2.2, 2.3, 2.4, 2.8, 5.1, 5.2, 6.3, 7.3,
// 12.1, 12.2, 12.3, 12.4, 15.1, 15.2, 15.3, 17.1, 17.2, 17.5, 19.1, 19.2,
// 20.1, 20.2, 21.3, 21.4, 21.6, 21.7
describe("Property 3: Trimmed-length validation", () => {
  it("accepts iff trimmed length is within [lo, hi] and stores the trimmed value", () => {
    fc.assert(
      fc.property(
        fc.string(),
        fc.nat(50),
        fc.nat(200),
        (raw, a, b) => {
          const lo = Math.min(a, b);
          const hi = Math.max(a, b);
          const result = validateTrimmedLength(raw, "field", lo, hi);
          const trimmedLen = raw.trim().length;
          const shouldAccept = trimmedLen >= lo && trimmedLen <= hi;

          expect(isOk(result)).toBe(shouldAccept);
          if (isOk(result)) {
            // When accepted the stored value equals the trimmed input.
            expect(result.value).toBe(raw.trim());
          }
        }
      )
    );
  });

  it("treats lo = 0 as permitting empty/whitespace values", () => {
    fc.assert(
      fc.property(fc.stringOf(fc.constantFrom(" ", "\t", "\n")), (ws) => {
        const result = validateTrimmedLength(ws, "field", 0, 100);
        expect(isOk(result)).toBe(true);
      })
    );
  });
});

// Feature: student-digital-notebook, Property 6: Valid-date acceptance
// Validates: Requirements 5.4, 6.1, 19.2
describe("Property 6: Valid-date acceptance", () => {
  it("accepts real calendar dates and rejects rollover/invalid ones", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1970, max: 2100 }),
        fc.integer({ min: 1, max: 12 }),
        fc.integer({ min: 1, max: 31 }),
        (year, month, day) => {
          const iso = `${year}-${String(month).padStart(2, "0")}-${String(
            day
          ).padStart(2, "0")}`;
          const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
          const isReal = day <= daysInMonth;
          expect(isValidCalendarDate(iso)).toBe(isReal);
        }
      )
    );
  });

  it("rejects clearly non-date strings", () => {
    fc.assert(
      fc.property(
        fc.string().filter((s) => !/\d{4}-\d{2}-\d{2}/.test(s) && Number.isNaN(new Date(s).getTime())),
        (s) => {
          expect(isValidCalendarDate(s)).toBe(false);
        }
      )
    );
  });
});

// Feature: student-digital-notebook, Property 26: Link URL validity
// Validates: Requirements 15.7
describe("Property 26: Link URL validity", () => {
  it("accepts absolute URLs with protocol and host", () => {
    fc.assert(
      fc.property(fc.webUrl(), (url) => {
        expect(isValidUrl(url)).toBe(true);
      })
    );
  });

  it("rejects empty/whitespace and bare words", () => {
    expect(isValidUrl("")).toBe(false);
    expect(isValidUrl("   ")).toBe(false);
    expect(isValidUrl("not a url")).toBe(false);
    expect(isValidUrl("justtext")).toBe(false);
  });
});

// Feature: student-digital-notebook, Property 29: Subject color validity
// Validates: Requirements 17.3, 17.4
describe("Property 29: Subject color validity", () => {
  it("accepts #RGB and #RRGGBB hex codes", () => {
    fc.assert(
      fc.property(
        fc.hexaString({ minLength: 6, maxLength: 6 }),
        (hex) => {
          expect(isValidColorCode(`#${hex}`)).toBe(true);
        }
      )
    );
  });

  it("rejects malformed color values", () => {
    expect(isValidColorCode("red")).toBe(false);
    expect(isValidColorCode("#12")).toBe(false);
    expect(isValidColorCode("#12345")).toBe(false);
    expect(isValidColorCode("123456")).toBe(false);
    expect(isValidColorCode("#GGGGGG")).toBe(false);
  });
});

// Feature: student-digital-notebook, Property 36: Priority enum validity
// Validates: Requirements 19.4, 19.5
describe("Property 36: Priority enum validity", () => {
  it("accepts exactly Low/Medium/High", () => {
    for (const p of PRIORITIES) {
      expect(isValidPriority(p)).toBe(true);
    }
  });

  it("rejects any other string", () => {
    fc.assert(
      fc.property(
        fc.string().filter((s) => !(PRIORITIES as readonly string[]).includes(s)),
        (s) => {
          expect(isValidPriority(s)).toBe(false);
        }
      )
    );
  });

  it("validates progress bounds 0-100 integers", () => {
    fc.assert(
      fc.property(fc.integer(), (n) => {
        expect(isValidProgress(n)).toBe(n >= 0 && n <= 100);
      })
    );
  });
});
