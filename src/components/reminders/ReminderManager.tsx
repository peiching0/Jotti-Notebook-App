"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import {
  cancelReminderAction,
  createReminderAction,
  editReminderAction,
} from "@/app/reminders/actions";
import type {
  Reminder,
  ReminderActionResult,
  ReminderTargetOption,
  ReminderTiming,
} from "@/lib/reminders/types";
import { AddReminderForm, targetKey, type CreateInput } from "./AddReminderForm";
import { ReminderItem } from "./ReminderItem";

const GENERIC_ERROR = "Something went wrong. Please try again.";

function sortReminders(reminders: readonly Reminder[]): Reminder[] {
  return [...reminders].sort(
    (a, b) => a.remindAt.localeCompare(b.remindAt) || a.id.localeCompare(b.id)
  );
}

export function ReminderManager({
  initialReminders,
  initialTargets,
}: {
  initialReminders: Reminder[];
  initialTargets: ReminderTargetOption[];
}) {
  const router = useRouter();
  const [reminders, setReminders] = useState<Reminder[]>(() => sortReminders(initialReminders));
  const [targets, setTargets] = useState<ReminderTargetOption[]>(initialTargets);
  const [pending, setPending] = useState(false);
  const [announcement, setAnnouncement] = useState("");

  // Re-sync when the server sends fresh data (e.g. after router.refresh()).
  useEffect(() => {
    setReminders(sortReminders(initialReminders));
  }, [initialReminders]);
  useEffect(() => {
    setTargets(initialTargets);
  }, [initialTargets]);

  async function run<T>(
    action: () => Promise<ReminderActionResult<T>>
  ): Promise<ReminderActionResult<T>> {
    setPending(true);
    try {
      return await action();
    } catch {
      return { ok: false, message: GENERIC_ERROR };
    } finally {
      setPending(false);
    }
  }

  async function create(input: CreateInput): Promise<ReminderActionResult<Reminder>> {
    const result = await run(() => createReminderAction(input));
    if (result.ok) {
      const created = result.value;
      setReminders((prev) =>
        sortReminders(prev.some((r) => r.id === created.id) ? prev : [...prev, created])
      );
      setAnnouncement("Reminder added.");
      router.refresh();
    }
    return result;
  }

  async function edit(
    reminder: Reminder,
    timing: ReminderTiming
  ): Promise<ReminderActionResult<Reminder>> {
    const result = await run(() => editReminderAction(reminder.id, timing));
    if (result.ok) {
      const updated = result.value;
      setReminders((prev) => sortReminders(prev.map((r) => (r.id === updated.id ? updated : r))));
      setAnnouncement("Reminder time changed.");
      router.refresh();
    }
    return result;
  }

  async function cancel(reminder: Reminder): Promise<ReminderActionResult> {
    const result = await run(() => cancelReminderAction(reminder.id));
    if (result.ok) {
      setReminders((prev) => prev.filter((r) => r.id !== reminder.id));
      setAnnouncement(reminder.status === "active" ? "Reminder cancelled." : "Reminder removed.");
      router.refresh();
    }
    return result;
  }

  return (
    <div className="space-y-6">
      <p role="status" aria-live="polite" className="sr-only">
        {announcement}
      </p>

      {reminders.length === 0 ? (
        <div className="rounded-xl bg-sky-softer p-4 text-center text-sm text-ink-muted">
          <p className="font-semibold text-ink">No reminders yet</p>
          <p className="mt-1">Add a reminder below to be notified about a task, event or goal.</p>
        </div>
      ) : null}

      <AddReminderForm targets={targets} pending={pending} onSubmit={create} />

      {reminders.length > 0 ? (
        <ul aria-label="Your reminders" className="space-y-3">
          {reminders.map((reminder) => (
            <ReminderItem
              key={reminder.id}
              reminder={reminder}
              target={targets.find((t) => targetKey(t.type, t.id) === targetKey(reminder.targetType, reminder.targetId))}
              pending={pending}
              onEdit={(timing) => edit(reminder, timing)}
              onCancel={() => cancel(reminder)}
            />
          ))}
        </ul>
      ) : null}
    </div>
  );
}
