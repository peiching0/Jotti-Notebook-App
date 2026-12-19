import { describe, expect, it } from "vitest";
import {
  ALL_DONE_MESSAGES,
  FIRST_NOTE_MESSAGE,
  MOTIVATIONAL_MESSAGES,
  pickMotivationalMessage,
} from "./messages";

const dates = Array.from({ length: 120 }, (_, i) =>
  new Date(Date.UTC(2026, 0, 1) + i * 86_400_000).toISOString().slice(0, 10)
);

describe("messages", () => {
  it("has at least 12 non-empty motivational messages and 2 all-done messages", () => {
    expect(MOTIVATIONAL_MESSAGES.length).toBeGreaterThanOrEqual(12);
    expect(ALL_DONE_MESSAGES).toHaveLength(2);
    for (const m of [...MOTIVATIONAL_MESSAGES, ...ALL_DONE_MESSAGES]) {
      expect(typeof m).toBe("string");
      expect(m.trim().length).toBeGreaterThan(0);
    }
  });

  it("prompts to create the first note", () => {
    expect(FIRST_NOTE_MESSAGE).toBe("Create your first note to get started.");
  });

  it("is deterministic per date", () => {
    for (const d of dates) {
      expect(pickMotivationalMessage(d, 40)).toBe(pickMotivationalMessage(d, 40));
      expect(pickMotivationalMessage(d, null)).toBe(pickMotivationalMessage(d, 0));
    }
  });

  it("always picks from the list and cycles through many messages across dates", () => {
    const seen = new Set(dates.map((d) => pickMotivationalMessage(d, 50)));
    for (const m of seen) expect(MOTIVATIONAL_MESSAGES).toContain(m);
    expect(seen.size).toBe(MOTIVATIONAL_MESSAGES.length);
  });

  it("picks an all-done message at 100% and only then", () => {
    const seen = new Set(dates.map((d) => pickMotivationalMessage(d, 100)));
    for (const m of seen) expect(ALL_DONE_MESSAGES).toContain(m);
    expect(seen.size).toBe(ALL_DONE_MESSAGES.length);
    for (const d of dates) {
      expect(ALL_DONE_MESSAGES).not.toContain(pickMotivationalMessage(d, 99));
    }
  });
});
