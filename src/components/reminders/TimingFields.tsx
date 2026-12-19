"use client";

import { useEffect, useId, useState } from "react";
import { MAX_OFFSET_MINUTES } from "@/lib/reminders/types";
import { nextMinuteLocalInput, type OffsetUnit, type TimingDraft } from "./format";

const OFFSET_MAX_DAYS = Math.floor(MAX_OFFSET_MINUTES / 1440);

/** Radio choice between "before the due date / start time" and "at a specific time". */
export function TimingFields({
  draft,
  onChange,
  offsetAllowed,
  disabled,
  error,
  legend = "When should we remind you?",
}: {
  draft: TimingDraft;
  onChange: (draft: TimingDraft) => void;
  offsetAllowed: boolean;
  disabled: boolean;
  error: string | null;
  legend?: string;
}) {
  const baseId = useId();
  const errorId = `${baseId}-error`;
  const noteId = `${baseId}-note`;
  const [minLocal, setMinLocal] = useState<string | undefined>(undefined);

  // The browser knows the time zone and the current time; the server does not.
  useEffect(() => {
    setMinLocal(nextMinuteLocalInput(new Date()));
  }, []);

  const mode = offsetAllowed ? draft.mode : "absolute";
  const describedBy = [error ? errorId : null, !offsetAllowed ? noteId : null]
    .filter((id): id is string => id !== null)
    .join(" ");

  return (
    <fieldset className="space-y-3" disabled={disabled}>
      <legend className="text-sm font-semibold text-ink">{legend}</legend>

      <div className="space-y-2">
        <div className="flex flex-wrap items-center gap-2">
          <input
            id={`${baseId}-offset-radio`}
            type="radio"
            name={`${baseId}-mode`}
            checked={mode === "offset"}
            disabled={!offsetAllowed}
            onChange={() => onChange({ ...draft, mode: "offset" })}
            aria-describedby={!offsetAllowed ? noteId : undefined}
          />
          <label htmlFor={`${baseId}-offset-radio`} className="text-sm text-ink">
            Before the due date / start time
          </label>
        </div>
        {mode === "offset" ? (
          <div className="ml-6 flex flex-wrap items-center gap-2">
            <label htmlFor={`${baseId}-amount`} className="sr-only">
              How long before
            </label>
            <input
              id={`${baseId}-amount`}
              type="number"
              inputMode="numeric"
              min={0}
              max={MAX_OFFSET_MINUTES}
              step={1}
              value={draft.amount}
              onChange={(event) => onChange({ ...draft, amount: event.target.value })}
              className="input-field w-24"
              aria-invalid={error ? true : undefined}
              aria-describedby={describedBy || undefined}
            />
            <label htmlFor={`${baseId}-unit`} className="sr-only">
              Unit
            </label>
            <select
              id={`${baseId}-unit`}
              value={draft.unit}
              onChange={(event) => onChange({ ...draft, unit: event.target.value as OffsetUnit })}
              className="input-field w-auto"
            >
              <option value="minutes">minutes</option>
              <option value="hours">hours</option>
              <option value="days">days</option>
            </select>
            <span className="text-sm text-ink-muted">before (up to {OFFSET_MAX_DAYS} days)</span>
          </div>
        ) : null}
        {!offsetAllowed ? (
          <p id={noteId} className="ml-6 text-xs text-ink-muted">
            This item has no due date or start time, so you can only pick a specific time.
          </p>
        ) : null}
      </div>

      <div className="space-y-2">
        <div className="flex flex-wrap items-center gap-2">
          <input
            id={`${baseId}-absolute-radio`}
            type="radio"
            name={`${baseId}-mode`}
            checked={mode === "absolute"}
            onChange={() => onChange({ ...draft, mode: "absolute" })}
          />
          <label htmlFor={`${baseId}-absolute-radio`} className="text-sm text-ink">
            At a specific time
          </label>
        </div>
        {mode === "absolute" ? (
          <div className="ml-6 space-y-1">
            <label htmlFor={`${baseId}-at`} className="sr-only">
              Reminder date and time (your local time)
            </label>
            <input
              id={`${baseId}-at`}
              type="datetime-local"
              min={minLocal}
              value={draft.at}
              onChange={(event) => onChange({ ...draft, at: event.target.value })}
              className="input-field w-auto"
              aria-invalid={error ? true : undefined}
              aria-describedby={describedBy || undefined}
            />
            <p className="text-xs text-ink-muted">In your local time</p>
          </div>
        ) : null}
      </div>

      {error ? (
        <p id={errorId} role="alert" className="text-sm text-rose-600">
          {error}
        </p>
      ) : null}
    </fieldset>
  );
}
