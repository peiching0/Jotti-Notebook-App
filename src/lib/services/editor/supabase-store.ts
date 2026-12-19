/**
 * Supabase implementation of the Editor page store (cookie-bound client, so
 * every statement runs under the signed-in student's RLS context).
 */

import type { SupabaseClient } from "@supabase/supabase-js";
import type { StoreError } from "@/lib/services/organization/service";
import type { PagePatch, PageRecord, PageStore } from "./service";

const COLUMNS =
  "id, owner_id, section_id, title, description, content_doc, pinned, favorite, version, last_edited_at";

interface PageRow {
  id: string;
  owner_id: string;
  section_id: string;
  title: string;
  description: string;
  content_doc: unknown;
  pinned: boolean;
  favorite: boolean;
  version: number | string;
  last_edited_at: string;
}

function toRecord(row: PageRow): PageRecord {
  return {
    id: row.id,
    ownerId: row.owner_id,
    sectionId: row.section_id,
    title: row.title,
    description: row.description,
    contentDoc: row.content_doc,
    pinned: row.pinned,
    favorite: row.favorite,
    // bigint can arrive as a string; versions stay far below 2^53.
    version: Number(row.version),
    lastEditedAt: row.last_edited_at,
  };
}

function toError(error: { code?: string; message: string } | null): StoreError | null {
  return error ? { code: error.code, message: error.message } : null;
}

export function createPageStore(supabase: SupabaseClient): PageStore {
  return {
    async get(pageId) {
      const { data, error } = await supabase
        .from("pages")
        .select(COLUMNS)
        .eq("id", pageId)
        .maybeSingle();
      return {
        page: data ? toRecord(data as PageRow) : null,
        error: toError(error),
      };
    },

    async update(pageId, patch: PagePatch, expectedVersion) {
      const values: Record<string, unknown> = {};
      if (patch.title !== undefined) values.title = patch.title;
      if (patch.description !== undefined) values.description = patch.description;
      if (patch.contentDoc !== undefined) values.content_doc = patch.contentDoc;
      if (patch.pinned !== undefined) values.pinned = patch.pinned;
      if (patch.favorite !== undefined) values.favorite = patch.favorite;

      let query = supabase.from("pages").update(values).eq("id", pageId);
      if (expectedVersion !== undefined) query = query.eq("version", expectedVersion);

      const { data, error } = await query.select(COLUMNS);
      const row = (data ?? [])[0] as PageRow | undefined;
      return { page: row ? toRecord(row) : null, error: toError(error) };
    },

    async insert({ sectionId, title, contentDoc }) {
      // owner_id is set by a database trigger.
      const { data, error } = await supabase
        .from("pages")
        .insert({ section_id: sectionId, title, content_doc: contentDoc })
        .select(COLUMNS)
        .single();
      return {
        page: !error && data ? toRecord(data as PageRow) : null,
        error: toError(error),
      };
    },
  };
}
