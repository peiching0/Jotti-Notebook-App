"use client";

import { useId, useMemo, useState } from "react";
import type {
  Reminder,
  ReminderActionResult,
  ReminderTargetOption,
  ReminderTargetType,
  ReminderTiming,
} from "@/lib/reminders/types";
import {
  TARGET_GROUP_LABEL,
  TARGET_TYPE_LABEL,
  buildTiming,
  emptyDraft,
  formatLocal,
  isTimingField,
  type TimingDraft,
} from "./format";
import { TimingFields } from "./TimingFields";
import { useMounted } from "./useMounted";

export function targetKey(type: ReminderTargetType, id: string): string {
  return `${type}:${id}`;
}

const GROUP_ORDER: readonly ReminderTargetType[] = ["task", "event", "goal"];

export interface CreateInput {
  targetType: ReminderTargetType;
  targetId: string;
  timing: ReminderTiming;
}

export function AddReminderForm({
  targets,
  pending,
  onSubmit,
}: {
  targets: readonly ReminderTargetOption[];
  pending: boolean;
  onSubmit: (input: CreateInput) => Promise<ReminderActionResult<Reminder>>;
}) {
  const baseId = useId();
  const mounted = useMounted();
  const [selected, setSelected] = useState("");
  const [draft, setDraft] = useState<TimingDraft>(() => emptyDraft(true));
  const [targetError, setTargetError] = useState<string | null>(null);
  const [timingError, setTimingError] = useState<string | null>(null);
  const [banner, setBanner] = useState<string | null>(null);

  const target = useMemo(
    () => targets.find((t) => targetKey(t.type, t.id) === selected),
    [targets, selected]
  );
  // Until a target is chosen, offsets stay selectable; they are validated on submit.
  const offsetAllowed = target ? target.dueAt !== null : true;

  function optionLabel(option: ReminderTargetOption): string {
    const title = option.title || "Untitled";
    if (option.dueAt === null || !mounted) return title;
    const label = option.type === "event" ? "starts" : "due";
    return `${title} (${label} ${formatLocal(option.dueAt)})`;
  }

  function chooseTarget(key: string) {
    setSelected(key);
    setTargetError(null);
    setTimingError(null);
    const next = targets.find((t) => targetKey(t.type, t.id) === key);
    if (next && next.dueAt === null && draft.mode === "offset") {
      setDraft({ ...draft, mode: "absolute" });
    }
  }

  async function submit() {
    setTargetError(null);
    setTimingError(null);
    setBanner(null);
    if (!target) {
      setTargetError("Choose a task, event or goal to be reminded about.");
      return;
    }
    const built = buildTiming(draft, offsetAllowed);
    if (!built.ok) {
      setTimingError(built.message);
      return;
    }
    const result = await onSubmit({
      targetType: target.type,
      targetId: target.id,
      timing: built.timing,
    });
    if (result.ok) {
      setSelected("");
      setDraft(emptyDraft(true));
      return;
    }
    if (result.field === "target") setTargetError(result.message);
    else if (isTimingField(result.field)) setTimingError(result.message);
    else setBanner(result.message);
  }

  const selectId = `${baseId}-target`;
  const targetErrorId = `${baseId}-target-error`;

  return (
    <section className="card" aria-label="Add reminder">
      <h2 className="mb-3 text-lg font-semibold text-ink">Add reminder</h2>

      {targets.length === 0 ? (
        <p className="text-sm text-ink-muted">
          You have no tasks, events or goals to be reminded about yet. Add one first, then come
          back here.
        </p>
      ) : (
        <form
          noValidate
          aria-label="Add reminder"
          className="space-y-4"
          onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
        >
          <div className="space-y-1">
            <label htmlFor={selectId} className="block text-sm font-semibold text-ink">
              Remind me about
            </label>
            <select
              id={selectId}
              value={selected}
              onChange={(event) => chooseTarget(event.target.value)}
              disabled={pending}
              className="input-field"
              aria-invalid={targetError ? true : undefined}
              aria-describedby={targetError ? targetErrorId : undefined}
            >
              <option value="">Choose a task, event or goal…</option>
              {GROUP_ORDER.map((type) => {
                const options = targets.filter((t) => t.type === type);
                if (options.length === 0) return null;
                return (
                  <optgroup key={type} label={TARGET_GROUP_LABEL[type]}>
                    {options.map((option) => (
                      <option key={option.id} value={targetKey(option.type, option.id)}>
                        {optionLabel(option)}
                      </option>
                    ))}
                  </optgroup>
                );
              })}
            </select>
            {targetError ? (
              <p id={targetErrorId} role="alert" className="text-sm text-rose-600">
                {targetError}
              </p>
            ) : null}
            {target ? (
              <p className="text-xs text-ink-muted">
                {TARGET_TYPE_LABEL[target.type]}
                {target.dueAt === null ? " with no due date or start time" : ""}
              </p>
            ) : null}
          </div>

          <TimingFields
            draft={draft}
            onChange={(next) => {
              setTimingError(null);
              setDraft(next);
            }}
            offsetAllowed={offsetAllowed}
            disabled={pending}
            error={timingError}
          />

          {banner ? (
            <p role="alert" className="rounded-xl bg-rose-50 p-3 text-sm text-rose-700">
              {banner}
            </p>
          ) : null}

          <button type="submit" disabled={pending} className="btn-primary px-4 py-2 text-sm">
            {pending ? "Adding…" : "Add reminder"}
          </button>
        </form>
      )}
    </section>
  );
}
