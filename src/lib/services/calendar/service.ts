/**
 * Calendar_Service: scheduling events.
 *
 * Requirements: 6.1-6.8.
 *
 * Authorization is enforced by Row Level Security. The service validates
 * input, calls the store, and translates database outcomes into `Result`s:
 *
 *   - titles are trimmed and must be 1-200 characters (R6.3)
 *   - times are ISO 8601 instants, stored and returned as UTC; the end must
 *     not be before the start (R6.2)
 *   - an event that is missing or not owned yields the same `not_authorized`
 *     result, so existence is not revealed (R6.7)
 *   - a range query returns the events whose start lies in the range,
 *     inclusive at both ends, oldest first (R6.4, R6.5)
 *
 * A rejected request never reaches a store write, so it changes nothing.
 */

import { type Result, ok, err } from "@/lib/core/result";
import { isValidCalendarDate, validateTrimmedLength } from "@/lib/core/validation";
import { isUuid } from "@/lib/services/organization/service";
import { eventsInRange } from "./range";

export const TITLE_MIN_LENGTH = 1;
export const TITLE_MAX_LENGTH = 200;

/** Earliest and latest instants accepted (years 0100 to 9999, UTC). */
export const MIN_INSTANT_MS = Date.parse("0100-01-01T00:00:00.000Z");
export const MAX_INSTANT_MS = Date.parse("9999-12-31T23:59:59.999Z");

export interface StoreError {
  /** PostgreSQL / PostgREST error code, when available. */
  code?: string;
  message: string;
}

export const NOT_AUTHENTICATED = "NOT_AUTHENTICATED";

export interface Event {
  id: string;
  title: string;
  /** UTC ISO 8601 instant, e.g. `2027-01-01T08:00:00.000Z`. */
  start: string;
  /** UTC ISO 8601 instant. */
  end: string;
  createdAt: string;
}

export interface EventInput {
  title: string;
  start: string;
  end: string;
}

export type EventPatch = Partial<EventInput>;

export interface EventStore {
  /** Values are already validated and normalized (trimmed title, UTC ISO times). */
  insert(values: EventInput): Promise<{ event: Event | null; error: StoreError | null }>;
  /** `event` is null when the row is missing or not owned. */
  get(id: string): Promise<{ event: Event | null; error: StoreError | null }>;
  /** `event` is null when no row was updated (missing or not owned). */
  update(
    id: string,
    values: EventPatch
  ): Promise<{ event: Event | null; error: StoreError | null }>;
  remove(id: string): Promise<{ deleted: boolean; error: StoreError | null }>;
  /** Events whose start lies in [from, to] (UTC ISO bounds). */
  listStartingBetween(
    from: string,
    to: string
  ): Promise<{ events: Event[] | null; error: StoreError | null }>;
}

// ---------------------------------------------------------------------------
// Instants
// ---------------------------------------------------------------------------

/** Date, time to the minute (seconds optional) and a mandatory UTC offset. */
const INSTANT =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,3})?)?(?:Z|[+-](\d{2}):(\d{2}))$/;

/**
 * Parse an ISO 8601 date-time with an explicit offset. Returns null unless
 * the string denotes a real calendar date, a real time of day and a real
 * offset (so "2027-02-30T10:00:00Z", "10:00", or a date without a time all
 * yield null).
 */
export function parseInstant(value: unknown): Date | null {
  if (typeof value !== "string") return null;
  const match = INSTANT.exec(value);
  if (!match) return null;

  if (!isValidCalendarDate(`${match[1]}-${match[2]}-${match[3]}`)) return null;

  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = match[6] === undefined ? 0 : Number(match[6]);
  if (hour > 23 || minute > 59 || second > 59) return null;

  if (match[7] !== undefined && (Number(match[7]) > 23 || Number(match[8]) > 59)) {
    return null;
  }

  const date = new Date(value);
  const ms = date.getTime();
  if (Number.isNaN(ms) || ms < MIN_INSTANT_MS || ms > MAX_INSTANT_MS) return null;
  return date;
}

// ---------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------

// PostgreSQL error code the mapping relies on.
const CHECK_VIOLATION = "23514";

const unavailable = <T>() =>
  err<T>("service_unavailable", "We couldn't complete that request. Please try again.");

/** Same result whether the event is missing, not owned, or its id malformed. */
const notAccessible = <T>() => err<T>("not_authorized", "That event is not accessible.");

const endBeforeStart = <T>() =>
  err<T>("validation", "The end time must not be before the start time.", "end");

/** Backstop when the database's own CHECK constraints reject a value. */
const constraintError = <T>() =>
  err<T>(
    "validation",
    `The title must be between ${TITLE_MIN_LENGTH} and ${TITLE_MAX_LENGTH} characters and the end time must not be before the start time.`
  );

