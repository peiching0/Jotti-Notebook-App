/**
 * Pure range selection for calendar events.
 *
 * Requirements: 6.4, 6.5.
 */

/** The fields range selection and ordering depend on. */
export interface RangedEvent {
  id: string;
  /** ISO 8601 instant. */
  start: string;
  /** ISO 8601 instant. */
  end: string;
}

export type InstantLike = string | number | Date;

function toMs(value: InstantLike): number {
  if (value instanceof Date) return value.getTime();
  if (typeof value === "number") return value;
  return Date.parse(value);
}

function compare<T extends number | string>(a: T, b: T): number {
  // NaN compares as equal, so an unparsable end never breaks the sort.
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * The events whose START time is on or after `from` and on or before `to`
 * (both ends inclusive), ordered by start ascending, then end, then id.
 * Returns a new array; the input is not modified. An event with an
 * unparsable start is never selected, and a range with `from > to` (or an
 * unparsable bound) selects nothing.
 */
export function eventsInRange<E extends RangedEvent>(
  events: readonly E[],
  from: InstantLike,
  to: InstantLike
): E[] {
  const lo = toMs(from);
  const hi = toMs(to);
  if (Number.isNaN(lo) || Number.isNaN(hi)) return [];

  return events
    .map((event) => ({
      event,
      start: Date.parse(event.start),
      end: Date.parse(event.end),
    }))
    .filter((x) => x.start >= lo && x.start <= hi)
    .sort(
      (a, b) =>
        compare(a.start, b.start) ||
        compare(a.end, b.end) ||
        compare(a.event.id, b.event.id)
    )
    .map((x) => x.event);
}
