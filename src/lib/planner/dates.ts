/**
 * Pure calendar-date arithmetic on plain `YYYY-MM-DD` strings (R19.6-R19.9).
 *
 * All arithmetic uses UTC epoch-day integers. No local-time Date handling, so
 * results do not depend on the machine's timezone or DST.
 */
import { isValidCalendarDate } from "@/lib/core/validation";
import type { DateRange } from "./types";

const MS_PER_DAY = 86_400_000;
const MIN_YEAR = 1000;
const MAX_YEAR = 9999;
/** Maximum number of dates `eachDate` will enumerate. */
export const MAX_RANGE_DAYS = 400;

const PLAIN_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** True iff `value` is a string of the form YYYY-MM-DD naming a real date in years 1000-9999. */
export function isPlainDate(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const match = PLAIN_DATE.exec(value);
  if (!match) return false;
  const year = Number(match[1]);
  if (year < MIN_YEAR || year > MAX_YEAR) return false;
  return isValidCalendarDate(value);
}

function assertPlainDate(value: unknown): asserts value is string {
  if (!isPlainDate(value)) {
    throw new RangeError(`Invalid plain date: ${String(value)}`);
  }
}

function parts(date: string): { year: number; month: number; day: number } {
  assertPlainDate(date);
  return {
    year: Number(date.slice(0, 4)),
    month: Number(date.slice(5, 7)),
    day: Number(date.slice(8, 10)),
  };
}

/** Days since 1970-01-01 for a valid plain date. Throws RangeError otherwise. */
export function toDayNumber(date: string): number {
  const { year, month, day } = parts(date);
  return Date.UTC(year, month - 1, day) / MS_PER_DAY;
}

/** Inverse of `toDayNumber`. Throws RangeError for non-integers or days outside years 1000-9999. */
export function fromDayNumber(day: number): string {
  if (!Number.isInteger(day)) {
    throw new RangeError(`Day number must be an integer: ${String(day)}`);
  }
  const d = new Date(day * MS_PER_DAY);
  const year = d.getUTCFullYear();
  if (Number.isNaN(year) || year < MIN_YEAR || year > MAX_YEAR) {
    throw new RangeError(`Day number out of supported range: ${day}`);
  }
  const mm = String(d.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(d.getUTCDate()).padStart(2, "0");
  return `${String(year).padStart(4, "0")}-${mm}-${dd}`;
}

/** `date` plus a whole number of days (may be negative). Throws RangeError if the result leaves years 1000-9999. */
export function addDays(date: string, days: number): string {
  if (!Number.isInteger(days)) {
    throw new RangeError(`Days must be an integer: ${String(days)}`);
  }
  return fromDayNumber(toDayNumber(date) + days);
}

/** `to - from` in whole days; negative when `to` is earlier. Throws RangeError for invalid dates. */
export function daysBetween(from: string, to: string): number {
  return toDayNumber(to) - toDayNumber(from);
}

/** -1, 0 or 1. Only defined for valid plain dates (compares the strings, which sorts chronologically). */
export function compareDates(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** The UTC calendar date of `now` (default: the current time). */
export function todayUtc(now: Date = new Date()): string {
  return fromDayNumber(Math.floor(now.getTime() / MS_PER_DAY));
}

/** Day of week, 0 = Sunday .. 6 = Saturday. Throws RangeError for an invalid date. */
export function weekday(date: string): number {
  // 1970-01-01 was a Thursday (4).
  return (((toDayNumber(date) + 4) % 7) + 7) % 7;
}

/** The Monday-to-Sunday week containing `date`. */
export function weekRange(date: string): DateRange {
  const offsetFromMonday = (weekday(date) + 6) % 7;
  const monday = addDays(date, -offsetFromMonday);
  return { from: monday, to: addDays(monday, 6) };
}

/** `{ from: date, to: date }`. Throws RangeError for an invalid date. */
export function dayRange(date: string): DateRange {
  assertPlainDate(date);
  return { from: date, to: date };
}

/** First to last day of the month containing `date`. */
export function monthRange(date: string): DateRange {
  const { year, month } = parts(date);
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const prefix = date.slice(0, 8);
  return { from: `${prefix}01`, to: `${prefix}${String(lastDay).padStart(2, "0")}` };
}

/** True iff `range.from <= date <= range.to`. Only defined for valid plain dates. */
export function isWithin(date: string, range: DateRange): boolean {
  return date >= range.from && date <= range.to;
}

/**
 * Every date from `range.from` to `range.to` inclusive. An inverted range
 * (from > to) yields an empty list. Throws RangeError for invalid dates or
 * when the range spans more than 400 days.
 */
export function eachDate(range: DateRange): string[] {
  const start = toDayNumber(range.from);
  const end = toDayNumber(range.to);
  if (end < start) return [];
  const count = end - start + 1;
  if (count > MAX_RANGE_DAYS) {
    throw new RangeError(`Date range spans ${count} days; the maximum is ${MAX_RANGE_DAYS}`);
  }
  const out: string[] = [];
  for (let day = start; day <= end; day++) out.push(fromDayNumber(day));
  return out;
}

/** R19.7, R19.8: whole days from `today` until `examDate` (`examDate - today`). Throws RangeError for invalid dates. */
export function daysRemaining(examDate: string, today: string): number {
  return daysBetween(today, examDate);
}

/** R19.7, R19.8: acceptable only if strictly after `today`. Returns false for invalid input. */
export function isFutureExamDate(examDate: string, today: string): boolean {
  if (!isPlainDate(examDate) || !isPlainDate(today)) return false;
  return examDate > today;
}
