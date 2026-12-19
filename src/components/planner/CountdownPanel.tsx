"use client";

import { useRouter } from "next/navigation";
import { useEffect, useId, useState } from "react";
import {
  createCountdownAction,
  deleteCountdownAction,
} from "@/app/planner/actions";
import type { ExamCountdown, PlannerActionResult } from "@/lib/planner/types";
import { countdownText, formatDate, localToday, type Feedback } from "./shared";

export function CountdownPanel({
  countdowns,
  today,
}: {
  countdowns: ExamCountdown[];
  /** The student's local date when the page was loaded, YYYY-MM-DD. */
  today: string;
}) {
  const router = useRouter();
  const uid = useId();
  const [label, setLabel] = useState("");
  const [examDate, setExamDate] = useState("");
  const [pending, setPending] = useState(false);
  const [feedback, setFeedback] = useState<Feedback | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  // The student's date can roll over while the page is open.
  const [currentToday, setCurrentToday] = useState(today);
  useEffect(() => {
    setCurrentToday(localToday());
  }, []);

  const errorFor = (scope: string) => (feedback?.scope === scope ? feedback : null);

  async function run(
    scope: string,
    action: () => Promise<PlannerActionResult>,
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

  const add = errorFor("add");
  const labelError = add?.field === "label" ? add.message : undefined;
  const dateError = add?.field === "examDate" ? add.message : undefined;
  const banner = add && add.field !== "label" && add.field !== "examDate" ? add.message : null;

  return (
    <section aria-labelledby={`${uid}-heading`} className="card mt-6 space-y-4">
      <h2 id={`${uid}-heading`} className="text-lg font-semibold">
        Exam countdowns
      </h2>

      {countdowns.length === 0 ? (
        <p className="text-sm text-ink-muted">No exam countdowns yet</p>
      ) : (
        <ul className="space-y-2">
          {countdowns.map((countdown) => {
            const deleting = deletingId === countdown.id;
            const deleteError = errorFor(`delete:${countdown.id}`);
            return (
              <li key={countdown.id} className="rounded-xl border border-sky-soft bg-white p-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="min-w-0">
                    <p className="break-words font-semibold">
                      {countdown.label} — {countdownText(countdown.daysRemaining)}
                    </p>
                    <p className="text-sm text-ink-muted">{formatDate(countdown.examDate)}</p>
                  </div>
                  <button
                    type="button"
                    disabled={pending}
                    aria-label={`Delete countdown ${countdown.label}`}
                    onClick={() => {
                      setFeedback(null);
                      setDeletingId(countdown.id);
                    }}
                    className="btn-ghost px-3 py-1 text-xs"
                  >
                    Delete
                  </button>
                </div>

                {deleting ? (
                  <div
                    role="alertdialog"
                    aria-label={`Delete countdown ${countdown.label}`}
                    className="mt-2 space-y-1.5 rounded-xl bg-rose-50 p-2 text-xs text-rose-800"
                  >
                    <p>Delete “{countdown.label}”? This can&apos;t be undone.</p>
                    {deleteError ? <p role="alert">{deleteError.message}</p> : null}
                    <div className="flex gap-2">
                      <button
                        type="button"
                        disabled={pending}
                        onClick={() =>
                          run(
                            `delete:${countdown.id}`,
                            () => deleteCountdownAction(countdown.id),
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
      )}

      <form
        aria-label="Add exam countdown"
        noValidate
        className="space-y-3"
        onSubmit={(event) => {
          event.preventDefault();
          void run(
            "add",
            () => createCountdownAction({ label, examDate, today: currentToday }),
            () => {
              setLabel("");
              setExamDate("");
            }
          );
        }}
      >
        {banner ? (
          <p role="alert" className="rounded-xl bg-rose-50 p-2 text-sm text-rose-700">
            {banner}
          </p>
        ) : null}
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="min-w-0">
            <label htmlFor={`${uid}-label`} className="mb-1 block text-sm font-semibold">
              Exam name
            </label>
            <input
              id={`${uid}-label`}
              type="text"
              value={label}
              disabled={pending}
              onChange={(event) => setLabel(event.target.value)}
              className="input-field py-1.5 text-sm"
              aria-invalid={labelError ? true : undefined}
              aria-describedby={labelError ? `${uid}-label-error` : undefined}
            />
            {labelError ? (
              <p id={`${uid}-label-error`} className="mt-1 text-xs text-rose-600">
                {labelError}
              </p>
            ) : null}
          </div>
          <div className="min-w-0">
            <label htmlFor={`${uid}-date`} className="mb-1 block text-sm font-semibold">
              Exam date
            </label>
            <input
              id={`${uid}-date`}
              type="date"
              value={examDate}
              disabled={pending}
              onChange={(event) => setExamDate(event.target.value)}
              className="input-field py-1.5 text-sm"
              aria-invalid={dateError ? true : undefined}
              aria-describedby={dateError ? `${uid}-date-error` : undefined}
            />
            {dateError ? (
              <p id={`${uid}-date-error`} className="mt-1 text-xs text-rose-600">
                {dateError}
              </p>
            ) : null}
          </div>
        </div>
        <button type="submit" disabled={pending} className="btn-primary px-4 py-1.5 text-sm">
          {pending ? "Saving…" : "Add countdown"}
        </button>
      </form>
    </section>
  );
}
