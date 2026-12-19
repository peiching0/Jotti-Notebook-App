/**
 * Supabase implementation of the Dashboard_Service store.
 * Uses the cookie-bound client, so every statement runs under the signed-in
 * student's Row Level Security context. RLS also exposes pages shared with the
 * student, so every query filters on `owner_id` explicitly (R14.10).
 */

import type { SupabaseClient } from "@supabase/supabase-js";
import type { OwnedRows } from "@/lib/dashboard/aggregate";
import { NOT_AUTHENTICATED, type DashboardStore, type StoreError } from "./service";

// PostgREST caps a response at 1000 rows by default.
const PAGE_SIZE = 1000;

interface ProfileRow {
  id: string;
  display_name: string | null;
}
interface PageRow {
  id: string;
  owner_id: string;
  title: string;
  last_edited_at: string;
}
interface SubjectRow {
  id: string;
  owner_id: string;
}
interface TaskRow {
  id: string;
  owner_id: string;
  title: string;
  completed: boolean;
  due_date: string | null;
}
interface EventRow {
  id: string;
  owner_id: string;
  title: string;
  start_time: string;
}
interface GoalRow {
  id: string;
  owner_id: string;
  title: string;
  progress: number;
  completed: boolean;
  created_at: string;
}
interface PlanItemRow {
  id: string;
  owner_id: string;
  title: string;
  scheduled_date: string;
  completed: boolean;
}

type Fetched<T> = { data: T[]; error: null } | { data: null; error: StoreError };

export function createDashboardStore(supabase: SupabaseClient): DashboardStore {
  /** Every row of `table` owned by `ownerId`, 1000 per page in a deterministic order. */
  async function fetchAll<T>(table: string, columns: string, ownerId: string): Promise<Fetched<T>> {
    const rows: T[] = [];
    for (let from = 0; ; from += PAGE_SIZE) {
      const { data, error } = await supabase
        .from(table)
        .select(columns)
        .eq("owner_id", ownerId)
        .order("id", { ascending: true })
        .range(from, from + PAGE_SIZE - 1);
      if (error) return { data: null, error: { code: error.code, message: error.message } };
      const batch = (data ?? []) as unknown as T[];
      rows.push(...batch);
      if (batch.length < PAGE_SIZE) break;
    }
    return { data: rows, error: null };
  }

  async function fetchProfile(userId: string): Promise<Fetched<ProfileRow>> {
    const { data, error } = await supabase
      .from("profiles")
      .select("id, display_name")
      .eq("id", userId)
      .limit(1);
    if (error) return { data: null, error: { code: error.code, message: error.message } };
    return { data: (data ?? []) as unknown as ProfileRow[], error: null };
  }

  return {
    async load() {
      const { data: auth } = await supabase.auth.getUser();
      if (!auth.user) {
        return { data: null, error: { code: NOT_AUTHENTICATED, message: "Not signed in" } };
      }
      const userId = auth.user.id;

      const [profile, pages, subjects, tasks, events, goals, planItems] = await Promise.all([
        fetchProfile(userId),
        fetchAll<PageRow>("pages", "id, owner_id, title, last_edited_at", userId),
        fetchAll<SubjectRow>("subjects", "id, owner_id", userId),
        fetchAll<TaskRow>("tasks", "id, owner_id, title, completed, due_date", userId),
        fetchAll<EventRow>("events", "id, owner_id, title, start_time", userId),
        fetchAll<GoalRow>("goals", "id, owner_id, title, progress, completed, created_at", userId),
        fetchAll<PlanItemRow>(
          "study_plan_items",
          "id, owner_id, title, scheduled_date, completed",
          userId
        ),
      ]);

      // All-or-nothing (R14.11): one failed query fails the whole load.
      if (profile.error) return { data: null, error: profile.error };
      if (pages.error) return { data: null, error: pages.error };
      if (subjects.error) return { data: null, error: subjects.error };
      if (tasks.error) return { data: null, error: tasks.error };
      if (events.error) return { data: null, error: events.error };
      if (goals.error) return { data: null, error: goals.error };
      if (planItems.error) return { data: null, error: planItems.error };

      const profileRow = profile.data[0];
      const rows: OwnedRows = {
        profile: profileRow
          ? { ownerId: profileRow.id, displayName: profileRow.display_name ?? "" }
          : null,
        pages: pages.data.map((r) => ({
          ownerId: r.owner_id,
          id: r.id,
          title: r.title,
          lastEditedAt: r.last_edited_at,
        })),
        subjects: subjects.data.map((r) => ({ ownerId: r.owner_id, id: r.id })),
        tasks: tasks.data.map((r) => ({
          ownerId: r.owner_id,
          id: r.id,
          title: r.title,
          completed: r.completed,
          dueDate: r.due_date,
        })),
        events: events.data.map((r) => ({
          ownerId: r.owner_id,
          id: r.id,
          title: r.title,
          startTime: r.start_time,
        })),
        goals: goals.data.map((r) => ({
          ownerId: r.owner_id,
          id: r.id,
          title: r.title,
          progress: r.progress,
          completed: r.completed,
          createdAt: r.created_at,
        })),
        planItems: planItems.data.map((r) => ({
          ownerId: r.owner_id,
          id: r.id,
          title: r.title,
          scheduledDate: r.scheduled_date,
          completed: r.completed,
        })),
      };
      return { data: { userId, rows }, error: null };
    },
  };
}
