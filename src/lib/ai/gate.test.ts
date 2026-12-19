import { describe, it, expect } from "vitest";
import fc from "fast-check";
import {
  AI_INPUT_EMPTY_MESSAGE,
  AI_INPUT_NOT_TEXT_MESSAGE,
  AI_INPUT_TOO_LONG_MESSAGE,
  checkAiInput,
  isWithinAiLimit,
} from "./gate";
import { AI_INPUT_MAX } from "./types";

const whitespaceHeavy = fc
  .array(fc.constantFrom(" ", "\t", "\n", "\r\n", "\u00a0", "\u3000", "a", "b", "é"), { maxLength: 40 })
  .map((parts) => parts.join(""));

const padding = fc
  .array(fc.constantFrom(" ", "\t", "\n", "\u00a0"), { maxLength: 6 })
  .map((parts) => parts.join(""));

// Feature: student-digital-notebook, Property 32: AI input gate without side effects
// Validates: Requirements 18.12, 18.13, 18.14
describe("Property 32: AI input gate (gate part)", () => {
  it("accepts iff the trimmed length is within [1, 100000] and returns the trimmed text", () => {
    fc.assert(
      fc.property(fc.oneof(fc.string({ maxLength: 60 }), whitespaceHeavy), (raw) => {
        const result = checkAiInput(raw);
        const trimmed = raw.trim();
        if (trimmed.length >= 1 && trimmed.length <= AI_INPUT_MAX) {
          expect(result).toEqual({ ok: true, value: trimmed });
        } else {
          expect(result.ok).toBe(false);
        }
      }),
      { numRuns: 100 }
    );
  });

  it("rejects empty and whitespace-only input with the empty message", () => {
    fc.assert(
      fc.property(padding, (raw) => {
        const result = checkAiInput(raw);
        expect(result).toEqual({
          ok: false,
          error: { code: "validation", message: AI_INPUT_EMPTY_MESSAGE, field: "input" },
        });
      }),
      { numRuns: 100 }
    );
  });

  it("applies the limit to the trimmed length, around the boundary", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: AI_INPUT_MAX - 3, max: AI_INPUT_MAX + 3 }),
        padding,
        padding,
        (length, left, right) => {
          const core = "a".repeat(length);
          const result = checkAiInput(`${left}${core}${right}`);
          if (length <= AI_INPUT_MAX) {
            expect(result).toEqual({ ok: true, value: core });
          } else {
            expect(result).toEqual({
              ok: false,
              error: { code: "validation", message: AI_INPUT_TOO_LONG_MESSAGE, field: "input" },
            });
          }
        }
      ),
      { numRuns: 100 }
    );
  });

  it("accepts 99,999 and exactly 100,000 characters, rejects 100,001", () => {
    expect(checkAiInput("x".repeat(99_999)).ok).toBe(true);
    expect(checkAiInput("x".repeat(100_000))).toEqual({ ok: true, value: "x".repeat(100_000) });
    const tooLong = checkAiInput("x".repeat(100_001));
    expect(tooLong.ok).toBe(false);
  });

  it("accepts 100,000 characters of content surrounded by whitespace", () => {
    const core = "y".repeat(100_000);
    const result = checkAiInput(`  \n\t${core}\n  `);
    expect(result).toEqual({ ok: true, value: core });
  });

  it("uses different messages for the empty and the too-long reasons", () => {
    const empty = checkAiInput("   ");
    const long = checkAiInput("z".repeat(100_001));
    expect(AI_INPUT_EMPTY_MESSAGE).not.toBe(AI_INPUT_TOO_LONG_MESSAGE);
    expect(empty.ok || empty.error.message).toBe(AI_INPUT_EMPTY_MESSAGE);
    expect(long.ok || long.error.message).toBe(AI_INPUT_TOO_LONG_MESSAGE);
  });

  it("counts UTF-16 code units, like String.length", () => {
    const emoji = "😀"; // 2 code units
    expect(emoji.length).toBe(2);
    expect(checkAiInput(emoji.repeat(50_000)).ok).toBe(true);
    expect(checkAiInput(emoji.repeat(50_001)).ok).toBe(false);
  });

  it("rejects non-string input", () => {
    for (const raw of [undefined, null, 5, {}, [], true]) {
      expect(checkAiInput(raw)).toEqual({
        ok: false,
        error: { code: "validation", message: AI_INPUT_NOT_TEXT_MESSAGE, field: "input" },
      });
    }
  });

  it("isWithinAiLimit checks 1..100000", () => {
    expect(isWithinAiLimit(0)).toBe(false);
    expect(isWithinAiLimit(1)).toBe(true);
    expect(isWithinAiLimit(100_000)).toBe(true);
    expect(isWithinAiLimit(100_001)).toBe(false);
    expect(isWithinAiLimit(-1)).toBe(false);
  });
});
