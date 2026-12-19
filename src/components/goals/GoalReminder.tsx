"use client";

import Link from "next/link";
import { useEffect, useId, useState } from "react";
import { localInputToIso, toLocalInput } from "@/components/calendar/month";
import type { Goal, GoalActionResult } from "@/lib/services/goals/types";

function formatLocal(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" }).format(
    date
  );
}

/** Next whole minute after now, as a `datetime-local` value in local time. */
function nextMinuteLocal(): string {
  const now = new Date();
  now.setSeconds(0, 0);
  return toLocalInput(new Date(now.getTime() + 60_000));
}

/** "Remind me" control for one goal: an inline datetime-local form. */
export function GoalReminder({
  goal,
  pending,
  onSubmit,
}: {
  goal: Goal;
  pending: boolean;
  onSubmit: (id: string, at: string) => Promise<GoalActionResult<{ remindAt: string }>>;
}) {
  const baseId = useId();
  const inputId = `${baseId}-at`;
  const errorId = `${baseId}-at-error`;
  const hintId = `${baseId}-at-hint`;
  const [open, setOpen] = useState(false);
  const [value, setValue] = useState("");
  const [min, setMin] = useState<string | undefined>(undefined);
  const [fieldError, setFieldError] = useState<string | null>(null);
  const [banner, setBanner] = useState<string | null>(null);
  const [remindAt, setRemindAt] = useState<string | null>(null);

  // Set after mount so server and client markup match.
  useEffect(() => {
    if (open) setMin(nextMinuteLocal());
  }, [open]);

  const chosenIso = value ? localInputToIso(value) : null;
  const inPast = chosenIso !== null && new Date(chosenIso).getTime() <= Date.now();

  async function submit() {
    setFieldError(null);
    setBanner(null);
    const iso = localInputToIso(value);
    if (iso === null) {
      setFieldError("Choose a date and time for the reminder.");
      return;
    }
    // The browser knows the time zone, so send a UTC instant.
    let result: GoalActionResult<{ remindAt: string }>;
    try {
      result = await onSubmit(goal.id, iso);
    } catch {
      setBanner("Something went wrong. Please try again.");
      return;
    }
    if (result.ok) {
      setRemindAt(result.value.remindAt);
      setOpen(false);
      setValue("");
      return;
    }
    if (result.field === "timing" || result.field === "at") setFieldError(result.message);
    else setBanner(result.message);
  }

  return (
    <div className="space-y-2">
      {remindAt ? (
        <p role="status" className="text-sm text-ink">
          Reminder set for {formatLocal(remindAt)}.{" "}
          <Link href="/reminders" className="font-semibold underline">
            See all reminders
          </Link>
        </p>
      ) : null}

      {open ? (
        <form
          noValidate
          aria-label={`Set a reminder for ${goal.title}`}
          className="space-y-2"
          onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
        >
          <div className="space-y-1">
            <label htmlFor={inputId} className="block text-sm font-semibold text-ink">
              Remind me at
            </label>
            <input
              id={inputId}
              type="datetime-local"
              value={value}
              min={min}
              onChange={(event) => {
                setValue(event.target.value);
                setFieldError(null);
              }}
              disabled={pending}
              className="input-field"
              aria-invalid={fieldError ? true : undefined}
              aria-describedby={fieldError ? `${hintId} ${errorId}` : hintId}
            />
            <p id={hintId} className="text-xs text-ink-muted">
              Your local time. Choose a time in the future.
            </p>
            {inPast && !fieldError ? (
              <p className="text-sm text-rose-600">That time is not in the future.</p>
            ) : null}
            {fieldError ? (
              <p id={errorId} role="alert" className="text-sm text-rose-600">
                {fieldError}
              </p>
            ) : null}
          </div>
          {banner ? (
            <p role="alert" className="rounded-xl bg-rose-50 p-3 text-sm text-rose-700">
              {banner}
            </p>
          ) : null}
          <div className="flex flex-wrap gap-2">
            <button type="submit" disabled={pending} className="btn-primary px-4 py-1.5 text-sm">
              {pending ? "Saving…" : "Set reminder"}
            </button>
            <button
              type="button"
              onClick={() => {
                setOpen(false);
                setFieldError(null);
                setBanner(null);
              }}
              disabled={pending}
              className="btn-ghost px-4 py-1.5 text-sm"
            >
              Cancel
            </button>
          </div>
        </form>
      ) : (
        <button
          type="button"
          onClick={() => {
            setRemindAt(null);
            setOpen(true);
          }}
          disabled={pending}
          aria-label={`Remind me about ${goal.title}`}
          className="btn-ghost px-3 py-1 text-sm"
        >
          Remind me
        </button>
      )}
    </div>
  );
}
