/**
 * Sign-in lockout rule (pure).
 *
 * Requirement 1.6: while a student has 5 or more consecutive failed sign-in
 * attempts for the same email within a 15-minute window, further attempts are
 * rejected. A successful sign-in ends the streak. The window slides, so the
 * lock lifts once enough failures are older than 15 minutes.
 */

export const LOCKOUT_THRESHOLD = 5;
export const LOCKOUT_WINDOW_MS = 15 * 60 * 1000;

export interface LoginAttempt {
  success: boolean;
  attemptedAt: Date;
}

/**
 * Count failures in the current streak: walk back from the newest attempt and
 * stop at the first success or the first attempt outside the window.
 */
export function countConsecutiveRecentFailures(
  attempts: readonly LoginAttempt[],
  now: Date
): number {
  const windowStart = now.getTime() - LOCKOUT_WINDOW_MS;
  const newestFirst = [...attempts].sort(
    (a, b) => b.attemptedAt.getTime() - a.attemptedAt.getTime()
  );

  let failures = 0;
  for (const attempt of newestFirst) {
    if (attempt.attemptedAt.getTime() < windowStart) break;
    if (attempt.success) break;
    failures++;
  }
  return failures;
}

export function isLockedOut(attempts: readonly LoginAttempt[], now: Date): boolean {
  return countConsecutiveRecentFailures(attempts, now) >= LOCKOUT_THRESHOLD;
}
