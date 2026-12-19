/**
 * Supabase implementation of the Task_Service store.
 * Uses the cookie-bound client, so every statement runs under the signed-in
 * student's Row Level Security context.
 */

import type { SupabaseClient } from "@supabase/supabase-js";
import type { Priority } from "@/lib/core/validation";
import type { StoreError, Task, TaskChanges, TaskStore } from "./service";

const COLUMNS = "id, title, completed, due_date, priority, created_at";

// PostgREST caps a response at 1000 rows by default.
const PAGE_SIZE = 1000;

interface TaskRow {
  id: string;
  title: string;
  completed: boolean;
  due_date: string | null;
  priority: Priority | null;
  created_at: string;
}

function toTask(row: TaskRow): Task {
  return {
    id: row.id,
    title: row.title,
    completed: row.completed,
    dueDate: row.due_date,
    priority: row.priority,
    createdAt: row.created_at,
  };
}

function toError(error: { code?: string; message: string } | null): StoreError | null {
  return error ? { code: error.code, message: error.message } : null;
}

/** Map the service's camelCase changes onto table columns. */
function toColumns(changes: TaskChanges): Record<string, string | boolean | null> {
  const columns: Record<string, string | boolean | null> = {};
  if (changes.title !== undefined) columns.title = changes.title;
  if (changes.completed !== undefined) columns.completed = changes.completed;
  if (changes.dueDate !== undefined) columns.due_date = changes.dueDate;
  if (changes.priority !== undefined) columns.priority = changes.priority;
  return columns;
}

export function createTaskStore(supabase: SupabaseClient): TaskStore {
  return {
    async create(values) {
      const { data, error } = await supabase
        .from("tasks")
        .insert({
          title: values.title,
          due_date: values.dueDate,
          priority: values.priority,
        })
        .select(COLUMNS)
        .single();
      return { task: data ? toTask(data as unknown as TaskRow) : null, error: toError(error) };
    },

    async update(id, changes) {
      const { data, error } = await supabase
        .from("tasks")
        .update(toColumns(changes))
        .eq("id", id)
        .select(COLUMNS);
      const row = ((data ?? []) as unknown as TaskRow[])[0];
      return { task: row ? toTask(row) : null, error: toError(error) };
    },

    async remove(id) {
      const { data, error } = await supabase
        .from("tasks")
        .delete()
        .eq("id", id)
        .select("id");
      return { deleted: (data ?? []).length > 0, error: toError(error) };
    },

    async list() {
      const rows: TaskRow[] = [];
      for (let from = 0; ; from += PAGE_SIZE) {
        const { data, error } = await supabase
          .from("tasks")
          .select(COLUMNS)
          .order("created_at", { ascending: true })
          .order("id", { ascending: true })
          .range(from, from + PAGE_SIZE - 1);
        if (error) return { data: null, error: toError(error) };
        const batch = (data ?? []) as unknown as TaskRow[];
        rows.push(...batch);
        if (batch.length < PAGE_SIZE) break;
      }
      return { data: rows.map(toTask), error: null };
    },
  };
}
