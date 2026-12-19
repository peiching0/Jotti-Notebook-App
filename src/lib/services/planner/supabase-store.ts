/**
 * Supabase implementation of the Planner_Service store.
 * Uses the cookie-bound client, so every statement runs under the signed-in
 * student's Row Level Security context.
 */

import type { SupabaseClient } from "@supabase/supabase-js";
import type { AssignmentDeadline, DateRange, PlannerPriority } from "@/lib/planner/types";
import type {
  CountdownRecord,
  PlanItemChanges,
  PlanItemRecord,
  PlannerStore,
  StoreError,
  SubjectRef,
} from "./service";

const ITEM_COLUMNS = "id, title, scheduled_date, priority, completed, subject_id";
const COUNTDOWN_COLUMNS = "id, label, exam_date";
const TASK_COLUMNS = "id, title, due_date, priority, completed";

// PostgREST caps a response at 1000 rows by default.
const PAGE_SIZE = 1000;
// Keeps `in (...)` filters within URL length limits.
const ID_CHUNK = 500;

interface ItemRow {
  id: string;
  title: string;
  scheduled_date: string;
  priority: PlannerPriority | null;
  completed: boolean;
  subject_id: string | null;
}

interface CountdownRow {
  id: string;
  label: string;
  exam_date: string;
}

interface TaskRow {
  id: string;
  title: string;
  due_date: string | null;
  priority: PlannerPriority | null;
  completed: boolean;
}

interface SubjectRow {
  id: string;
  name: string;
  color: string;
}

function toItem(row: ItemRow): PlanItemRecord {
  return {
    id: row.id,
    title: row.title,
    scheduledDate: row.scheduled_date,
    priority: row.priority,
    completed: row.completed,
    subjectId: row.subject_id,
  };
}

function toCountdown(row: CountdownRow): CountdownRecord {
  return { id: row.id, label: row.label, examDate: row.exam_date };
}

function toDeadline(row: TaskRow): AssignmentDeadline {
  return {
    id: row.id,
    title: row.title,
    dueDate: row.due_date as string,
    priority: row.priority,
    completed: row.completed,
  };
}

function toError(error: { code?: string; message: string } | null): StoreError | null {
  return error ? { code: error.code, message: error.message } : null;
}

/** Map the service's camelCase changes onto table columns. */
function toColumns(changes: PlanItemChanges): Record<string, string | boolean | null> {
  const columns: Record<string, string | boolean | null> = {};
  if (changes.title !== undefined) columns.title = changes.title;
  if (changes.scheduledDate !== undefined) columns.scheduled_date = changes.scheduledDate;
  if (changes.priority !== undefined) columns.priority = changes.priority;
  if (changes.subjectId !== undefined) columns.subject_id = changes.subjectId;
  if (changes.completed !== undefined) columns.completed = changes.completed;
  return columns;
}

export function createPlannerStore(supabase: SupabaseClient): PlannerStore {
  return {
    async insertItem(values) {
      const { data, error } = await supabase
        .from("study_plan_items")
        .insert({
          title: values.title,
          scheduled_date: values.scheduledDate,
          priority: values.priority,
          subject_id: values.subjectId,
        })
        .select(ITEM_COLUMNS)
        .single();
      return { item: data ? toItem(data as unknown as ItemRow) : null, error: toError(error) };
    },

    async updateItem(id, changes) {
      const { data, error } = await supabase
        .from("study_plan_items")
        .update(toColumns(changes))
        .eq("id", id)
        .select(ITEM_COLUMNS);
      const row = ((data ?? []) as unknown as ItemRow[])[0];
      return { item: row ? toItem(row) : null, error: toError(error) };
    },

    async removeItem(id) {
      const { data, error } = await supabase
        .from("study_plan_items")
        .delete()
        .eq("id", id)
        .select("id");
      return { deleted: (data ?? []).length > 0, error: toError(error) };
    },

    async listItems(range?: DateRange) {
      const rows: ItemRow[] = [];
      for (let from = 0; ; from += PAGE_SIZE) {
        let query = supabase.from("study_plan_items").select(ITEM_COLUMNS);
        if (range) query = query.gte("scheduled_date", range.from).lte("scheduled_date", range.to);
        const { data, error } = await query
          .order("scheduled_date", { ascending: true })
          .order("created_at", { ascending: true })
          .order("id", { ascending: true })
          .range(from, from + PAGE_SIZE - 1);
        if (error) return { data: null, error: toError(error) };
        const batch = (data ?? []) as unknown as ItemRow[];
        rows.push(...batch);
        if (batch.length < PAGE_SIZE) break;
      }
      return { data: rows.map(toItem), error: null };
    },

    async listSubjects(ids) {
      const rows: SubjectRow[] = [];
      for (let start = 0; start < ids.length; start += ID_CHUNK) {
        const { data, error } = await supabase
          .from("subjects")
          .select("id, name, color")
          .in("id", ids.slice(start, start + ID_CHUNK));
        if (error) return { data: null, error: toError(error) };
        rows.push(...((data ?? []) as unknown as SubjectRow[]));
      }
      const subjects: SubjectRef[] = rows.map((r) => ({ id: r.id, name: r.name, color: r.color }));
      return { data: subjects, error: null };
    },

    async listDeadlines(range) {
      const rows: TaskRow[] = [];
      for (let from = 0; ; from += PAGE_SIZE) {
        const { data, error } = await supabase
          .from("tasks")
          .select(TASK_COLUMNS)
          .gte("due_date", range.from)
          .lte("due_date", range.to)
          .order("due_date", { ascending: true })
          .order("id", { ascending: true })
          .range(from, from + PAGE_SIZE - 1);
        if (error) return { data: null, error: toError(error) };
        const batch = (data ?? []) as unknown as TaskRow[];
        rows.push(...batch);
        if (batch.length < PAGE_SIZE) break;
      }
      return { data: rows.filter((r) => r.due_date !== null).map(toDeadline), error: null };
    },

    async insertCountdown(values) {
      const { data, error } = await supabase
        .from("exam_countdowns")
        .insert({ label: values.label, exam_date: values.examDate })
        .select(COUNTDOWN_COLUMNS)
        .single();
      return {
        countdown: data ? toCountdown(data as unknown as CountdownRow) : null,
        error: toError(error),
      };
    },

    async removeCountdown(id) {
      const { data, error } = await supabase
        .from("exam_countdowns")
        .delete()
        .eq("id", id)
        .select("id");
      return { deleted: (data ?? []).length > 0, error: toError(error) };
    },

    async listCountdowns(range?: DateRange) {
      const rows: CountdownRow[] = [];
      for (let from = 0; ; from += PAGE_SIZE) {
        let query = supabase.from("exam_countdowns").select(COUNTDOWN_COLUMNS);
        if (range) query = query.gte("exam_date", range.from).lte("exam_date", range.to);
        const { data, error } = await query
          .order("exam_date", { ascending: true })
          .order("id", { ascending: true })
          .range(from, from + PAGE_SIZE - 1);
        if (error) return { data: null, error: toError(error) };
        const batch = (data ?? []) as unknown as CountdownRow[];
        rows.push(...batch);
        if (batch.length < PAGE_SIZE) break;
      }
      return { data: rows.map(toCountdown), error: null };
    },
  };
}
