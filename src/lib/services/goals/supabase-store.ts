/**
 * Supabase implementation of the Goal_Service store.
 * Uses the cookie-bound client, so every statement runs under the signed-in
 * student's Row Level Security context.
 */

import type { SupabaseClient } from "@supabase/supabase-js";
import type { Goal } from "./types";
import type { GoalStore, StoreError } from "./service";

const COLUMNS = "id, title, description, progress, completed, created_at";

// PostgREST caps a response at 1000 rows by default.
const PAGE_SIZE = 1000;

interface GoalRow {
  id: string;
  title: string;
  description: string;
  progress: number;
  completed: boolean;
  created_at: string;
}

function toGoal(row: GoalRow): Goal {
  return {
    id: row.id,
    title: row.title,
    description: row.description,
    progress: row.progress,
    completed: row.completed,
    createdAt: row.created_at,
  };
}

function toError(error: { code?: string; message: string } | null): StoreError | null {
  return error ? { code: error.code, message: error.message } : null;
}

export function createGoalStore(supabase: SupabaseClient): GoalStore {
  async function updateRow(id: string, columns: Record<string, string | number | boolean>) {
    const { data, error } = await supabase
      .from("goals")
      .update(columns)
      .eq("id", id)
      .select(COLUMNS);
    const row = ((data ?? []) as unknown as GoalRow[])[0];
    return { goal: row ? toGoal(row) : null, error: toError(error) };
  }

  return {
    async create(values) {
      const { data, error } = await supabase
        .from("goals")
        .insert({ title: values.title, description: values.description })
        .select(COLUMNS)
        .single();
      return { goal: data ? toGoal(data as unknown as GoalRow) : null, error: toError(error) };
    },

    async get(id) {
      const { data, error } = await supabase
        .from("goals")
        .select(COLUMNS)
        .eq("id", id)
        .limit(1);
      const row = ((data ?? []) as unknown as GoalRow[])[0];
      return { goal: row ? toGoal(row) : null, error: toError(error) };
    },

    update(id, changes) {
      const columns: Record<string, string> = {};
      if (changes.title !== undefined) columns.title = changes.title;
      if (changes.description !== undefined) columns.description = changes.description;
      return updateRow(id, columns);
    },

    updateProgress(id, progress, markIncomplete) {
      return updateRow(
        id,
        markIncomplete ? { progress, completed: false } : { progress }
      );
    },

    complete(id) {
      return updateRow(id, { completed: true, progress: 100 });
    },

    async remove(id) {
      const { data, error } = await supabase
        .from("goals")
        .delete()
        .eq("id", id)
        .select("id");
      return { deleted: ((data ?? []) as unknown as { id: string }[]).length > 0, error: toError(error) };
    },

    async list() {
      const rows: GoalRow[] = [];
      for (let from = 0; ; from += PAGE_SIZE) {
        const { data, error } = await supabase
          .from("goals")
          .select(COLUMNS)
          .order("created_at", { ascending: false })
          .order("id", { ascending: true })
          .range(from, from + PAGE_SIZE - 1);
        if (error) return { data: null, error: toError(error) };
        const batch = (data ?? []) as unknown as GoalRow[];
        rows.push(...batch);
        if (batch.length < PAGE_SIZE) break;
      }
      return { data: rows.map(toGoal), error: null };
    },
  };
}
