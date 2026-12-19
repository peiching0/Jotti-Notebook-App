/**
 * Pure retry-bound state machine for the offline sync outbox.
 *
 * Requirement 9.4: when a save fails because of a connectivity interruption,
 * the unsaved change is retained and the save is retried when connectivity
 * is restored.
 * Requirement 9.5: retries are limited to MAX_RETRY_ATTEMPTS. After that many
 * failed retries, automatic retrying stops and the UI reports that
 * synchronization has not completed.
 */

/** Maximum number of reconnect-triggered retries per pending change (Req 9.4, 9.5). */
export const MAX_RETRY_ATTEMPTS = 5;

export type RetryState =
  | { phase: "idle" } // nothing pending
  | { phase: "waiting"; retriesUsed: number } // change held locally; retriesUsed in 0..MAX_RETRY_ATTEMPTS-1
  | { phase: "exhausted"; retriesUsed: number }; // retriesUsed === MAX_RETRY_ATTEMPTS; no more automatic retries

export type RetryEvent =
  | { type: "save_failed_offline" } // a normal (non-retry) save attempt failed because of connectivity
  | { type: "retry_failed" } // a reconnect-triggered retry attempt failed
  | { type: "save_succeeded" }; // any attempt succeeded

export const initialRetryState: RetryState = { phase: "idle" };

/**
 * Computes the next state. Never mutates its input.
 *
 * - save_succeeded: any state -> idle (pending change cleared, Req 9.4).
 * - save_failed_offline: idle -> waiting(0); waiting(n) unchanged;
 *   exhausted -> waiting(0) (a fresh save gets a new retry budget).
 * - retry_failed: waiting(n) -> waiting(n+1), or exhausted once the
 *   budget is spent (Req 9.5); idle and exhausted are unchanged.
 */
export function nextRetryState(state: RetryState, event: RetryEvent): RetryState {
  switch (event.type) {
    case "save_succeeded":
      return { phase: "idle" };
    case "save_failed_offline":
      if (state.phase === "waiting") return { phase: "waiting", retriesUsed: state.retriesUsed };
      return { phase: "waiting", retriesUsed: 0 };
    case "retry_failed": {
      if (state.phase !== "waiting") {
        return state.phase === "idle"
          ? { phase: "idle" }
          : { phase: "exhausted", retriesUsed: state.retriesUsed };
      }
      const used = state.retriesUsed + 1;
      return used >= MAX_RETRY_ATTEMPTS
        ? { phase: "exhausted", retriesUsed: MAX_RETRY_ATTEMPTS }
        : { phase: "waiting", retriesUsed: used };
    }
  }
}

/** True only while a retry is still allowed (Req 9.4, 9.5). */
export function canRetry(state: RetryState): boolean {
  return state.phase === "waiting" && state.retriesUsed < MAX_RETRY_ATTEMPTS;
}

/** True while an unsaved change is held locally, including after retries are exhausted. */
export function hasPendingChange(state: RetryState): boolean {
  return state.phase === "waiting" || state.phase === "exhausted";
}
