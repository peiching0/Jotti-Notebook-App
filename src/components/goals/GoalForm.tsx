"use client";

import { useId, useState } from "react";
import {
  GOAL_DESCRIPTION_MAX,
  GOAL_TITLE_MAX,
  type Goal,
  type GoalActionResult,
} from "@/lib/services/goals/types";

interface FieldErrors {
  title?: string;
  description?: string;
  form?: string;
}

/** Title and description form, used for creating and editing a goal. */
export function GoalForm({
  heading,
  initialTitle,
  initialDescription,
  submitLabel,
  pendingLabel,
  pending,
  clearOnSuccess,
  autoFocus,
  onSubmit,
  onCancel,
}: {
  heading: string;
  initialTitle: string;
  initialDescription: string;
  submitLabel: string;
  pendingLabel: string;
  pending: boolean;
  clearOnSuccess?: boolean;
  autoFocus?: boolean;
  onSubmit: (input: { title: string; description: string }) => Promise<GoalActionResult<Goal>>;
  onCancel?: () => void;
}) {
  const [title, setTitle] = useState(initialTitle);
  const [description, setDescription] = useState(initialDescription);
  const [errors, setErrors] = useState<FieldErrors>({});
  const baseId = useId();
  const titleId = `${baseId}-title`;
  const titleHintId = `${baseId}-title-hint`;
  const titleErrorId = `${baseId}-title-error`;
  const descId = `${baseId}-description`;
  const descHintId = `${baseId}-description-hint`;
  const descErrorId = `${baseId}-description-error`;

  async function submit() {
    setErrors({});
    const result = await onSubmit({ title, description });
    if (result.ok) {
      if (clearOnSuccess) {
        setTitle(initialTitle);
        setDescription(initialDescription);
      }
      return;
    }
    if (result.field === "title") setErrors({ title: result.message });
    else if (result.field === "description") setErrors({ description: result.message });
    else setErrors({ form: result.message });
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
    >
      <div className="space-y-1">
        <label htmlFor={titleId} className="block text-sm font-semibold text-ink">
          Title
        </label>
        <input
          id={titleId}
          value={title}
          onChange={(event) => setTitle(event.target.value)}
          disabled={pending}
          autoFocus={autoFocus}
          autoComplete="off"
          placeholder="e.g. Finish the science project"
          className="input-field"
          aria-invalid={errors.title ? true : undefined}
          aria-describedby={errors.title ? `${titleHintId} ${titleErrorId}` : titleHintId}
        />
        <p id={titleHintId} className="text-xs text-ink-muted">
          1 to {GOAL_TITLE_MAX} characters
        </p>
        {errors.title ? (
          <p id={titleErrorId} role="alert" className="text-sm text-rose-600">
            {errors.title}
          </p>
        ) : null}
      </div>

      <div className="space-y-1">
        <label htmlFor={descId} className="block text-sm font-semibold text-ink">
          Description
        </label>
        <textarea
          id={descId}
          value={description}
          onChange={(event) => setDescription(event.target.value)}
          disabled={pending}
          rows={3}
          className="input-field"
          aria-invalid={errors.description ? true : undefined}
          aria-describedby={errors.description ? `${descHintId} ${descErrorId}` : descHintId}
        />
        <p id={descHintId} className="text-xs text-ink-muted">
          Optional, up to {GOAL_DESCRIPTION_MAX} characters
        </p>
        {errors.description ? (
          <p id={descErrorId} role="alert" className="text-sm text-rose-600">
            {errors.description}
          </p>
        ) : null}
      </div>

      {errors.form ? (
        <p role="alert" className="rounded-xl bg-rose-50 p-3 text-sm text-rose-700">
          {errors.form}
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
