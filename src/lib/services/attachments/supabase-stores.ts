/**
 * Supabase implementations of the attachment store ports. They use the
 * cookie-bound client, so database and Storage requests run under the
 * signed-in student's Row Level Security context.
 */

import type { SupabaseClient } from "@supabase/supabase-js";
import type { StoreError } from "@/lib/services/organization/service";
import type { AttachmentRow, AttachmentStore, BlobStore, PageAccess } from "./service";

const BUCKET = "attachments";
const COLUMNS = "id, page_id, filename, storage_path, size_bytes, content_type, created_at";

interface Row {
  id: string;
  page_id: string;
  filename: string;
  storage_path: string;
  size_bytes: number | string;
  content_type: string;
  created_at: string;
}

const toRow = (r: Row): AttachmentRow => ({
  id: r.id,
  pageId: r.page_id,
  filename: r.filename,
  storagePath: r.storage_path,
  sizeBytes: Number(r.size_bytes),
  contentType: r.content_type,
  createdAt: r.created_at,
});

const toError = (e: { code?: string; message: string } | null): StoreError | null =>
  e ? { code: e.code, message: e.message } : null;

const LEVELS: readonly string[] = ["owner", "edit", "view", "none"];

export function createAttachmentStore(supabase: SupabaseClient): AttachmentStore {
  return {
    async pageAccess(pageId) {
      const { data, error } = await supabase.rpc("my_page_access", { p_page_id: pageId });
      const level: PageAccess =
        typeof data === "string" && LEVELS.includes(data) ? (data as PageAccess) : "none";
      return { level, error: toError(error) };
    },

    async list(pageId) {
      const { data, error } = await supabase
        .from("attachments")
        .select(COLUMNS)
        .eq("page_id", pageId)
        .order("created_at", { ascending: true })
        .order("id", { ascending: true });
      return { rows: ((data ?? []) as Row[]).map(toRow), error: toError(error) };
    },

    async get(pageId, attachmentId) {
      const { data, error } = await supabase
        .from("attachments")
        .select(COLUMNS)
        .eq("page_id", pageId)
        .eq("id", attachmentId)
        .maybeSingle();
      return { row: data ? toRow(data as Row) : null, error: toError(error) };
    },

    async insert(row) {
      // owner_id is set from the page by a database trigger.
      const { data, error } = await supabase
        .from("attachments")
        .insert({
          id: row.id,
          page_id: row.pageId,
          filename: row.filename,
          storage_path: row.storagePath,
          size_bytes: row.sizeBytes,
          content_type: row.contentType,
        })
        .select(COLUMNS)
        .single();
      return { row: data ? toRow(data as Row) : null, error: toError(error) };
    },

    async delete(pageId, attachmentId) {
      const { data, error } = await supabase
        .from("attachments")
        .delete()
        .eq("page_id", pageId)
        .eq("id", attachmentId)
        .select("id");
      return { deleted: (data ?? []).length > 0, error: toError(error) };
    },
  };
}

export function createBlobStore(supabase: SupabaseClient): BlobStore {
  const bucket = () => supabase.storage.from(BUCKET);
  const asError = (e: { message: string; statusCode?: string | number } | null) =>
    e ? { code: e.statusCode === undefined ? undefined : String(e.statusCode), message: e.message } : null;

  return {
    async upload(path, bytes, contentType) {
      const { error } = await bucket().upload(path, bytes, {
        contentType,
        upsert: false,
        cacheControl: "3600",
      });
      return { error: asError(error) };
    },

    async download(path) {
      const { data, error } = await bucket().download(path);
      if (error || !data) return { bytes: null, error: asError(error) ?? { message: "No data" } };
      return { bytes: new Uint8Array(await data.arrayBuffer()), error: null };
    },

    async remove(path) {
      // Removing an object that no longer exists succeeds with no entries.
      const { error } = await bucket().remove([path]);
      return { error: asError(error) };
    },
  };
}
