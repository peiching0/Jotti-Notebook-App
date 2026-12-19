/**
 * Supabase implementation of the Tag_Service store.
 * Uses the cookie-bound client, so every statement runs under the signed-in
 * student's Row Level Security context.
 */

import type { SupabaseClient } from "@supabase/supabase-js";
import type { StoreError, TagStore } from "./service";
import { TARGET_TYPES, type Tag, type TaggedItem, type TargetType } from "./types";

const TAG_COLUMNS = "id, name, created_at";

// PostgREST caps a response at 1000 rows by default.
const PAGE_SIZE = 1000;
// Keeps `.in("id", ...)` request URLs short.
const CHUNK_SIZE = 500;

const TARGET_TABLES: Record<TargetType, string> = {
  page: "pages",
  task: "tasks",
  event: "events",
};

interface TagRow {
  id: string;
  name: string;
  created_at: string;
}

interface AssociationRow {
  tag_id: string;
  target_type: TargetType;
  target_id: string;
}

interface TitleRow {
  id: string;
  title: string | null;
}

function toTag(row: TagRow): Tag {
  return { id: row.id, name: row.name, createdAt: row.created_at };
}

function toError(error: { code?: string; message: string } | null): StoreError | null {
  return error ? { code: error.code, message: error.message } : null;
}

function chunk<T>(items: readonly T[], size: number): T[][] {
  const chunks: T[][] = [];
  for (let i = 0; i < items.length; i += size) chunks.push(items.slice(i, i + size));
  return chunks;
}

export function createTagStore(supabase: SupabaseClient): TagStore {
  /** Tags by id, fetched in chunks. */
  async function tagsByIds(
    ids: readonly string[]
  ): Promise<{ data: Tag[] | null; error: StoreError | null }> {
    const tags: Tag[] = [];
    for (const part of chunk(ids, CHUNK_SIZE)) {
      const { data, error } = await supabase
        .from("tags")
        .select(TAG_COLUMNS)
        .in("id", part)
        .order("id", { ascending: true });
      if (error) return { data: null, error: toError(error) };
      tags.push(...((data ?? []) as unknown as TagRow[]).map(toTag));
    }
    return { data: tags, error: null };
  }

  /** Associations matching a filter, read page by page in a stable order. */
  async function readAssociations(
    column: "tag_id" | "target_id",
    value: string,
    extra?: { targetType: TargetType }
  ): Promise<{ data: AssociationRow[] | null; error: StoreError | null }> {
    const rows: AssociationRow[] = [];
    for (let from = 0; ; from += PAGE_SIZE) {
      let query = supabase
        .from("tag_associations")
        .select("tag_id, target_type, target_id")
        .eq(column, value);
      if (extra) query = query.eq("target_type", extra.targetType);
      const { data, error } = await query
        .order("target_type", { ascending: true })
        .order("target_id", { ascending: true })
        .order("tag_id", { ascending: true })
        .range(from, from + PAGE_SIZE - 1);
      if (error) return { data: null, error: toError(error) };
      const batch = (data ?? []) as unknown as AssociationRow[];
      rows.push(...batch);
      if (batch.length < PAGE_SIZE) break;
    }
    return { data: rows, error: null };
  }

  return {
    async listTags() {
      const rows: TagRow[] = [];
      for (let from = 0; ; from += PAGE_SIZE) {
        const { data, error } = await supabase
          .from("tags")
          .select(TAG_COLUMNS)
          .order("created_at", { ascending: true })
          .order("id", { ascending: true })
          .range(from, from + PAGE_SIZE - 1);
        if (error) return { data: null, error: toError(error) };
        const batch = (data ?? []) as unknown as TagRow[];
        rows.push(...batch);
        if (batch.length < PAGE_SIZE) break;
      }
      return { data: rows.map(toTag), error: null };
    },

    async getTag(tagId) {
      const { data, error } = await supabase
        .from("tags")
        .select(TAG_COLUMNS)
        .eq("id", tagId)
        .limit(1);
      const row = ((data ?? []) as unknown as TagRow[])[0];
      return { tag: row ? toTag(row) : null, error: toError(error) };
    },

    async insertTag(name) {
      const { data, error } = await supabase
        .from("tags")
        .insert({ name })
        .select(TAG_COLUMNS)
        .single();
      return { tag: data ? toTag(data as unknown as TagRow) : null, error: toError(error) };
    },

    async insertAssociation(tagId, targetType, targetId) {
      const { error } = await supabase
        .from("tag_associations")
        .insert({ tag_id: tagId, target_type: targetType, target_id: targetId });
      return { error: toError(error) };
    },

    async deleteAssociation(tagId, targetType, targetId) {
      const { data, error } = await supabase
        .from("tag_associations")
        .delete()
        .eq("tag_id", tagId)
        .eq("target_type", targetType)
        .eq("target_id", targetId)
        .select("id");
      return { deleted: (data ?? []).length > 0, error: toError(error) };
    },

    async itemsForTag(tagId) {
      const associations = await readAssociations("tag_id", tagId);
      if (associations.error || !associations.data) {
        return { data: null, error: associations.error };
      }

      const idsByType: Record<TargetType, string[]> = { page: [], task: [], event: [] };
      for (const row of associations.data) {
        if (TARGET_TYPES.includes(row.target_type)) idsByType[row.target_type].push(row.target_id);
      }

      const items: TaggedItem[] = [];
      for (const type of TARGET_TYPES) {
        for (const part of chunk(idsByType[type], CHUNK_SIZE)) {
          const { data, error } = await supabase
            .from(TARGET_TABLES[type])
            .select("id, title")
            .in("id", part)
            .order("id", { ascending: true });
          if (error) return { data: null, error: toError(error) };
          for (const row of (data ?? []) as unknown as TitleRow[]) {
            items.push({ type, id: row.id, title: row.title ?? "" });
          }
        }
      }
      return { data: items, error: null };
    },

    async tagsForTarget(targetType, targetId) {
      const associations = await readAssociations("target_id", targetId, { targetType });
      if (associations.error || !associations.data) {
        return { data: null, error: associations.error };
      }
      return tagsByIds(associations.data.map((row) => row.tag_id));
    },

    async targetAccessible(targetType, targetId) {
      const { data, error } = await supabase
        .from(TARGET_TABLES[targetType])
        .select("id")
        .eq("id", targetId)
        .limit(1);
      return { accessible: (data ?? []).length > 0, error: toError(error) };
    },
  };
}
