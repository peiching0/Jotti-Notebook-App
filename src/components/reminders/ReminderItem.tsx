"use client";

import { useState } from "react";
import type {
  Reminder,
  ReminderActionResult,
  ReminderTargetOption,
  ReminderTiming,
} from "@/lib/reminders/types";
import {
  TARGET_TYPE_LABEL,
  buildTiming,
  draftFromReminder,
  isTimingField,
  offsetText,
  type TimingDraft,
} from "./format";
import { LocalTime } from "./LocalTime";
import { TimingFields } from "./TimingFields";

const STATUS: Record<Reminder["status"], { label: string; className: string }> = {
  active: { label: "Scheduled", className: "bg-sky-soft text-ink" },
  delivered: { label: "Sent", className: "bg-emerald-50 text-emerald-700" },
  failed: { label: "Couldn't send", className: "bg-rose-50 text-rose-700" },
};

export function ReminderItem({
  reminder,
  target,
  pending,
  onEdit,
  onCancel,
}: {
  reminder: Reminder;
  target: ReminderTargetOption | undefined;
  pending: boolean;
  onEdit: (timing: ReminderTiming) => Promise<ReminderActionResult<Reminder>>;
  onCancel: () => Promise<ReminderActionResult>;
}) {
  const [editing, setEditing] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [draft, setDraft] = useState<TimingDraft>(() => draftFromReminder(reminder));
  const [timingError, setTimingError] = useState<string | null>(null);
  const [banner, setBanner] = useState<string | null>(null);

  const active = reminder.status === "active";
  const title = reminder.targetTitle || "Item no longer available";
  // Offsets need a due/start time. If the target is not in the picker list, keep what it already has.
  const offsetAllowed = target ? target.dueAt !== null : reminder.offsetMinutes !== null;
  const status = STATUS[reminder.status];

  function startEdit() {
    setBanner(null);
    setTimingError(null);
    setConfirming(false);
    setDraft(draftFromReminder(reminder));
    setEditing(true);
  }

  async function saveEdit() {
    setTimingError(null);
    setBanner(null);
    const built = buildTiming(draft, offsetAllowed);
    if (!built.ok) {
      setTimingError(built.message);
      return;
    }
    const result = await onEdit(built.timing);
    if (result.ok) {
      setEditing(false);
      return;
    }
    if (isTimingField(result.field)) setTimingError(result.message);
    else setBanner(result.message);
  }

  async function confirmCancel() {
    setBanner(null);
    const result = await onCancel();
    if (!result.ok) setBanner(result.message);
  }

  return (
    <li className="card">
      <div className="space-y-2">
        <div className="flex flex-wrap items-center gap-2">
          <h3 className="min-w-0 break-words text-lg font-semibold text-ink">{title}</h3>
          <span className="rounded-pill bg-sky-softer px-2 py-0.5 text-xs font-semibold text-ink-muted">
            {TARGET_TYPE_LABEL[reminder.targetType]}
          </span>
          <span className={`rounded-pill px-2 py-0.5 text-xs font-semibold ${status.className}`}>
            {status.label}
          </span>
        </div>

        <p className="text-sm text-ink-muted">
          <LocalTime iso={reminder.remindAt} />
          {reminder.offsetMinutes !== null ? (
            <span> · {offsetText(reminder.offsetMinutes, reminder.targetType)}</span>
          ) : null}
        </p>

        {banner ? (
          <p role="alert" className="rounded-xl bg-rose-50 p-3 text-sm text-rose-700">
            {banner}
          </p>
        ) : null}

        {editing ? (
          <form
            noValidate
            aria-label={`Change time for ${title}`}
            className="space-y-3"
            onSubmit={(event) => {
              event.preventDefault();
              void saveEdit();
            }}
          >
            <TimingFields
              legend="New reminder time"
              draft={draft}
              onChange={(next) => {
                setTimingError(null);
                setDraft(next);
              }}
              offsetAllowed={offsetAllowed}
              disabled={pending}
              error={timingError}
            />
            <div className="flex flex-wrap gap-2">
              <button type="submit" disabled={pending} className="btn-primary px-4 py-1.5 text-sm">
                {pending ? "Saving…" : "Save"}
              </button>
              <button
                type="button"
                onClick={() => setEditing(false)}
                disabled={pending}
                className="btn-ghost px-4 py-1.5 text-sm"
              >
                Cancel
              </button>
            </div>
          </form>
        ) : confirming ? (
          <div role="group" aria-label={`Cancel reminder for ${title}`} className="space-y-2">
            <p className="text-sm text-ink">Cancel this reminder? It will not be sent.</p>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => void confirmCancel()}
                disabled={pending}
                className="rounded-pill bg-rose-600 px-4 py-1.5 text-sm font-semibold text-white hover:bg-rose-700 disabled:opacity-50"
              >
                {pending ? "Cancelling…" : "Cancel reminder"}
              </button>
              <button
                type="button"
                onClick={() => setConfirming(false)}
                disabled={pending}
                className="btn-ghost px-4 py-1.5 text-sm"
              >
                Keep reminder
              </button>
            </div>
          </div>
        ) : active ? (
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={startEdit}
              disabled={pending}
              aria-label={`Change time for ${title}`}
              className="btn-ghost px-3 py-1 text-sm"
            >
              Change time
            </button>
            <button
              type="button"
              onClick={() => {
                setBanner(null);
                setConfirming(true);
              }}
              disabled={pending}
              aria-label={`Cancel reminder for ${title}`}
              className="btn-ghost px-3 py-1 text-sm text-rose-700"
            >
              Cancel reminder
            </button>
          </div>
        ) : (
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => void confirmCancel()}
              disabled={pending}
              aria-label={`Remove reminder for ${title}`}
              className="btn-ghost px-3 py-1 text-sm text-rose-700"
            >
              Remove
            </button>
          </div>
        )}
      </div>
    </li>
  );
}
