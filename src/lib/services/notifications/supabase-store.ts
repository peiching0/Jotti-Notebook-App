/**
 * Supabase implementation of the Notification_Service store.
 * Uses the cookie-bound client, so every statement runs under the signed-in
 * student's Row Level Security context.
 */

import type { SupabaseClient } from "@supabase/supabase-js";
import type { Notification } from "@/lib/reminders/types";
import type { NotificationStore, StoreError } from "./service";

const COLUMNS = "id, title, body, created_at, read_at";

interface NotificationRow {
  id: string;
  title: string;
  body: string;
  created_at: string;
  read_at: string | null;
}

interface IdRow {
  id: string;
}

function toNotification(row: NotificationRow): Notification {
  return {
    id: row.id,
    title: row.title,
    body: row.body,
    createdAt: row.created_at,
    readAt: row.read_at,
  };
}

function toError(error: { code?: string; message: string } | null): StoreError | null {
  return error ? { code: error.code, message: error.message } : null;
}

export function createNotificationStore(supabase: SupabaseClient): NotificationStore {
  return {
    async list(limit) {
      const { data, error } = await supabase
        .from("notifications")
        .select(COLUMNS)
        .order("created_at", { ascending: false })
        .order("id", { ascending: false })
        .limit(limit);
      if (error) return { data: null, error: toError(error) };
      const rows = (data ?? []) as unknown as NotificationRow[];
      return { data: rows.map(toNotification), error: null };
    },

    async countUnread() {
      const { count, error } = await supabase
        .from("notifications")
        .select("id", { count: "exact", head: true })
        .is("read_at", null);
      if (error) return { count: null, error: toError(error) };
      return { count: count ?? 0, error: null };
    },

    async markRead(id, readAt) {
      const { data, error } = await supabase
        .from("notifications")
        .update({ read_at: readAt })
        .eq("id", id)
        .select("id");
      if (error) return { updated: false, error: toError(error) };
      const rows = (data ?? []) as unknown as IdRow[];
      return { updated: rows.length > 0, error: null };
    },

    async markAllRead(readAt) {
      const { error } = await supabase
        .from("notifications")
        .update({ read_at: readAt })
        .is("read_at", null);
      return { error: toError(error) };
    },

    async remove(id) {
      const { data, error } = await supabase
        .from("notifications")
        .delete()
        .eq("id", id)
        .select("id");
      if (error) return { deleted: false, error: toError(error) };
      const rows = (data ?? []) as unknown as IdRow[];
      return { deleted: rows.length > 0, error: null };
    },
  };
}
