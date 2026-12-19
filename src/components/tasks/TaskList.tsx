"use client";

import { useEffect, useId, useState } from "react";
import {
  completeTaskAction,
  createTaskAction,
  editTaskAction,
  removeTaskAction,
  type TaskActionResult,
} from "@/app/tasks/actions";
import { PRIORITIES, type Priority } from "@/lib/core/validation";
import type { Task } from "@/lib/services/tasks/service";

const GENERIC_ERROR = "Something went wrong. Please try again.";

const MONTHS = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
];

const PRIORITY_STYLE: Record<Priority, string> = {
  Low: "bg-sky-soft text-ink",
  Medium: "bg-amber-100 text-amber-800",
  High: "bg-rose-100 text-rose-700",
};

/** Today's date as YYYY-MM-DD in the student's local time zone. */
function localToday(): string {
  const now = new Date();
  const month = String(now.getMonth() + 1).padStart(2, "0");
  const day = String(now.getDate()).padStart(2, "0");
  return `${now.getFullYear()}-${month}-${day}`;
}

/** Format a YYYY-MM-DD string without going through a Date object. */
function formatDate(value: string): string {
  const [year, month, day] = value.split("-");
  const name = MONTHS[Number(month) - 1];
  return name ? `${name} ${Number(day)}, ${year}` : value;
}

interface FormValues {
  title: string;
  dueDate: string;
  priority: string;
}

interface FormError {
  message: string;
  field?: string;
}

