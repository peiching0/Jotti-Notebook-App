import { describe, it, expect } from "vitest";
import * as fc from "fast-check";
import {
  MAX_RETRY_ATTEMPTS,
  canRetry,
  hasPendingChange,
  initialRetryState,
  nextRetryState,
  type RetryState,
} from "./retry";

// Feature: student-digital-notebook, Property 14: Offline retry bound
// Validates: Requirements 9.4, 9.5
describe("Property 14: Offline retry bound", () => {
  it("retries at most 5 times, stops on success, and stops after exhaustion", () => {
    fc.assert(
      fc.property(fc.array(fc.boolean(), { minLength: 0, maxLength: 12 }), (outcomes) => {
        let state: RetryState = nextRetryState(initialRetryState, { type: "save_failed_offline" });
        let attempts = 0;

        for (const succeeded of outcomes) {
          if (!canRetry(state)) break;
          attempts++;
          state = nextRetryState(state, succeeded ? { type: "save_succeeded" } : { type: "retry_failed" });
        }

        expect(attempts).toBeLessThanOrEqual(MAX_RETRY_ATTEMPTS);

        const firstSuccess = outcomes.indexOf(true);
        if (firstSuccess !== -1 && firstSuccess < MAX_RETRY_ATTEMPTS) {
          expect(attempts).toBe(firstSuccess + 1);
          expect(state).toEqual({ phase: "idle" });
          expect(canRetry(state)).toBe(false);
          expect(hasPendingChange(state)).toBe(false);
        } else if (outcomes.length >= MAX_RETRY_ATTEMPTS) {
          // The first 5 outcomes are all failures.
          expect(attempts).toBe(MAX_RETRY_ATTEMPTS);
          expect(state).toEqual({ phase: "exhausted", retriesUsed: MAX_RETRY_ATTEMPTS });
          expect(canRetry(state)).toBe(false);
          expect(hasPendingChange(state)).toBe(true);

          // No further retries become possible via retry_failed.
          let extra = state;
          for (let i = 0; i < 3; i++) {
            extra = nextRetryState(extra, { type: "retry_failed" });
            expect(canRetry(extra)).toBe(false);
          }
          expect(extra).toEqual(state);
        } else {
          // Fewer than 5 outcomes, all failures: still waiting with a matching count.
          expect(attempts).toBe(outcomes.length);
          expect(state).toEqual({ phase: "waiting", retriesUsed: outcomes.length });
          expect(canRetry(state)).toBe(true);
        }
      }),
    );
  });
});

describe("retry state transitions", () => {
  it("starts idle with nothing pending", () => {
    expect(initialRetryState).toEqual({ phase: "idle" });
    expect(canRetry(initialRetryState)).toBe(false);
    expect(hasPendingChange(initialRetryState)).toBe(false);
  });

  it("exhausted + save_failed_offline -> waiting(0)", () => {
    const exhausted: RetryState = { phase: "exhausted", retriesUsed: MAX_RETRY_ATTEMPTS };
    expect(nextRetryState(exhausted, { type: "save_failed_offline" })).toEqual({
      phase: "waiting",
      retriesUsed: 0,
    });
  });

  it("waiting is unchanged by another save_failed_offline", () => {
    const waiting: RetryState = { phase: "waiting", retriesUsed: 3 };
    expect(nextRetryState(waiting, { type: "save_failed_offline" })).toEqual(waiting);
  });

  it("retry_failed on idle stays idle", () => {
    expect(nextRetryState(initialRetryState, { type: "retry_failed" })).toEqual({ phase: "idle" });
  });

  it("save_succeeded clears any state", () => {
    const states: RetryState[] = [
      { phase: "idle" },
      { phase: "waiting", retriesUsed: 2 },
      { phase: "exhausted", retriesUsed: MAX_RETRY_ATTEMPTS },
    ];
    for (const s of states) {
      expect(nextRetryState(s, { type: "save_succeeded" })).toEqual({ phase: "idle" });
    }
  });

  it("does not mutate the input state", () => {
    const states: RetryState[] = [
      Object.freeze({ phase: "idle" }) as RetryState,
      Object.freeze({ phase: "waiting", retriesUsed: 4 }) as RetryState,
      Object.freeze({ phase: "exhausted", retriesUsed: MAX_RETRY_ATTEMPTS }) as RetryState,
    ];
    const snapshots = states.map((s) => ({ ...s }));
    for (const s of states) {
      nextRetryState(s, { type: "save_failed_offline" });
      nextRetryState(s, { type: "retry_failed" });
      nextRetryState(s, { type: "save_succeeded" });
    }
    expect(states).toEqual(snapshots);
  });
});
