"use client";

import { useId, useState } from "react";
import {
  SUBJECT_COLORS,
  SUBJECT_DESCRIPTION_MAX_LENGTH,
  SUBJECT_NAME_MAX_LENGTH,
  type Subject,
  type SubjectActionResult,
} from "@/lib/services/subjects/types";

export interface SubjectFormValues {
  name: string;
  color: string;
  description: string;
}

interface FormError {
  message: string;
  field?: string;
}

const FIELDS = ["name", "color", "description"];

/** Name, color and description fields, used for both creating and editing. */
export function SubjectForm({
  initial,
  heading,
  submitLabel,
  pendingLabel,
  pending,
  clearOnSuccess,
  autoFocus,
  onSubmit,
  onCancel,
}: {
  initial: SubjectFormValues;
  heading: string;
  submitLabel: string;
  pendingLabel: string;
  pending: boolean;
  /** Reset the fields after a successful submit (the create form). */
  clearOnSuccess?: boolean;
  autoFocus?: boolean;
  /** Resolves with the action result; failures are shown inline. */
  onSubmit: (values: SubjectFormValues) => Promise<SubjectActionResult<Subject>>;
  onCancel?: () => void;
}) {
  const [values, setValues] = useState<SubjectFormValues>(initial);
  const [error, setError] = useState<FormError | null>(null);
  const baseId = useId();
  const errorId = (field: string) => `${baseId}-${field}-error`;

  const fieldError = (field: string) => (error && error.field === field ? error.message : null);
  const bannerError = error && !FIELDS.includes(error.field ?? "") ? error.message : null;

  async function submit() {
    setError(null);
    const result = await onSubmit(values);
    if (!result.ok) {
      setError({ message: result.message, field: result.field });
      return;
    }
    if (clearOnSuccess) setValues(initial);
  }

  function aria(field: string) {
    const message = fieldError(field);
    return {
      "aria-invalid": message ? true : undefined,
      "aria-describedby": message ? errorId(field) : undefined,
    } as const;
  }

  const trimmedColor = values.color.trim();

  return (
    <form
      noValidate
      aria-label={heading}
      className="space-y-3"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <div className="space-y-1">
        <label htmlFor={`${baseId}-name`} className="block text-sm font-semibold text-ink">
          Name
        </label>
        <input
          id={`${baseId}-name`}
          value={values.name}
          onChange={(event) => setValues({ ...values, name: event.target.value })}
          disabled={pending}
          autoFocus={autoFocus}
          autoComplete="off"
          placeholder="e.g. Biology"
          className="input-field"
          {...aria("name")}
        />
        <p className="text-xs text-ink-muted">Up to {SUBJECT_NAME_MAX_LENGTH} characters.</p>
        {fieldError("name") ? (
          <p id={errorId("name")} role="alert" className="text-sm text-rose-600">
            {fieldError("name")}
          </p>
        ) : null}
      </div>

      <div className="space-y-1">
        <span id={`${baseId}-color-label`} className="block text-sm font-semibold text-ink">
          Color
        </span>
        <div
          role="group"
          aria-labelledby={`${baseId}-color-label`}
          className="flex flex-wrap items-center gap-2"
        >
          {SUBJECT_COLORS.map((color) => (
            <button
              key={color}
              type="button"
              onClick={() => setValues({ ...values, color })}
              disabled={pending}
              aria-label={`Use color ${color}`}
              aria-pressed={trimmedColor.toLowerCase() === color.toLowerCase()}
              className="h-7 w-7 rounded-full border border-black/10 disabled:opacity-50 aria-pressed:ring-2 aria-pressed:ring-sky-deep aria-pressed:ring-offset-1"
              style={{ backgroundColor: color }}
            />
          ))}
        </div>
        <div className="flex items-center gap-2">
          <span
            aria-hidden="true"
            className="inline-block h-6 w-6 shrink-0 rounded-full border border-black/10"
            style={{ backgroundColor: trimmedColor }}
          />
          <label htmlFor={`${baseId}-color`} className="sr-only">
            Color code
          </label>
          <input
            id={`${baseId}-color`}
            value={values.color}
            onChange={(event) => setValues({ ...values, color: event.target.value })}
            disabled={pending}
            autoComplete="off"
            spellCheck={false}
            placeholder="#A5D8FF"
            className="input-field w-40 font-mono text-sm"
            {...aria("color")}
          />
        </div>
        {fieldError("color") ? (
          <p id={errorId("color")} role="alert" className="text-sm text-rose-600">
            {fieldError("color")}
          </p>
        ) : null}
      </div>

      <div className="space-y-1">
        <label htmlFor={`${baseId}-description`} className="block text-sm font-semibold text-ink">
          Description <span className="font-normal text-ink-muted">(optional)</span>
        </label>
        <textarea
          id={`${baseId}-description`}
          value={values.description}
          onChange={(event) => setValues({ ...values, description: event.target.value })}
          disabled={pending}
          rows={3}
          className="input-field"
          {...aria("description")}
        />
        <p className="text-xs text-ink-muted">
          Up to {SUBJECT_DESCRIPTION_MAX_LENGTH} characters.
        </p>
        {fieldError("description") ? (
          <p id={errorId("description")} role="alert" className="text-sm text-rose-600">
            {fieldError("description")}
          </p>
        ) : null}
      </div>

      {bannerError ? (
        <p role="alert" className="text-sm text-rose-600">
          {bannerError}
        </p>
      ) : null}

      <div className="flex flex-wrap gap-2">
        <button type="submit" disabled={pending} className="btn-primary px-4 py-2 text-sm">
          {pending ? pendingLabel : submitLabel}
        </button>
        {onCancel ? (
          <button
            type="button"
            onClick={onCancel}
            disabled={pending}
            className="btn-ghost px-4 py-2 text-sm"
          >
            Cancel
          </button>
        ) : null}
      </div>
    </form>
  );
}
