"use client";

import { useId, useState } from "react";
import { PRIORITY_LEVELS, type Feedback, type SubjectOption } from "./shared";

export interface ItemFormValues {
  title: string;
  scheduledDate: string;
  /** "" means no priority. */
  priority: string;
  /** "" means no subject. */
  subjectId: string;
}

type FieldName = "title" | "scheduledDate" | "priority" | "subjectId";

const isFieldName = (field: string | undefined): field is FieldName =>
  field === "title" ||
  field === "scheduledDate" ||
  field === "priority" ||
  field === "subjectId";

export function ItemForm({
  label,
  initial,
  subjects,
  submitLabel,
  pendingLabel,
  pending,
  error,
  autoFocus,
  onSubmit,
  onCancel,
}: {
  label: string;
  initial: ItemFormValues;
  subjects: SubjectOption[];
  submitLabel: string;
  pendingLabel: string;
  pending: boolean;
  error: Feedback | null;
  autoFocus?: boolean;
  onSubmit: (values: ItemFormValues) => void;
  onCancel?: () => void;
}) {
  const [title, setTitle] = useState(initial.title);
  const [scheduledDate, setScheduledDate] = useState(initial.scheduledDate);
  const [priority, setPriority] = useState(initial.priority);
  const [subjectId, setSubjectId] = useState(initial.subjectId);
  const [dismissed, setDismissed] = useState<Feedback | null>(null);
  const uid = useId();

  const active = error && error !== dismissed ? error : null;
  const fieldMessage = (field: FieldName) =>
    active && active.field === field ? active.message : undefined;
  const banner = active && !isFieldName(active.field) ? active.message : null;

  const ids = {
    title: `${uid}-title`,
    scheduledDate: `${uid}-date`,
    priority: `${uid}-priority`,
    subjectId: `${uid}-subject`,
  };

  const describe = (field: FieldName) => {
    const message = fieldMessage(field);
    return {
      "aria-invalid": message ? true : undefined,
      "aria-describedby": message ? `${ids[field]}-error` : undefined,
    } as const;
  };

  const fieldError = (field: FieldName) => {
    const message = fieldMessage(field);
    return message ? (
      <p id={`${ids[field]}-error`} className="mt-1 text-xs text-rose-600">
        {message}
      </p>
    ) : null;
  };

  const touch = () => setDismissed(error);

  return (
    <form
      aria-label={label}
      noValidate
      className="space-y-3"
      onSubmit={(event) => {
        event.preventDefault();
        onSubmit({ title, scheduledDate, priority, subjectId });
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

      <div>
        <label htmlFor={ids.title} className="mb-1 block text-sm font-semibold">
          Title
        </label>
        <input
          id={ids.title}
          type="text"
          value={title}
          autoFocus={autoFocus}
          disabled={pending}
          onChange={(event) => {
            touch();
            setTitle(event.target.value);
          }}
          className="input-field py-1.5 text-sm"
          {...describe("title")}
        />
        {fieldError("title")}
      </div>

      <div className="grid gap-3 sm:grid-cols-3">
        <div className="min-w-0">
          <label htmlFor={ids.scheduledDate} className="mb-1 block text-sm font-semibold">
            Date
          </label>
          <input
            id={ids.scheduledDate}
            type="date"
            value={scheduledDate}
            disabled={pending}
            onChange={(event) => {
              touch();
              setScheduledDate(event.target.value);
            }}
            className="input-field py-1.5 text-sm"
            {...describe("scheduledDate")}
          />
          {fieldError("scheduledDate")}
        </div>

        <div className="min-w-0">
          <label htmlFor={ids.priority} className="mb-1 block text-sm font-semibold">
            Priority
          </label>
          <select
            id={ids.priority}
            value={priority}
            disabled={pending}
            onChange={(event) => {
              touch();
              setPriority(event.target.value);
            }}
            className="input-field py-1.5 text-sm"
            {...describe("priority")}
          >
            <option value="">None</option>
            {PRIORITY_LEVELS.map((level) => (
              <option key={level} value={level}>
                {level}
              </option>
            ))}
          </select>
          {fieldError("priority")}
        </div>

        <div className="min-w-0">
          <label htmlFor={ids.subjectId} className="mb-1 block text-sm font-semibold">
            Subject
          </label>
          <select
            id={ids.subjectId}
            value={subjectId}
            disabled={pending}
            onChange={(event) => {
              touch();
              setSubjectId(event.target.value);
            }}
            className="input-field py-1.5 text-sm"
            {...describe("subjectId")}
          >
            <option value="">None</option>
            {subjects.map((subject) => (
              <option key={subject.id} value={subject.id}>
                {subject.name}
              </option>
            ))}
          </select>
          {fieldError("subjectId")}
        </div>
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
