"use client";

import { useRouter } from "next/navigation";
import { useEffect, useId, useMemo, useState, useTransition } from "react";
import {
  createEventAction,
  editEventAction,
  removeEventAction,
  type EventActionResult,
} from "@/app/calendar/actions";
import type { Event as CalendarEvent } from "@/lib/services/calendar/service";
import {
  dayKey,
  defaultEventTimes,
  formatEventRange,
  localInputToIso,
  localMonthBounds,
  monthGrid,
  monthKey,
  monthOf,
  parseMonth,
  shiftMonth,
  toLocalInput,
  type MonthRef,
} from "./month";

interface Feedback {
  /** Which form or row the message belongs to, e.g. "add" or "edit:<id>". */
  scope: string;
  message: string;
  field?: string;
}

interface EventValues {
  title: string;
  /** UTC ISO instant. */
  start: string;
  /** UTC ISO instant. */
  end: string;
}

type FieldName = "title" | "start" | "end";

const isFieldName = (field: string | undefined): field is FieldName =>
  field === "title" || field === "start" || field === "end";

function hrefFor(ref: MonthRef): string {
  const { from, to } = localMonthBounds(ref);
  const params = new URLSearchParams({ month: monthKey(ref), from, to });
  return `/calendar?${params.toString()}`;
}

// ---------------------------------------------------------------------------
// Event form (add and edit)
// ---------------------------------------------------------------------------

function Field({
  id,
  label,
  type,
  value,
  onChange,
  error,
  min,
  autoFocus,
  disabled,
}: {
  id: string;
  label: string;
  type: "text" | "datetime-local";
  value: string;
  onChange: (value: string) => void;
  error?: string;
  min?: string;
  autoFocus?: boolean;
  disabled?: boolean;
}) {
  const errorId = `${id}-error`;
  return (
    <div className="min-w-0">
      <label htmlFor={id} className="mb-1 block text-sm font-semibold">
        {label}
      </label>
      <input
        id={id}
        type={type}
        value={value}
        min={min}
        autoFocus={autoFocus}
        disabled={disabled}
        onChange={(event) => onChange(event.target.value)}
        className="input-field py-1.5 text-sm"
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? errorId : undefined}
      />
      {error ? (
        <p id={errorId} className="mt-1 text-xs text-rose-600">
          {error}
        </p>
      ) : null}
    </div>
  );
}

function EventForm({
  label,
  initial,
  submitLabel,
  pendingLabel,
  pending,
  error,
  autoFocus,
  onSubmit,
  onCancel,
}: {
  label: string;
  initial: { title: string; start: string; end: string };
  submitLabel: string;
  pendingLabel: string;
  pending: boolean;
  error: Feedback | null;
  autoFocus?: boolean;
  onSubmit: (values: EventValues) => void;
  onCancel?: () => void;
}) {
  const [title, setTitle] = useState(initial.title);
  const [start, setStart] = useState(initial.start);
  const [end, setEnd] = useState(initial.end);
  const [localError, setLocalError] = useState<{ message: string; field: FieldName } | null>(
    null
  );
  const uid = useId();

  const active: { message: string; field?: string } | null = localError ?? error;
  const fieldMessage = (field: FieldName) =>
    active && active.field === field ? active.message : undefined;
  const banner = active && !isFieldName(active.field) ? active.message : null;

  function changeStart(value: string) {
    setLocalError(null);
    setStart(value);
    // Keep the end from falling before a later start (values share one format).
    if (value && end && end < value) setEnd(value);
  }

  function submit() {
    const startIso = localInputToIso(start);
    const endIso = localInputToIso(end);
    if (!startIso) {
      setLocalError({ field: "start", message: "Enter a valid start date and time." });
      return;
    }
    if (!endIso) {
      setLocalError({ field: "end", message: "Enter a valid end date and time." });
      return;
    }
    if (Date.parse(endIso) < Date.parse(startIso)) {
      setLocalError({
        field: "end",
        message: "The end time must not be before the start time.",
      });
      return;
    }
    setLocalError(null);
    onSubmit({ title, start: startIso, end: endIso });
  }

  return (
    <form
      aria-label={label}
      noValidate
      className="space-y-3"
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
      onKeyDown={(event) => {
        if (event.key === "Escape" && onCancel) onCancel();
      }}
    >
      {banner ? (
        <p role="alert" className="rounded-xl bg-rose-50 p-2 text-sm text-rose-700">
          {banner}
        </p>
      ) : null}

      <Field
        id={`${uid}-title`}
        label="Title"
        type="text"
        value={title}
        onChange={(value) => {
          setLocalError(null);
          setTitle(value);
        }}
        error={fieldMessage("title")}
        autoFocus={autoFocus}
        disabled={pending}
      />
      <div className="grid gap-3 sm:grid-cols-2">
        <Field
          id={`${uid}-start`}
          label="Starts"
          type="datetime-local"
          value={start}
          onChange={changeStart}
          error={fieldMessage("start")}
          disabled={pending}
        />
        <Field
          id={`${uid}-end`}
          label="Ends"
          type="datetime-local"
          value={end}
          min={start || undefined}
          onChange={(value) => {
            setLocalError(null);
            setEnd(value);
          }}
          error={fieldMessage("end")}
          disabled={pending}
        />
      </div>

      <div className="flex gap-2">
        <button type="submit" disabled={pending} className="btn-primary px-4 py-1.5 text-sm">
          {pending ? pendingLabel : submitLabel}
        </button>
        {onCancel ? (
          <button
            type="button"
            disabled={pending}
            onClick={onCancel}
            className="btn-ghost px-4 py-1.5 text-sm"
          >
            Cancel
          </button>
        ) : null}
      </div>
    </form>
  );
}

