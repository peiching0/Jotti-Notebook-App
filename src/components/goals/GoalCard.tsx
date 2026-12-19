"use client";

import { useEffect, useId, useState } from "react";
import type { Goal, GoalActionResult } from "@/lib/services/goals/types";
import { GoalForm } from "./GoalForm";
import { GoalReminder } from "./GoalReminder";
import { ProgressBar } from "./ProgressBar";

const PROGRESS_MESSAGE = "Progress must be a whole number from 0 to 100.";

export interface GoalCardHandlers {
  onEdit: (
    id: string,
    input: { title: string; description: string }
  ) => Promise<GoalActionResult<Goal>>;
  onDelete: (id: string) => Promise<GoalActionResult>;
  onProgress: (id: string, progress: number) => Promise<GoalActionResult<Goal>>;
  onComplete: (id: string) => Promise<GoalActionResult<Goal>>;
  onReminder: (id: string, at: string) => Promise<GoalActionResult<{ remindAt: string }>>;
}

export function GoalCard({
  goal,
  pending,
  handlers,
}: {
  goal: Goal;
  pending: boolean;
  handlers: GoalCardHandlers;
}) {
  const baseId = useId();
  const progressId = `${baseId}-progress`;
  const progressErrorId = `${baseId}-progress-error`;
  const [editing, setEditing] = useState(false);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [draft, setDraft] = useState(String(goal.progress));
  const [progressError, setProgressError] = useState<string | null>(null);
  const [banner, setBanner] = useState<string | null>(null);

  // Keep the input in step with the saved value (e.g. after refresh or completion).
  useEffect(() => {
    setDraft(String(goal.progress));
  }, [goal.progress]);

  async function updateProgress() {
    setProgressError(null);
    setBanner(null);
    const trimmed = draft.trim();
    const parsed = trimmed === "" ? Number.NaN : Number(trimmed);
    if (!Number.isFinite(parsed)) {
      setProgressError(PROGRESS_MESSAGE);
      return;
    }
    // Non-integers are sent as typed so the server's validation message is shown (R20.4).
    const result = await handlers.onProgress(goal.id, parsed);
    if (!result.ok) {
      if (result.field === "progress") setProgressError(result.message);
      else setBanner(result.message);
    }
  }

  async function complete() {
    setProgressError(null);
    setBanner(null);
    const result = await handlers.onComplete(goal.id);
    if (!result.ok) setBanner(result.message);
  }

  async function remove() {
    setBanner(null);
    const result = await handlers.onDelete(goal.id);
    if (!result.ok) {
      setBanner(result.message);
      return;
    }
    setConfirmingDelete(false);
  }

  if (editing) {
    return (
      <GoalForm
        heading={`Edit ${goal.title}`}
        initialTitle={goal.title}
        initialDescription={goal.description}
        submitLabel="Save"
        pendingLabel="Saving…"
        pending={pending}
        autoFocus
        onSubmit={async (input) => {
          const result = await handlers.onEdit(goal.id, input);
          if (result.ok) setEditing(false);
          return result;
        }}
        onCancel={() => setEditing(false)}
      />
    );
  }

  const sliderValue = Math.min(100, Math.max(0, Math.round(Number(draft) || 0)));

  return (
    <div className="space-y-3">
      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-2">
          <h3 className="break-words text-lg font-semibold text-ink">{goal.title}</h3>
          {goal.completed ? (
            <span className="rounded-pill bg-emerald-100 px-2 py-0.5 text-xs font-semibold text-emerald-800">
              Completed
            </span>
          ) : null}
        </div>
        {goal.description ? (
          <p className="mt-1 whitespace-pre-wrap break-words text-sm text-ink-muted">
            {goal.description}
          </p>
        ) : null}
      </div>

      <ProgressBar title={goal.title} progress={goal.progress} completed={goal.completed} />

      {!goal.completed ? (
        <form
          noValidate
          aria-label={`Update progress for ${goal.title}`}
          className="space-y-1"
          onSubmit={(event) => {
            event.preventDefault();
            void updateProgress();
          }}
        >
          <div className="flex flex-wrap items-end gap-2">
            <div className="space-y-1">
              <label htmlFor={progressId} className="block text-sm font-semibold text-ink">
                Progress (%)
              </label>
              <input
                id={progressId}
                type="number"
                inputMode="numeric"
                min={0}
                max={100}
                step={1}
                value={draft}
                onChange={(event) => {
                  setDraft(event.target.value);
                  setProgressError(null);
                }}
                disabled={pending}
                className="input-field w-28"
                aria-invalid={progressError ? true : undefined}
                aria-describedby={progressError ? progressErrorId : undefined}
              />
            </div>
            <input
              type="range"
              min={0}
              max={100}
              step={1}
              value={sliderValue}
              onChange={(event) => {
                setDraft(event.target.value);
                setProgressError(null);
              }}
              disabled={pending}
              aria-label={`Progress slider for ${goal.title}`}
              className="min-w-[8rem] flex-1"
            />
            <button type="submit" disabled={pending} className="btn-primary px-4 py-2 text-sm">
              Update
            </button>
          </div>
          {progressError ? (
            <p id={progressErrorId} role="alert" className="text-sm text-rose-600">
              {progressError}
            </p>
          ) : null}
        </form>
      ) : null}

      {banner ? (
        <p role="alert" className="rounded-xl bg-rose-50 p-3 text-sm text-rose-700">
          {banner}
        </p>
      ) : null}

      {confirmingDelete ? (
        <div role="group" aria-label={`Delete ${goal.title}`} className="space-y-2">
          <p className="text-sm text-ink">Delete “{goal.title}”? This cannot be undone.</p>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => void remove()}
              disabled={pending}
              className="rounded-pill bg-rose-600 px-4 py-1.5 text-sm font-semibold text-white hover:bg-rose-700 disabled:opacity-50"
            >
              {pending ? "Deleting…" : "Delete goal"}
            </button>
            <button
              type="button"
              onClick={() => setConfirmingDelete(false)}
              disabled={pending}
              className="btn-ghost px-4 py-1.5 text-sm"
            >
              Cancel
            </button>
          </div>
        </div>
      ) : (
        <div className="flex flex-wrap gap-2">
          {!goal.completed ? (
            <button
              type="button"
              onClick={() => void complete()}
              disabled={pending}
              aria-label={`Mark ${goal.title} complete`}
              className="btn-primary px-3 py-1 text-sm"
            >
              Mark complete
            </button>
          ) : null}
          <button
            type="button"
            onClick={() => {
              setBanner(null);
              setEditing(true);
            }}
            disabled={pending}
            aria-label={`Edit ${goal.title}`}
            className="btn-ghost px-3 py-1 text-sm"
          >
            Edit
          </button>
          <button
            type="button"
            onClick={() => {
              setBanner(null);
              setConfirmingDelete(true);
            }}
            disabled={pending}
            aria-label={`Delete ${goal.title}`}
            className="btn-ghost px-3 py-1 text-sm text-rose-700"
          >
            Delete
          </button>
        </div>
      )}

      <GoalReminder goal={goal} pending={pending} onSubmit={handlers.onReminder} />
    </div>
  );
}
