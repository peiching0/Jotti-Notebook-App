"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMemo, useState } from "react";
import {
  createPlanItemAction,
  deletePlanItemAction,
  editPlanItemAction,
  togglePlanItemAction,
} from "@/app/planner/actions";
import type {
  CalendarDay,
  DateRange,
  PlannerActionResult,
  PlannerView as PlannerViewKind,
  ProgressCounts,
  StudyPlanItem,
} from "@/lib/planner/types";
import { ItemForm, type ItemFormValues } from "./ItemForm";
import { MonthGrid } from "./MonthGrid";
import {
  formatDate,
  formatMonth,
  plannerHref,
  stepDate,
  type Feedback,
  type SubjectOption,
} from "./shared";

const VIEW_TABS: { view: PlannerViewKind; label: string }[] = [
  { view: "day", label: "Day" },
  { view: "week", label: "Week" },
  { view: "calendar", label: "Calendar" },
];

const PRIORITY_STYLES: Record<string, string> = {
  High: "bg-rose-100 text-rose-700",
  Medium: "bg-amber-100 text-amber-800",
  Low: "bg-emerald-100 text-emerald-700",
};

function periodTitle(view: PlannerViewKind, date: string, range: DateRange): string {
  if (view === "day") return formatDate(date, { weekday: "long", month: "long", day: "numeric", year: "numeric" });
  if (view === "calendar") return formatMonth(date);
  const options = { month: "short", day: "numeric" } as const;
  return `${formatDate(range.from, options)} – ${formatDate(range.to, { ...options, year: "numeric" })}`;
}

function groupByDate(items: StudyPlanItem[]): { date: string; items: StudyPlanItem[] }[] {
  const groups: { date: string; items: StudyPlanItem[] }[] = [];
  for (const item of items) {
    const last = groups[groups.length - 1];
    if (last && last.date === item.scheduledDate) last.items.push(item);
    else groups.push({ date: item.scheduledDate, items: [item] });
  }
  return groups;
}

