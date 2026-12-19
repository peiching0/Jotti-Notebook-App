/**
 * Supabase implementation of the Reminder_Service store.
 * Uses the cookie-bound client, so every statement runs under the signed-in
 * student's Row Level Security context.
 */

import type { SupabaseClient } from "@supabase/supabase-js";
import { isReminderTargetType, type ReminderStatus, type ReminderTargetType } from "@/lib/reminders/types";
import type {
  ReminderRecord,
  ReminderStore,
  StoreError,
  TargetRecord,
  TargetRow,
} from "./service";

const REMINDER_COLUMNS = "id, target_type, target_id, remind_at, offset_minutes, status, created_at";

// PostgREST caps a response at 1000 rows by default.
const PAGE_SIZE = 1000;

interface ReminderRow {
  id: string;
  target_type: string;
  target_id: string;
  remind_at: string;
  offset_minutes: number | null;
  status: string;
  created_at: string;
}

interface TargetDbRow {
  id: string;
  title: string;
  due_date?: string | null;
  start_time?: string | null;
}

const TABLES: Record<ReminderTargetType, string> = {
  task: "tasks",
  event: "events",
  goal: "goals",
};

function targetColumns(type: ReminderTargetType): string {
  if (type === "task") return "id, title, due_date";
  if (type === "event") return "id, title, start_time";
  return "id, title";
}

function toDue(type: ReminderTargetType, row: TargetDbRow): string | null {
  if (type === "task") return row.due_date ?? null;
  if (type === "event") return row.start_time ?? null;
  return null;
}

function isStatus(value: string): value is ReminderStatus {
  return value === "active" || value === "delivered" || value === "failed";
}

function toRecord(row: ReminderRow): ReminderRecord | null {
  if (!isReminderTargetType(row.target_type) || !isStatus(row.status)) return null;
  return {
    id: row.id,
    targetType: row.target_type,
    targetId: row.target_id,
    remindAt: new Date(row.remind_at).toISOString(),
    offsetMinutes: row.offset_minutes,
    status: row.status,
    createdAt: row.created_at,
  };
}

function toError(error: { code?: string; message: string } | null): StoreError | null {
  return error ? { code: error.code, message: error.message } : null;
}

export function createReminderStore(supabase: SupabaseClient): ReminderStore {
  return {
    async getTarget(targetType, targetId) {
      const { data, error } = await supabase
        .from(TABLES[targetType])
        .select(targetColumns(targetType))
        .eq("id", targetId)
        .limit(1);
      const row = ((data ?? []) as unknown as TargetDbRow[])[0];
      const target: TargetRecord | null = row
        ? { title: row.title, due: toDue(targetType, row) }
        : null;
      return { target, error: toError(error) };
    },

    async insert(reminder) {
      const { data, error } = await supabase
        .from("reminders")
        .insert({
          target_type: reminder.targetType,
          target_id: reminder.targetId,
          remind_at: reminder.remindAt,
          offset_minutes: reminder.offsetMinutes,
        })
        .select(REMINDER_COLUMNS)
        .single();
      return {
        reminder: data ? toRecord(data as unknown as ReminderRow) : null,
        error: toError(error),
      };
    },

    async getReminder(reminderId) {
      const { data, error } = await supabase
        .from("reminders")
        .select(REMINDER_COLUMNS)
        .eq("id", reminderId)
        .limit(1);
      const row = ((data ?? []) as unknown as ReminderRow[])[0];
      return { reminder: row ? toRecord(row) : null, error: toError(error) };
    },

    async update(reminderId, changes) {
      const { data, error } = await supabase
        .from("reminders")
        .update({ remind_at: changes.remindAt, offset_minutes: changes.offsetMinutes })
        .eq("id", reminderId)
        .eq("status", "active")
        .select(REMINDER_COLUMNS);
      const row = ((data ?? []) as unknown as ReminderRow[])[0];
      return { reminder: row ? toRecord(row) : null, error: toError(error) };
    },

    async delete(reminderId) {
      const { data, error } = await supabase
        .from("reminders")
        .delete()
        .eq("id", reminderId)
        .select("id");
      return { deleted: (data ?? []).length > 0, error: toError(error) };
    },

    async listReminders() {
      const records: ReminderRecord[] = [];
      for (let from = 0; ; from += PAGE_SIZE) {
        const { data, error } = await supabase
          .from("reminders")
          .select(REMINDER_COLUMNS)
          .order("remind_at", { ascending: true })
          .order("id", { ascending: true })
          .range(from, from + PAGE_SIZE - 1);
        if (error) return { data: null, error: toError(error) };
        const batch = (data ?? []) as unknown as ReminderRow[];
        for (const row of batch) {
          const record = toRecord(row);
          if (record) records.push(record);
        }
        if (batch.length < PAGE_SIZE) break;
      }
      return { data: records, error: null };
    },

    async listTargetTitles(targetType, ids) {
      if (ids.length === 0) return { data: [], error: null };
      const { data, error } = await supabase
        .from(TABLES[targetType])
        .select("id, title")
        .in("id", [...ids])
        .order("id", { ascending: true })
        .limit(PAGE_SIZE);
      if (error) return { data: null, error: toError(error) };
      const rows = (data ?? []) as unknown as { id: string; title: string }[];
      return { data: rows.map((row) => ({ id: row.id, title: row.title })), error: null };
    },

    async listTargets(targetType) {
      const rows: TargetRow[] = [];
      for (let from = 0; ; from += PAGE_SIZE) {
        let query = supabase.from(TABLES[targetType]).select(targetColumns(targetType));
        if (targetType === "task") query = query.eq("completed", false);
        const { data, error } = await query
          .order("id", { ascending: true })
          .range(from, from + PAGE_SIZE - 1);
        if (error) return { data: null, error: toError(error) };
        const batch = (data ?? []) as unknown as TargetDbRow[];
        for (const row of batch) {
          rows.push({ id: row.id, title: row.title, due: toDue(targetType, row) });
        }
        if (batch.length < PAGE_SIZE) break;
      }
      return { data: rows, error: null };
    },
  };
}
