/**
 * Reusable validators shared across domain services.
 *
 * These are pure functions with no I/O so they can be covered directly by
 * property-based tests (fast-check).
 *
 * Requirements: 2.8, 5.2, 6.3, 7.3, 15.2, 15.7, 17.2, 17.4, 19.2, 19.5,
 * 20.2, 20.4, 21.4, 21.7.
 */

import { type Result, ok, err } from "./result";

export const PRIORITIES = ["Low", "Medium", "High"] as const;
export type Priority = (typeof PRIORITIES)[number];

/**
 * Validate that a string's trimmed length falls within the inclusive range
 * [lo, hi]. On success returns the trimmed value; on failure returns a
 * validation error naming the field.
 *
 * A range with lo = 0 permits an empty (or whitespace-only) value.
 */
export function validateTrimmedLength(
  rawValue: string,
  field: string,
  lo: number,
  hi: number
): Result<string> {
  const trimmed = rawValue.trim();
  const length = trimmed.length;

  if (length < lo || length > hi) {
    const constraint =
      lo === 0
        ? `${field} must be at most ${hi} characters`
        : `${field} must be between ${lo} and ${hi} characters`;
    return err("validation", constraint, field);
  }

  return ok(trimmed);
}

/**
 * Validate that a value denotes a real calendar date (not just a parseable
 * string like "2026-02-31" that rolls over). Accepts a Date or an ISO-like
 * string.
 */
export function isValidCalendarDate(value: string | Date): boolean {
  if (value instanceof Date) {
    return !Number.isNaN(value.getTime());
  }

  const trimmed = value.trim();
  if (trimmed.length === 0) return false;

  // Match YYYY-MM-DD (optionally followed by a time component).
  const dateMatch = trimmed.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!dateMatch) {
    // Fall back to Date parsing for full ISO timestamps.
    const parsed = new Date(trimmed);
    return !Number.isNaN(parsed.getTime());
  }

  const year = Number(dateMatch[1]);
  const month = Number(dateMatch[2]);
  const day = Number(dateMatch[3]);

  if (month < 1 || month > 12) return false;
  if (day < 1 || day > 31) return false;

  // Reject rollover dates (e.g. Feb 31) by reconstructing and comparing.
  const reconstructed = new Date(Date.UTC(year, month - 1, day));
  return (
    reconstructed.getUTCFullYear() === year &&
    reconstructed.getUTCMonth() === month - 1 &&
    reconstructed.getUTCDate() === day
  );
}

/**
 * Validate that a destination is a syntactically valid, non-empty URL.
 */
export function isValidUrl(value: string): boolean {
  const trimmed = value.trim();
  if (trimmed.length === 0) return false;
  try {
    // The URL constructor throws on syntactically invalid URLs.
    // Require an absolute URL with a protocol.
    const url = new URL(trimmed);
    return url.protocol.length > 0 && !!url.host;
  } catch {
    return false;
  }
}

/**
 * Validate that a value is a valid CSS color code: a #RGB / #RRGGBB hex value.
 */
export function isValidColorCode(value: string): boolean {
  const trimmed = value.trim();
  return /^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/.test(trimmed);
}

/** Type guard for the Priority enum. */
export function isValidPriority(value: string): value is Priority {
  return (PRIORITIES as readonly string[]).includes(value);
}

/**
 * Validate that a progress value is an integer within [0, 100].
 */
export function isValidProgress(value: number): boolean {
  return Number.isInteger(value) && value >= 0 && value <= 100;
}