export function PlannerView({
  view,
  date,
  today,
  range,
  items,
  progress,
  days,
  subjects,
}: {
  view: PlannerViewKind;
  /** The date the period is built around, YYYY-MM-DD. */
  date: string;
  /** The student's local date, YYYY-MM-DD. */
  today: string;
  range: DateRange;
  /** Plan items in the period, sorted. */
  items: StudyPlanItem[];
  /** Completed and total counts for the day and week views; null for the calendar. */
  progress: ProgressCounts | null;
  /** The month's days for the calendar view; null otherwise. */
  days: CalendarDay[] | null;
  subjects: SubjectOption[];
}) {
  const router = useRouter();
  const [adding, setAdding] = useState(false);
  const [formKey, setFormKey] = useState(0);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [feedback, setFeedback] = useState<Feedback | null>(null);

  const groups = useMemo(() => groupByDate(items), [items]);
  const errorFor = (scope: string) => (feedback?.scope === scope ? feedback : null);

  const previous = stepDate(view, date, -1);
  const next = stepDate(view, date, 1);

  /** Run a mutation; keep the form open and show the message on failure. */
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

  const navLink = (target: string | null, label: string) =>
    target === null ? (
      <span aria-disabled="true" className="btn-ghost px-3 py-1 text-sm opacity-50">
        {label}
      </span>
    ) : (
      <Link href={plannerHref(view, target, today)} className="btn-ghost px-3 py-1 text-sm">
        {label}
      </Link>
    );

  const addForm = (autoFocus: boolean, onCancel?: () => void) => (
    <ItemForm
      key={formKey}
      label="Add plan item"
      initial={{ title: "", scheduledDate: date, priority: "", subjectId: "" }}
      subjects={subjects}
      submitLabel="Add item"
      pendingLabel="Adding…"
      pending={pending}
      error={errorFor("add")}
      autoFocus={autoFocus}
      onSubmit={(values) =>
        run(
          "add",
          () =>
            createPlanItemAction({
              title: values.title,
              scheduledDate: values.scheduledDate,
              priority: values.priority,
              subjectId: values.subjectId,
            }),
          () => {
            setAdding(false);
            setFormKey((key) => key + 1);
          }
        )
      }
      onCancel={onCancel}
    />
  );

  const itemRow = (item: StudyPlanItem) => {
    if (editingId === item.id) {
      const initial: ItemFormValues = {
        title: item.title,
        scheduledDate: item.scheduledDate,
        priority: item.priority ?? "",
        subjectId: item.subjectId ?? "",
      };
      return (
        <li key={item.id} className="card">
          <ItemForm
            label={`Edit ${item.title}`}
            initial={initial}
            subjects={subjects}
            submitLabel="Save changes"
            pendingLabel="Saving…"
            pending={pending}
            error={errorFor(`edit:${item.id}`)}
            autoFocus
            onSubmit={(values) =>
              run(
                `edit:${item.id}`,
                () =>
                  editPlanItemAction(item.id, {
                    title: values.title,
                    scheduledDate: values.scheduledDate,
                    priority: values.priority,
                    subjectId: values.subjectId,
                  }),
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

    const deleting = deletingId === item.id;
    const rowError = errorFor(`toggle:${item.id}`) ?? errorFor(`delete:${item.id}`);
    return (
      <li key={item.id} className="rounded-xl border border-sky-soft bg-white p-3">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="flex min-w-0 items-start gap-3">
            <input
              type="checkbox"
              checked={item.completed}
              disabled={pending}
              aria-label={`Mark ${item.title} as ${item.completed ? "not completed" : "completed"}`}
              onChange={(event) =>
                run(
                  `toggle:${item.id}`,
                  () => togglePlanItemAction(item.id, event.target.checked),
                  () => undefined
                )
              }
              className="mt-1 h-4 w-4 shrink-0 accent-sky-deep"
            />
            <div className="min-w-0">
              <p
                className={`break-words font-semibold ${
                  item.completed ? "text-ink-muted line-through" : ""
                }`}
              >
                {item.title}
              </p>
              <div className="mt-1 flex flex-wrap items-center gap-1.5 text-xs">
                {item.priority ? (
                  <span
                    className={`rounded-pill px-2 py-0.5 font-semibold ${PRIORITY_STYLES[item.priority]}`}
                  >
                    {item.priority}
                  </span>
                ) : null}
                {item.subjectName ? (
                  <span className="inline-flex items-center gap-1 rounded-pill bg-sky-softer px-2 py-0.5 text-ink">
                    <span
                      aria-hidden="true"
                      className="h-2 w-2 rounded-full"
                      style={{ backgroundColor: item.subjectColor ?? undefined }}
                    />
                    {item.subjectName}
                  </span>
                ) : null}
              </div>
            </div>
          </div>
          <div className="flex shrink-0 gap-1">
            <button
              type="button"
              disabled={pending}
              aria-label={`Edit ${item.title}`}
              onClick={() => {
                setFeedback(null);
                setDeletingId(null);
                setEditingId(item.id);
              }}
              className="btn-ghost px-3 py-1 text-xs"
            >
              Edit
            </button>
            <button
              type="button"
              disabled={pending}
              aria-label={`Delete ${item.title}`}
              onClick={() => {
                setFeedback(null);
                setEditingId(null);
                setDeletingId(item.id);
              }}
              className="btn-ghost px-3 py-1 text-xs"
            >
              Delete
            </button>
          </div>
        </div>

        {rowError && !deleting ? (
          <p role="alert" className="mt-2 rounded-xl bg-rose-50 p-2 text-xs text-rose-700">
            {rowError.message}
          </p>
        ) : null}

        {deleting ? (
          <div
            role="alertdialog"
            aria-label={`Delete ${item.title}`}
            className="mt-2 space-y-1.5 rounded-xl bg-rose-50 p-2 text-xs text-rose-800"
          >
            <p>Delete “{item.title}”? This can&apos;t be undone.</p>
            {rowError ? <p role="alert">{rowError.message}</p> : null}
            <div className="flex gap-2">
              <button
                type="button"
                disabled={pending}
                onClick={() =>
                  run(
                    `delete:${item.id}`,
                    () => deletePlanItemAction(item.id),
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
  };

  const hasContent =
    items.length > 0 ||
    (days ?? []).some((day) => day.deadlines.length > 0 || day.countdowns.length > 0);

  return (
    <div className="space-y-6">
      <nav aria-label="Planner views" className="flex gap-1">
        {VIEW_TABS.map((tab) => (
          <Link
            key={tab.view}
            href={plannerHref(tab.view, date, today)}
            aria-current={tab.view === view ? "page" : undefined}
            className={`rounded-pill px-4 py-1.5 text-sm font-semibold ${
              tab.view === view ? "bg-sky-deep text-white" : "text-ink-muted hover:bg-sky-softer"
            }`}
          >
            {tab.label}
          </Link>
        ))}
      </nav>

      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex gap-1" role="group" aria-label="Change period">
          {navLink(previous, "Previous")}
          {navLink(today, "Today")}
          {navLink(next, "Next")}
        </div>
        <h2 aria-live="polite" className="text-lg font-semibold">
          {periodTitle(view, date, range)}
        </h2>
      </div>

      {progress && progress.total > 0 ? (
        <div>
          <p className="mb-1 text-sm font-semibold" id="planner-progress-label">
            {progress.completed} of {progress.total} completed
          </p>
          <div
            role="progressbar"
            aria-labelledby="planner-progress-label"
            aria-valuemin={0}
            aria-valuemax={progress.total}
            aria-valuenow={progress.completed}
            className="h-2 w-full overflow-hidden rounded-pill bg-sky-soft"
          >
            <div
              className="h-full rounded-pill bg-sky-deep"
              style={{ width: `${Math.round((progress.completed / progress.total) * 100)}%` }}
            />
          </div>
        </div>
      ) : null}

      {view === "calendar" && days ? (
        <>
          <MonthGrid range={range} days={days} today={today} />
          <p className="flex flex-wrap gap-3 text-xs text-ink-muted">
            <span>
              <span aria-hidden="true" className="mr-1 inline-block h-2 w-2 rounded-full bg-sky-deep" />
              Study item
            </span>
            <span>
              <span aria-hidden="true" className="mr-1 inline-block h-2 w-2 rounded-sm bg-amber-500" />
              Assignment due
            </span>
            <span>
              <span aria-hidden="true" className="mr-1 inline-block h-2 w-2 rounded-full bg-rose-500" />
              Exam
            </span>
          </p>
        </>
      ) : null}

      {!hasContent ? (
        <section aria-labelledby="planner-empty" className="card space-y-3">
          <div>
            <h2 id="planner-empty" className="font-semibold">
              Nothing planned for this period
            </h2>
            <p className="mt-1 text-sm text-ink-muted">
              Add a study item to start planning.
            </p>
          </div>
          {addForm(false)}
        </section>
      ) : (
        <section aria-labelledby="planner-items" className="space-y-3">
          <div className="flex items-center justify-between gap-2">
            <h2 id="planner-items" className="text-lg font-semibold">
              {view === "day" ? "Plan" : view === "week" ? "This week" : "Study items this month"}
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
                Add item
              </button>
            ) : null}
          </div>

          {adding
            ? <div className="card">
                {addForm(true, () => {
                  setFeedback(null);
                  setAdding(false);
                })}
              </div>
            : null}

          {items.length === 0 ? (
            <p className="text-sm text-ink-muted">No study items in this period.</p>
          ) : view === "day" ? (
            <ul className="space-y-2">{items.map(itemRow)}</ul>
          ) : (
            <div className="space-y-4">
              {groups.map((group) => (
                <section key={group.date} aria-label={formatDate(group.date)}>
                  <h3 className="mb-1.5 text-sm font-semibold text-ink-muted">
                    {formatDate(group.date)}
                  </h3>
                  <ul className="space-y-2">{group.items.map(itemRow)}</ul>
                </section>
              ))}
            </div>
          )}
        </section>
      )}
    </div>
  );
}