// ---------------------------------------------------------------------------
// Month grid
// ---------------------------------------------------------------------------

const MAX_TITLES_PER_DAY = 2;

function MonthGrid({
  month,
  eventsByDay,
}: {
  month: MonthRef;
  eventsByDay: ReadonlyMap<string, CalendarEvent[]>;
}) {
  const weeks = useMemo(() => monthGrid(month), [month]);
  const todayKey = dayKey(new Date());

  const monthTitle = new Date(month.year, month.month, 1).toLocaleDateString(undefined, {
    month: "long",
    year: "numeric",
  });

  // 2023-01-01 was a Sunday.
  const weekdays = Array.from({ length: 7 }, (_, i) => {
    const date = new Date(2023, 0, 1 + i);
    return {
      long: date.toLocaleDateString(undefined, { weekday: "long" }),
      short: date.toLocaleDateString(undefined, { weekday: "short" }),
      narrow: date.toLocaleDateString(undefined, { weekday: "narrow" }),
    };
  });

  return (
    <table className="w-full table-fixed border-collapse text-left">
      <caption className="sr-only">Events in {monthTitle}</caption>
      <thead>
        <tr>
          {weekdays.map((day) => (
            <th
              key={day.long}
              scope="col"
              abbr={day.long}
              className="px-0.5 py-1 text-center text-xs font-semibold text-ink-muted"
            >
              <span className="sr-only">{day.long}</span>
              <span aria-hidden="true" className="sm:hidden">
                {day.narrow}
              </span>
              <span aria-hidden="true" className="hidden sm:inline">
                {day.short}
              </span>
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {weeks.map((week) => (
          <tr key={week[0].key}>
            {week.map((cell) => {
              const dayEvents = eventsByDay.get(cell.key) ?? [];
              const isToday = cell.key === todayKey;
              const hidden = dayEvents.length - MAX_TITLES_PER_DAY;
              return (
                <td
                  key={cell.key}
                  aria-current={isToday ? "date" : undefined}
                  className={`h-14 overflow-hidden border border-sky-soft p-0.5 align-top sm:h-24 sm:p-1 ${
                    cell.inMonth ? "bg-white" : "bg-sky-softer"
                  }`}
                >
                  <div className={cell.inMonth ? "" : "opacity-40"}>
                    <span
                      className={`inline-flex h-5 min-w-5 items-center justify-center rounded-full px-1 text-xs font-semibold ${
                        isToday ? "bg-sky-deep text-white" : "text-ink"
                      }`}
                    >
                      <span className="sr-only">
                        {cell.date.toLocaleDateString(undefined, {
                          weekday: "long",
                          month: "long",
                        })}{" "}
                      </span>
                      {cell.date.getDate()}
                    </span>
                    {dayEvents.length > 0 ? (
                      <ul className="mt-0.5 flex flex-wrap gap-0.5 sm:block sm:space-y-0.5">
                        {dayEvents.map((event, index) => (
                          <li
                            key={event.id}
                            className={`min-w-0 ${
                              index >= MAX_TITLES_PER_DAY ? "sm:hidden" : ""
                            }`}
                          >
                            <span
                              aria-hidden="true"
                              className="block h-1.5 w-1.5 rounded-full bg-sky-deep sm:hidden"
                            />
                            <span
                              title={event.title}
                              className="sr-only sm:not-sr-only sm:block sm:truncate sm:rounded sm:bg-sky-soft sm:px-1 sm:text-xs"
                            >
                              {event.title}
                            </span>
                          </li>
                        ))}
                        {hidden > 0 ? (
                          <li className="hidden px-1 text-xs text-ink-muted sm:block">
                            +{hidden} more
                          </li>
                        ) : null}
                      </ul>
                    ) : null}
                  </div>
                </td>
              );
            })}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

// ---------------------------------------------------------------------------
// The view
// ---------------------------------------------------------------------------

export function CalendarView({
  events,
  month,
  from,
  to,
}: {
  /** Events whose start lies in [from, to], earliest first. */
  events: CalendarEvent[];
  /** The month being viewed, `YYYY-MM`. */
  month: string;
  /** The range `events` was loaded for (UTC ISO instants). */
  from: string;
  to: string;
}) {
  const router = useRouter();
  const [navigating, startNavigation] = useTransition();

  // Time zones are only known in the browser, so nothing time-dependent is
  // rendered until after mount (this also avoids a hydration mismatch).
  const [mounted, setMounted] = useState(false);
  useEffect(() => {
    setMounted(true);
  }, []);

  const viewed = useMemo<MonthRef>(
    () => parseMonth(month) ?? { year: 2000, month: 0 },
    [month]
  );
  const bounds = useMemo(() => localMonthBounds(viewed), [viewed]);
  const synced = bounds.from === from && bounds.to === to;

  // The server loads its own (UTC) boundaries by default; re-request with the
  // student's local month boundaries when they differ.
  useEffect(() => {
    if (mounted && !synced) router.replace(hrefFor(viewed));
  }, [mounted, synced, viewed, router]);

  const [adding, setAdding] = useState(false);
  const [formKey, setFormKey] = useState(0);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [feedback, setFeedback] = useState<Feedback | null>(null);

  const eventsByDay = useMemo(() => {
    const map = new Map<string, CalendarEvent[]>();
    for (const event of events) {
      const key = dayKey(new Date(event.start));
      const list = map.get(key);
      if (list) list.push(event);
      else map.set(key, [event]);
    }
    return map;
  }, [events]);

  const errorFor = (scope: string) => (feedback?.scope === scope ? feedback : null);

  /** Run a mutation; keep the form open and show the message on failure. */
  async function run(
    scope: string,
    action: () => Promise<EventActionResult>,
    onDone: () => void
  ) {
    setPending(true);
    setFeedback(null);
    try {
      const result = await action();
      if (!result.ok) {
        setFeedback({ scope, message: result.message, field: result.field });
        return;
      }
      onDone();
      router.refresh();
    } catch {
      setFeedback({ scope, message: "Something went wrong. Please try again." });
    } finally {
      setPending(false);
    }
  }

  function go(target: MonthRef) {
    setFeedback(null);
    setEditingId(null);
    setDeletingId(null);
    startNavigation(() => router.push(hrefFor(target)));
  }

  const monthTitle = new Date(viewed.year, viewed.month, 1).toLocaleDateString(undefined, {
    month: "long",
    year: "numeric",
  });

  if (!mounted || !synced) {
    return (
      <div role="status" aria-label="Loading calendar" className="animate-pulse space-y-3">
        <div className="h-8 w-1/2 rounded-xl bg-sky-soft" />
        <div className="h-64 rounded-xl bg-sky-softer" />
      </div>
    );
  }

  const addForm = (autoFocus: boolean) => (
    <EventForm
      key={formKey}
      label="Add event"
      initial={{ title: "", ...defaultEventTimes(new Date()) }}
      submitLabel="Add event"
      pendingLabel="Adding…"
      pending={pending}
      error={errorFor("add")}
      autoFocus={autoFocus}
      onSubmit={(values) =>
        run("add", () => createEventAction(values), () => {
          setAdding(false);
          setFormKey((key) => key + 1);
        })
      }
      onCancel={
        events.length > 0
          ? () => {
              setFeedback(null);
              setAdding(false);
            }
          : undefined
      }
    />
  );

  return (
    <div className="space-y-6" aria-busy={navigating}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex gap-1" role="group" aria-label="Change month">
          <button
            type="button"
            disabled={navigating}
            onClick={() => go(shiftMonth(viewed, -1))}
            className="btn-ghost px-3 py-1 text-sm"
          >
            Previous
          </button>
          <button
            type="button"
            disabled={navigating}
            onClick={() => go(monthOf(new Date()))}
            className="btn-ghost px-3 py-1 text-sm"
          >
            Today
          </button>
          <button
            type="button"
            disabled={navigating}
            onClick={() => go(shiftMonth(viewed, 1))}
            className="btn-ghost px-3 py-1 text-sm"
          >
            Next
          </button>
        </div>
        <h2 aria-live="polite" className="text-lg font-semibold">
          {monthTitle}
        </h2>
      </div>

      <MonthGrid month={viewed} eventsByDay={eventsByDay} />

      {events.length === 0 ? (
        <section aria-labelledby="calendar-empty" className="card space-y-3">
          <div>
            <h2 id="calendar-empty" className="font-semibold">
              No events this month
            </h2>
            <p className="mt-1 text-sm text-ink-muted">
              Add an event to start planning your classes and study sessions.
            </p>
          </div>
          {addForm(false)}
        </section>
      ) : (
        <section aria-labelledby="calendar-agenda" className="space-y-3">
          <div className="flex items-center justify-between gap-2">
            <h2 id="calendar-agenda" className="text-lg font-semibold">
              Agenda
            </h2>
            {!adding ? (
              <button
                type="button"
                onClick={() => {
                  setFeedback(null);
                  setAdding(true);
                }}
                className="btn-primary px-4 py-1.5 text-sm"
              >
                Add event
              </button>
            ) : null}
          </div>

          {adding ? <div className="card">{addForm(true)}</div> : null}

          <ul className="space-y-2">
            {events.map((event) => {
              const editing = editingId === event.id;
              const deleting = deletingId === event.id;

              if (editing) {
                return (
                  <li key={event.id} className="card">
                    <EventForm
                      label={`Edit ${event.title}`}
                      initial={{
                        title: event.title,
                        start: toLocalInput(new Date(event.start)),
                        end: toLocalInput(new Date(event.end)),
                      }}
                      submitLabel="Save changes"
                      pendingLabel="Saving…"
                      pending={pending}
                      error={errorFor(`edit:${event.id}`)}
                      autoFocus
                      onSubmit={(values) =>
                        run(
                          `edit:${event.id}`,
                          () => editEventAction(event.id, values),
                          () => setEditingId(null)
                        )
                      }
                      onCancel={() => {
                        setFeedback(null);
                        setEditingId(null);
                      }}
                    />
                  </li>
                );
              }

              const deleteError = errorFor(`delete:${event.id}`);
              return (
                <li
                  key={event.id}
                  className="rounded-xl border border-sky-soft bg-white p-3"
                >
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="break-words font-semibold">{event.title}</p>
                      <p className="text-sm text-ink-muted">
                        {formatEventRange(event.start, event.end)}
                      </p>
                    </div>
                    <div className="flex shrink-0 gap-1">
                      <button
                        type="button"
                        disabled={pending}
                        aria-label={`Edit ${event.title}`}
                        onClick={() => {
                          setFeedback(null);
                          setDeletingId(null);
                          setEditingId(event.id);
                        }}
                        className="btn-ghost px-3 py-1 text-xs"
                      >
                        Edit
                      </button>
                      <button
                        type="button"
                        disabled={pending}
                        aria-label={`Delete ${event.title}`}
                        onClick={() => {
                          setFeedback(null);
                          setEditingId(null);
                          setDeletingId(event.id);
                        }}
                        className="btn-ghost px-3 py-1 text-xs"
                      >
                        Delete
                      </button>
                    </div>
                  </div>

                  {deleting ? (
                    <div
                      role="alertdialog"
                      aria-label={`Delete ${event.title}`}
                      className="mt-2 space-y-1.5 rounded-xl bg-rose-50 p-2 text-xs text-rose-800"
                    >
                      <p>Delete “{event.title}”? This can&apos;t be undone.</p>
                      {deleteError ? <p role="alert">{deleteError.message}</p> : null}
                      <div className="flex gap-2">
                        <button
                          type="button"
                          disabled={pending}
                          onClick={() =>
                            run(
                              `delete:${event.id}`,
                              () => removeEventAction(event.id),
                              () => setDeletingId(null)
                            )
                          }
                          className="rounded-pill bg-rose-500 px-3 py-1 font-semibold text-white hover:bg-rose-600 disabled:opacity-50"
                        >
                          {pending ? "Deleting…" : "Delete"}
                        </button>
                        <button
                          type="button"
                          disabled={pending}
                          onClick={() => {
                            setFeedback(null);
                            setDeletingId(null);
                          }}
                          className="btn-ghost px-3 py-1 text-xs"
                        >
                          Cancel
                        </button>
                      </div>
                    </div>
                  ) : null}
                </li>
              );
            })}
          </ul>
        </section>
      )}
    </div>
  );
}
