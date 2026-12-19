/**
 * Local-time calendar helpers for the browser. The server works in UTC
 * instants; only the browser knows the student's time zone, so every month
 * boundary and "which day is this event on" decision is made here.
 */

export const MONTH_PARAM = /^(\d{4})-(0[1-9]|1[0-2])$/;

export interface MonthRef {
  year: number;
  /** 0-11 */
  month: number;
}

export function parseMonth(value: string): MonthRef | null {
  const match = MONTH_PARAM.exec(value);
  if (!match) return null;
  const year = Number(match[1]);
  // Keep clear of the Date quirks for years 0-99 and of the 9999 limit.
  if (year < 1900 || year > 9000) return null;
  return { year, month: Number(match[2]) - 1 };
}

export function monthKey({ year, month }: MonthRef): string {
  return `${String(year).padStart(4, "0")}-${String(month + 1).padStart(2, "0")}`;
}

export function monthOf(date: Date): MonthRef {
  return { year: date.getFullYear(), month: date.getMonth() };
}

export function shiftMonth({ year, month }: MonthRef, delta: number): MonthRef {
  const shifted = new Date(year, month + delta, 1);
  return monthOf(shifted);
}

/** First and last instant (inclusive) of a month in the browser's time zone, as UTC ISO strings. */
export function localMonthBounds({ year, month }: MonthRef): { from: string; to: string } {
  const first = new Date(year, month, 1, 0, 0, 0, 0);
  const next = new Date(year, month + 1, 1, 0, 0, 0, 0);
  return {
    from: first.toISOString(),
    to: new Date(next.getTime() - 1).toISOString(),
  };
}

export function dayKey(date: Date): string {
  return `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`;
}

export interface DayCell {
  date: Date;
  key: string;
  inMonth: boolean;
}

/** Weeks (Sunday first) covering the month, padded with the neighbouring months' days. */
export function monthGrid({ year, month }: MonthRef): DayCell[][] {
  const first = new Date(year, month, 1);
  const daysInMonth = new Date(year, month + 1, 0).getDate();
  const leading = first.getDay();
  const weekCount = Math.ceil((leading + daysInMonth) / 7);

  const weeks: DayCell[][] = [];
  for (let w = 0; w < weekCount; w++) {
    const week: DayCell[] = [];
    for (let d = 0; d < 7; d++) {
      const date = new Date(year, month, 1 - leading + w * 7 + d);
      week.push({ date, key: dayKey(date), inMonth: date.getMonth() === month });
    }
    weeks.push(week);
  }
  return weeks;
}

const pad = (n: number) => String(n).padStart(2, "0");

/** Value for `<input type="datetime-local">` in the browser's time zone. */
export function toLocalInput(date: Date): string {
  return `${String(date.getFullYear()).padStart(4, "0")}-${pad(date.getMonth() + 1)}-${pad(
    date.getDate()
  )}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** Convert a `datetime-local` value (local time) to a UTC ISO string, or null if it is not a date-time. */
export function localInputToIso(value: string): string | null {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?$/.test(value)) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

/** The next full hour after `now`, and one hour after that. */
export function defaultEventTimes(now: Date): { start: string; end: string } {
  const start = new Date(now);
  start.setMinutes(0, 0, 0);
  start.setHours(start.getHours() + 1);
  const end = new Date(start);
  end.setHours(end.getHours() + 1);
  return { start: toLocalInput(start), end: toLocalInput(end) };
}

const dateTime = new Intl.DateTimeFormat(undefined, {
  dateStyle: "medium",
  timeStyle: "short",
});
const timeOnly = new Intl.DateTimeFormat(undefined, { timeStyle: "short" });

/** "Mar 10, 2027, 9:00 AM – 10:00 AM" (or both full dates when the days differ), in local time. */
export function formatEventRange(startIso: string, endIso: string): string {
  const start = new Date(startIso);
  const end = new Date(endIso);
  if (dayKey(start) === dayKey(end)) {
    return `${dateTime.format(start)} – ${timeOnly.format(end)}`;
  }
  return `${dateTime.format(start)} – ${dateTime.format(end)}`;
}
