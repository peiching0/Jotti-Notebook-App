/**
 * Supabase wiring for the reminder dispatcher. Uses the SERVICE ROLE client,
 * which bypasses Row Level Security: server-only, never import from client code.
 */

import type { SupabaseClient } from "@supabase/supabase-js";
import { createServiceRoleClient } from "@/lib/supabase/server";
import {
  createDispatcher,
  type DispatchStore,
  type Dispatcher,
  type DueReminder,
  type ReminderContext,
} from "./dispatch";
import { createNoopEmailSender, createResendEmailSender, type EmailSender } from "./email";
import { isReminderTargetType, type ReminderTargetType } from "./types";

/**
 * A claim older than this is treated as abandoned (the worker died between claim
 * and release), so the reminder can be picked up again.
 */
export const STALE_CLAIM_MS = 5 * 60_000;

const UNIQUE_VIOLATION = "23505";

interface ReminderRow {
  id: string;
  owner_id: string;
  target_type: string;
  target_id: string;
  remind_at: string;
}

interface IdRow {
  id: string;
}

interface ProfileRow {
  email: string | null;
  display_name: string | null;
}

interface TitleRow {
  title: string;
  due_date?: string | null;
  start_time?: string | null;
}

function fail(action: string, error: { message: string }): Error {
  return new Error(`${action} failed: ${error.message}`);
}

/** PostgREST `or` filter: not claimed, or claimed so long ago the claim is abandoned. */
function claimable(now: Date): string {
  const stale = new Date(now.getTime() - STALE_CLAIM_MS).toISOString();
  return `delivered_at.is.null,delivered_at.lt.${stale}`;
}

function parseDate(value: string | null | undefined, dateOnly: boolean): Date | null {
  if (!value) return null;
  const date = new Date(dateOnly ? `${value}T00:00:00.000Z` : value);
  return Number.isNaN(date.getTime()) ? null : date;
}

const TARGET_TABLE: Record<ReminderTargetType, { table: string; columns: string }> = {
  task: { table: "tasks", columns: "title, due_date" },
  event: { table: "events", columns: "title, start_time" },
  goal: { table: "goals", columns: "title" },
};

export function createSupabaseDispatchStore(admin: SupabaseClient): DispatchStore {
  return {
    async findDue(now, limit) {
      const { data, error } = await admin
        .from("reminders")
        .select("id, owner_id, target_type, target_id, remind_at")
        .eq("status", "active")
        .lte("remind_at", now.toISOString())
        .or(claimable(now))
        .order("remind_at", { ascending: true })
        .limit(limit);
      if (error) throw fail("Loading due reminders", error);

      const rows = (data ?? []) as unknown as ReminderRow[];
      const due: DueReminder[] = [];
      for (const row of rows) {
        if (!isReminderTargetType(row.target_type)) continue;
        due.push({
          id: row.id,
          ownerId: row.owner_id,
          targetType: row.target_type,
          targetId: row.target_id,
          remindAt: new Date(row.remind_at),
        });
      }
      return due;
    },

    async claim(reminderId, now) {
      const { data, error } = await admin
        .from("reminders")
        .update({ delivered_at: now.toISOString() })
        .eq("id", reminderId)
        .eq("status", "active")
        .or(claimable(now))
        .select("id");
      if (error) throw fail("Claiming a reminder", error);
      const rows = (data ?? []) as unknown as IdRow[];
      return rows.length > 0;
    },

    async loadContext(reminder) {
      const profile = await admin
        .from("profiles")
        .select("email, display_name")
        .eq("id", reminder.ownerId)
        .maybeSingle();
      if (profile.error) throw fail("Loading the owner", profile.error);
      const owner = profile.data as unknown as ProfileRow | null;
      if (!owner) return null;

      const { table, columns } = TARGET_TABLE[reminder.targetType];
      const target = await admin
        .from(table)
        .select(columns)
        .eq("id", reminder.targetId)
        .eq("owner_id", reminder.ownerId)
        .maybeSingle();
      if (target.error) throw fail("Loading the reminder target", target.error);
      const row = target.data as unknown as TitleRow | null;
      if (!row) return null;

      const targetDue =
        reminder.targetType === "task"
          ? parseDate(row.due_date, true)
          : reminder.targetType === "event"
            ? parseDate(row.start_time, false)
            : null;

      const context: ReminderContext = {
        ownerId: reminder.ownerId,
        ownerEmail: owner.email ?? "",
        ownerName: owner.display_name ?? "",
        targetTitle: row.title,
        targetType: reminder.targetType,
        targetDue,
      };
      return context;
    },

    async createNotification(notification) {
      const { error } = await admin.from("notifications").insert({
        owner_id: notification.ownerId,
        reminder_id: notification.reminderId,
        title: notification.title,
        body: notification.body,
      });
      // The unique-per-reminder index makes a retry idempotent.
      if (error && error.code !== UNIQUE_VIOLATION) {
        throw fail("Creating the notification", error);
      }
    },

    async markDelivered(reminderId, now) {
      const { error } = await admin
        .from("reminders")
        .update({ status: "delivered", delivered_at: now.toISOString() })
        .eq("id", reminderId);
      if (error) throw fail("Marking a reminder delivered", error);
    },

    async release(reminderId) {
      const { error } = await admin
        .from("reminders")
        .update({ delivered_at: null })
        .eq("id", reminderId)
        .eq("status", "active");
      if (error) throw fail("Releasing a reminder", error);
    },

    async markFailed(reminderId) {
      const { error } = await admin
        .from("reminders")
        .update({ status: "failed", delivered_at: null })
        .eq("id", reminderId);
      if (error) throw fail("Marking a reminder failed", error);
    },
  };
}

/** Email sender from EMAIL_API_KEY and EMAIL_FROM_ADDRESS, or the noop sender when either is missing. */
export function createEmailSenderFromEnv(): EmailSender {
  const apiKey = process.env.EMAIL_API_KEY;
  const from = process.env.EMAIL_FROM_ADDRESS;
  if (apiKey && from) return createResendEmailSender({ apiKey, from });
  return createNoopEmailSender();
}

export function createDispatcherFromEnv(): Dispatcher {
  const admin: SupabaseClient = createServiceRoleClient();
  return createDispatcher({
    store: createSupabaseDispatchStore(admin),
    email: createEmailSenderFromEnv(),
    now: () => new Date(),
  });
}
