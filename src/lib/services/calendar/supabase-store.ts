/**
 * Supabase implementation of the Calendar_Service store.
 * Uses the cookie-bound client, so every statement runs under the signed-in
 * student's Row Level Security context: rows the student does not own are
 * invisible, so updating or deleting one affects zero rows.
 */

import type { SupabaseClient } from "@supabase/supabase-js";
import {
  NOT_AUTHENTICATED,
  type Event,
  type EventStore,
  type StoreError,
} from "./service";

const COLUMNS: string = "id, title, start_time, end_time, created_at";

// PostgREST caps a response at 1000 rows by default.
const PAGE_SIZE = 1000;

interface EventRecord {
  id: string;
  title: string;
  start_time: string;
  end_time: string;
  created_at: string;
}

function toError(error: { code?: string; message: string } | null): StoreError | null {
  return error ? { code: error.code, message: error.message } : null;
}

/** PostgREST returns `+00:00` offsets; the service works in `…Z` instants. */
function toEvent(row: EventRecord): Event {
  return {
    id: row.id,
    title: row.title,
    start: new Date(row.start_time).toISOString(),
    end: new Date(row.end_time).toISOString(),
    createdAt: new Date(row.created_at).toISOString(),
  };
}

export function createEventStore(supabase: SupabaseClient): EventStore {
  return {
    async insert(values) {
      const { data, error } = await supabase
        .from("events")
        .insert({ title: values.title, start_time: values.start, end_time: values.end })
        .select(COLUMNS);
      const row = ((data ?? []) as unknown as EventRecord[])[0];
      return { event: row ? toEvent(row) : null, error: toError(error) };
    },

    async get(id) {
      const { data, error } = await supabase
        .from("events")
        .select(COLUMNS)
        .eq("id", id);
      const row = ((data ?? []) as unknown as EventRecord[])[0];
      return { event: row ? toEvent(row) : null, error: toError(error) };
    },

    async update(id, values) {
      const changes: Record<string, string> = {};
      if (values.title !== undefined) changes.title = values.title;
      if (values.start !== undefined) changes.start_time = values.start;
      if (values.end !== undefined) changes.end_time = values.end;

      const { data, error } = await supabase
        .from("events")
        .update(changes)
        .eq("id", id)
        .select(COLUMNS);
      const row = ((data ?? []) as unknown as EventRecord[])[0];
      return { event: row ? toEvent(row) : null, error: toError(error) };
    },

    async remove(id) {
      const { data, error } = await supabase
        .from("events")
        .delete()
        .eq("id", id)
        .select("id");
      return { deleted: (data ?? []).length > 0, error: toError(error) };
    },

    async listStartingBetween(from, to) {
      const { data: auth } = await supabase.auth.getUser();
      if (!auth.user) {
        return { events: null, error: { code: NOT_AUTHENTICATED, message: "Not signed in" } };
      }

      const events: Event[] = [];
      for (let offset = 0; ; offset += PAGE_SIZE) {
        const { data, error } = await supabase
          .from("events")
          .select(COLUMNS)
          .eq("owner_id", auth.user.id)
          .gte("start_time", from)
          .lte("start_time", to)
          .order("start_time", { ascending: true })
          .order("end_time", { ascending: true })
          .order("id", { ascending: true })
          .range(offset, offset + PAGE_SIZE - 1);
        if (error) return { events: null, error: toError(error) };
        const batch = (data ?? []) as unknown as EventRecord[];
        events.push(...batch.map(toEvent));
        if (batch.length < PAGE_SIZE) return { events, error: null };
      }
    },
  };
}