/** Title, due date and priority fields, used for both adding and editing. */
function TaskForm({
  initial,
  submitLabel,
  pendingLabel,
  pending,
  autoFocus,
  heading,
  onSubmit,
  onCancel,
}: {
  initial: FormValues;
  submitLabel: string;
  pendingLabel: string;
  pending: boolean;
  autoFocus?: boolean;
  heading: string;
  /** Resolves with the action result; failures are shown inline. */
  onSubmit: (values: FormValues) => Promise<TaskActionResult>;
  onCancel?: () => void;
}) {
  const [values, setValues] = useState<FormValues>(initial);
  const [error, setError] = useState<FormError | null>(null);
  const baseId = useId();
  const titleId = `${baseId}-title`;
  const dueId = `${baseId}-due`;
  const priorityId = `${baseId}-priority`;
  const errorId = (field: string) => `${baseId}-${field}-error`;

  const fieldError = (field: string) =>
    error && error.field === field ? error.message : null;
  const bannerError = error && !["title", "dueDate", "priority"].includes(error.field ?? "")
    ? error.message
    : null;

  async function submit() {
    setError(null);
    const result = await onSubmit(values);
    if (!result.ok) {
      setError({ message: result.message, field: result.field });
      return;
    }
    // After a successful add the form is cleared; after an edit it unmounts.
    setValues(initial);
  }

  function field(name: "title" | "dueDate" | "priority") {
    const message = fieldError(name);
    return {
      "aria-invalid": message ? true : undefined,
      "aria-describedby": message ? errorId(name) : undefined,
    } as const;
  }

  return (
    <form
      noValidate
      aria-label={heading}
      className="space-y-3"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
      onKeyDown={(event) => {
        if (event.key === "Escape" && onCancel) onCancel();
      }}
    >
      <div>
        <label htmlFor={titleId} className="mb-1 block text-sm font-medium text-ink">
          Task
        </label>
        <input
          id={titleId}
          autoFocus={autoFocus}
          value={values.title}
          disabled={pending}
          onChange={(event) => setValues({ ...values, title: event.target.value })}
          placeholder="What do you need to do?"
          className="input-field"
          {...field("title")}
        />
        {fieldError("title") ? (
          <p id={errorId("title")} className="mt-1 text-xs text-rose-600">
            {fieldError("title")}
          </p>
        ) : null}
      </div>

      <div className="grid gap-3 sm:grid-cols-2">
        <div>
          <label htmlFor={dueId} className="mb-1 block text-sm font-medium text-ink">
            Due date <span className="font-normal text-ink-muted">(optional)</span>
          </label>
          <input
            id={dueId}
            type="date"
            value={values.dueDate}
            disabled={pending}
            onChange={(event) => setValues({ ...values, dueDate: event.target.value })}
            className="input-field"
            {...field("dueDate")}
          />
          {fieldError("dueDate") ? (
            <p id={errorId("dueDate")} className="mt-1 text-xs text-rose-600">
              {fieldError("dueDate")}
            </p>
          ) : null}
        </div>

        <div>
          <label htmlFor={priorityId} className="mb-1 block text-sm font-medium text-ink">
            Priority <span className="font-normal text-ink-muted">(optional)</span>
          </label>
          <select
            id={priorityId}
            value={values.priority}
            disabled={pending}
            onChange={(event) => setValues({ ...values, priority: event.target.value })}
            className="input-field"
            {...field("priority")}
          >
            <option value="">None</option>
            {PRIORITIES.map((priority) => (
              <option key={priority} value={priority}>
                {priority}
              </option>
            ))}
          </select>
          {fieldError("priority") ? (
            <p id={errorId("priority")} className="mt-1 text-xs text-rose-600">
              {fieldError("priority")}
            </p>
          ) : null}
        </div>
      </div>

      {bannerError ? (
        <p role="alert" className="text-sm text-rose-600">
          {bannerError}
        </p>
      ) : null}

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

function TaskRow({
  task,
  today,
  pending,
  editing,
  deleting,
  deleteError,
  onToggle,
  onStartEdit,
  onStartDelete,
  onCancel,
  onEdit,
  onConfirmDelete,
}: {
  task: Task;
  today: string | null;
  pending: boolean;
  editing: boolean;
  deleting: boolean;
  deleteError: string | null;
  onToggle: (completed: boolean) => void;
  onStartEdit: () => void;
  onStartDelete: () => void;
  onCancel: () => void;
  onEdit: (values: FormValues) => Promise<TaskActionResult>;
  onConfirmDelete: () => void;
}) {
  if (editing) {
    return (
      <li className="rounded-xl bg-sky-softer p-3">
        <TaskForm
          heading={`Edit task ${task.title}`}
          initial={{
            title: task.title,
            dueDate: task.dueDate ?? "",
            priority: task.priority ?? "",
          }}
          submitLabel="Save"
          pendingLabel="Saving…"
          pending={pending}
          autoFocus
          onSubmit={onEdit}
          onCancel={onCancel}
        />
      </li>
    );
  }

  const overdue = !task.completed && task.dueDate !== null && today !== null && task.dueDate < today;

  return (
    <li className="rounded-xl bg-white p-3 shadow-soft">
      <div className="flex items-start gap-3">
        <input
          type="checkbox"
          checked={task.completed}
          disabled={pending}
          onChange={(event) => onToggle(event.target.checked)}
          aria-label={
            task.completed
              ? `Mark "${task.title}" as not done`
              : `Mark "${task.title}" as done`
          }
          className="mt-1 h-5 w-5 shrink-0 accent-sky-deep"
        />

        <div className="min-w-0 flex-1">
          <p
            className={`break-words font-medium ${
              task.completed ? "text-ink-muted line-through" : "text-ink"
            }`}
          >
            {task.title}
          </p>
          <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-ink-muted">
            {task.dueDate ? <span>Due {formatDate(task.dueDate)}</span> : null}
            {overdue ? (
              <span className="rounded-pill bg-rose-100 px-2 py-0.5 font-semibold text-rose-700">
                Overdue
              </span>
            ) : null}
            {task.priority ? (
              <span
                className={`rounded-pill px-2 py-0.5 font-semibold ${PRIORITY_STYLE[task.priority]}`}
              >
                {task.priority} priority
              </span>
            ) : null}
          </div>
        </div>

        <div className="flex shrink-0 gap-1">
          <button
            type="button"
            disabled={pending}
            onClick={onStartEdit}
            aria-label={`Edit task ${task.title}`}
            className="btn-ghost px-3 py-1 text-xs"
          >
            Edit
          </button>
          <button
            type="button"
            disabled={pending}
            onClick={onStartDelete}
            aria-label={`Delete task ${task.title}`}
            className="btn-ghost px-3 py-1 text-xs"
          >
            Delete
          </button>
        </div>
      </div>

      {deleting ? (
        <div
          role="alertdialog"
          aria-label={`Delete ${task.title}`}
          className="mt-3 space-y-2 rounded-xl bg-rose-50 p-3 text-sm text-rose-800"
        >
          <p>Delete “{task.title}”? This can&apos;t be undone.</p>
          {deleteError ? <p role="alert">{deleteError}</p> : null}
          <div className="flex gap-2">
            <button
              type="button"
              disabled={pending}
              onClick={onConfirmDelete}
              className="rounded-pill bg-rose-500 px-4 py-1.5 text-xs font-semibold text-white hover:bg-rose-600 disabled:opacity-50"
            >
              {pending ? "Deleting…" : "Delete"}
            </button>
            <button
              type="button"
              disabled={pending}
              onClick={onCancel}
              className="btn-ghost px-4 py-1.5 text-xs"
            >
              Cancel
            </button>
          </div>
        </div>
      ) : null}
    </li>
  );
}

export function TaskList({ tasks }: { tasks: Task[] }) {
  const [pending, setPending] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [banner, setBanner] = useState<string | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  // Set after mount so the server and first client render agree.
  const [today, setToday] = useState<string | null>(null);

  useEffect(() => {
    setToday(localToday());
  }, []);

  /** Run an action; failures that throw become a generic error result. */
  async function run(action: () => Promise<TaskActionResult>): Promise<TaskActionResult> {
    setPending(true);
    try {
      return await action();
    } catch {
      return { ok: false, message: GENERIC_ERROR };
    } finally {
      setPending(false);
    }
  }

  async function toggle(task: Task, completed: boolean) {
    setBanner(null);
    const result = await run(() => completeTaskAction(task.id, completed));
    if (!result.ok) setBanner(result.message);
  }

  async function confirmDelete(task: Task) {
    setDeleteError(null);
    const result = await run(() => removeTaskAction(task.id));
    if (!result.ok) {
      setDeleteError(result.message);
      return;
    }
    setDeletingId(null);
  }

  async function edit(task: Task, values: FormValues): Promise<TaskActionResult> {
    setBanner(null);
    const result = await run(() =>
      editTaskAction(task.id, {
        title: values.title,
        dueDate: values.dueDate,
        priority: values.priority,
      })
    );
    if (result.ok) setEditingId(null);
    return result;
  }

  function add(values: FormValues): Promise<TaskActionResult> {
    setBanner(null);
    return run(() =>
      createTaskAction({
        title: values.title,
        dueDate: values.dueDate,
        priority: values.priority,
      })
    );
  }

  return (
    <div className="space-y-6">
      <section aria-label="Add a task" className="card">
        <TaskForm
          heading="Add a task"
          initial={{ title: "", dueDate: "", priority: "" }}
          submitLabel="Add task"
          pendingLabel="Adding…"
          pending={pending}
          autoFocus={tasks.length === 0}
          onSubmit={add}
        />
      </section>

      {banner ? (
        <p role="alert" className="rounded-xl bg-rose-50 p-3 text-sm text-rose-700">
          {banner}
        </p>
      ) : null}

      {tasks.length === 0 ? (
        <div className="rounded-xl bg-sky-softer p-6 text-center text-sm text-ink-muted">
          <p className="font-semibold text-ink">No tasks yet</p>
          <p className="mt-1">Add your first task or assignment above to get started.</p>
        </div>
      ) : (
        <ul aria-label="Tasks" className="space-y-2">
          {tasks.map((task) => (
            <TaskRow
              key={task.id}
              task={task}
              today={today}
              pending={pending}
              editing={editingId === task.id}
              deleting={deletingId === task.id}
              deleteError={deleteError}
              onToggle={(completed) => void toggle(task, completed)}
              onStartEdit={() => {
                setBanner(null);
                setDeletingId(null);
                setEditingId(task.id);
              }}
              onStartDelete={() => {
                setBanner(null);
                setDeleteError(null);
                setEditingId(null);
                setDeletingId(task.id);
              }}
              onCancel={() => {
                setEditingId(null);
                setDeletingId(null);
                setDeleteError(null);
              }}
              onEdit={(values) => edit(task, values)}
              onConfirmDelete={() => void confirmDelete(task)}
            />
          ))}
        </ul>
      )}
    </div>
  );
}