function validateTitle(raw: string): Result<string> {
  const result = validateTrimmedLength(raw, "Title", TITLE_MIN_LENGTH, TITLE_MAX_LENGTH);
  return result.ok ? result : err("validation", result.error.message, "title");
}

function validateTime(raw: string, field: "start" | "end"): Result<Date> {
  const date = parseInstant(raw);
  if (!date) {
    return err(
      "validation",
      `Enter a valid ${field} date and time, such as 2027-01-31T14:30:00Z.`,
      field
    );
  }
  return ok(date);
}

function validateBound(raw: string, field: "from" | "to"): Result<Date> {
  const date = parseInstant(raw);
  if (!date) {
    return err("validation", `The range ${field} must be a valid date and time.`, field);
  }
  return ok(date);
}

// ---------------------------------------------------------------------------
// Service
// ---------------------------------------------------------------------------

export function createCalendarService(store: EventStore) {
  return {
    /** R6.1-R6.3. */
    async create(input: EventInput): Promise<Result<Event>> {
      const title = validateTitle(input.title);
      if (!title.ok) return title;
      const start = validateTime(input.start, "start");
      if (!start.ok) return start;
      const end = validateTime(input.end, "end");
      if (!end.ok) return end;
      if (end.value.getTime() < start.value.getTime()) return endBeforeStart();

      const { event, error } = await store.insert({
        title: title.value,
        start: start.value.toISOString(),
        end: end.value.toISOString(),
      });
      if (error) {
        return error.code === CHECK_VIOLATION ? constraintError() : unavailable();
      }
      if (!event) return unavailable();
      return ok(event);
    },

    /**
     * R6.2, R6.3, R6.6, R6.7. Only the supplied fields change. When just one
     * of start/end is supplied it is checked against the stored other one.
     */
    async edit(id: string, patch: EventPatch): Promise<Result<Event>> {
      const values: EventPatch = {};
      let start: Date | undefined;
      let end: Date | undefined;

      if (patch.title !== undefined) {
        const title = validateTitle(patch.title);
        if (!title.ok) return title;
        values.title = title.value;
      }
      if (patch.start !== undefined) {
        const parsed = validateTime(patch.start, "start");
        if (!parsed.ok) return parsed;
        start = parsed.value;
        values.start = start.toISOString();
      }
      if (patch.end !== undefined) {
        const parsed = validateTime(patch.end, "end");
        if (!parsed.ok) return parsed;
        end = parsed.value;
        values.end = end.toISOString();
      }
      if (Object.keys(values).length === 0) {
        return err("validation", "Provide a title, start time or end time to change.");
      }

      if (!isUuid(id)) return notAccessible();

      if ((start === undefined) !== (end === undefined)) {
        const current = await store.get(id);
        if (current.error) return unavailable();
        if (!current.event) return notAccessible();
        start ??= new Date(current.event.start);
        end ??= new Date(current.event.end);
      }
      if (start && end && end.getTime() < start.getTime()) return endBeforeStart();

      const { event, error } = await store.update(id, values);
      if (error) {
        return error.code === CHECK_VIOLATION ? constraintError() : unavailable();
      }
      if (!event) return notAccessible();
      return ok(event);
    },

    /** R6.7, R6.8. */
    async remove(id: string): Promise<Result<null>> {
      if (!isUuid(id)) return notAccessible();

      const { deleted, error } = await store.remove(id);
      if (error) return unavailable();
      if (!deleted) return notAccessible();
      return ok(null);
    },

    /**
     * R6.4, R6.5. The student's events starting on or after `from` and on or
     * before `to`, earliest first; an empty list when there are none.
     */
    async listInRange(range: { from: string; to: string }): Promise<Result<Event[]>> {
      const from = validateBound(range.from, "from");
      if (!from.ok) return from;
      const to = validateBound(range.to, "to");
      if (!to.ok) return to;
      if (from.value.getTime() > to.value.getTime()) {
        return err("validation", "The range end must not be before the range start.", "to");
      }

      const fromIso = from.value.toISOString();
      const toIso = to.value.toISOString();
      const { events, error } = await store.listStartingBetween(fromIso, toIso);
      if (error) {
        return error.code === NOT_AUTHENTICATED
          ? err("not_authorized", "You need to sign in to see your events.")
          : unavailable();
      }
      if (!events) return unavailable();
      // Defense in depth: apply the rule again to whatever the store returned.
      return ok(eventsInRange(events, fromIso, toIso));
    },
  };
}

export type CalendarService = ReturnType<typeof createCalendarService>;
