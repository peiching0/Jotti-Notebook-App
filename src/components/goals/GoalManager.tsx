"use client";

import { useRouter } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import {
  completeGoalAction,
  createGoalAction,
  deleteGoalAction,
  editGoalAction,
  setGoalReminderAction,
  updateGoalProgressAction,
} from "@/app/goals/actions";
import type { Goal, GoalActionResult } from "@/lib/services/goals/types";
import { GoalCard, type GoalCardHandlers } from "./GoalCard";
import { GoalForm } from "./GoalForm";

const GENERIC_ERROR = "Something went wrong. Please try again.";

/** Incomplete goals first; otherwise keeps the given order. */
function incompleteFirst(goals: readonly Goal[]): Goal[] {
  return [...goals.filter((g) => !g.completed), ...goals.filter((g) => g.completed)];
}

export function GoalManager({ initialGoals }: { initialGoals: Goal[] }) {
  const router = useRouter();
  const [goals, setGoals] = useState<Goal[]>(initialGoals);
  const [pending, setPending] = useState(false);

  // Re-sync when the server sends fresh data (e.g. after router.refresh()).
  useEffect(() => {
    setGoals(initialGoals);
  }, [initialGoals]);

  async function run<T>(action: () => Promise<GoalActionResult<T>>): Promise<GoalActionResult<T>> {
    setPending(true);
    try {
      return await action();
    } catch {
      return { ok: false, message: GENERIC_ERROR };
    } finally {
      setPending(false);
    }
  }

  function replace(updated: Goal) {
    setGoals((prev) => prev.map((g) => (g.id === updated.id ? updated : g)));
  }

  async function create(input: {
    title: string;
    description: string;
  }): Promise<GoalActionResult<Goal>> {
    const result = await run(() => createGoalAction(input));
    if (result.ok) {
      const created = result.value;
      setGoals((prev) => (prev.some((g) => g.id === created.id) ? prev : [created, ...prev]));
      router.refresh();
    }
    return result;
  }

  const handlers: GoalCardHandlers = {
    async onEdit(id, input) {
      const result = await run(() => editGoalAction(id, input));
      if (result.ok) {
        replace(result.value);
        router.refresh();
      }
      return result;
    },
    async onDelete(id) {
      const result = await run(() => deleteGoalAction(id));
      if (result.ok) {
        setGoals((prev) => prev.filter((g) => g.id !== id));
        router.refresh();
        // The card only needs to know it worked; drop the action's `null` value.
        return { ok: true, value: undefined };
      }
      return result;
    },
    async onProgress(id, progress) {
      const result = await run(() => updateGoalProgressAction(id, progress));
      if (result.ok) {
        replace(result.value);
        router.refresh();
      }
      return result;
    },
    async onComplete(id) {
      const result = await run(() => completeGoalAction(id));
      if (result.ok) {
        replace(result.value);
        router.refresh();
      }
      return result;
    },
    async onReminder(id, at) {
      return run(() => setGoalReminderAction(id, at));
    },
  };

  const ordered = useMemo(() => incompleteFirst(goals), [goals]);

  const createForm = (
    <section className="card" aria-label="New goal">
      <h2 className="mb-3 text-lg font-semibold text-ink">New goal</h2>
      <GoalForm
        heading="New goal"
        initialTitle=""
        initialDescription=""
        submitLabel="Add goal"
        pendingLabel="Adding…"
        pending={pending}
        clearOnSuccess
        onSubmit={create}
      />
    </section>
  );

  return (
    <div className="space-y-6">
      {ordered.length === 0 ? (
        <>
          <div className="rounded-xl bg-sky-softer p-4 text-center text-sm text-ink-muted">
            <p className="font-semibold text-ink">No goals yet</p>
            <p className="mt-1">Add your first goal and track your progress toward it.</p>
          </div>
          {createForm}
        </>
      ) : (
        <>
          {createForm}
          <ul aria-label="Your goals" className="space-y-3">
            {ordered.map((goal) => (
              <li key={goal.id} className="card">
                <GoalCard goal={goal} pending={pending} handlers={handlers} />
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}
