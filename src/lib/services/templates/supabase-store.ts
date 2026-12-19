/**
 * Supabase implementation of the Template_Service store.
 * Uses the cookie-bound client, so every statement runs under the signed-in
 * student's Row Level Security context.
 */

import type { SupabaseClient } from "@supabase/supabase-js";
import type { StoreError, TemplateStore } from "./service";

interface TemplateListRow {
  id: string;
  name: string;
  sort_order: number;
}

interface TemplateRow {
  id: string;
  name: string;
  structure_doc: unknown;
}

interface PageIdRow {
  id: string;
}

function toError(error: { code?: string; message: string } | null): StoreError | null {
  return error ? { code: error.code, message: error.message } : null;
}

export function createTemplateStore(supabase: SupabaseClient): TemplateStore {
  return {
    async listTemplates() {
      const { data, error } = await supabase
        .from("templates")
        .select("id, name, sort_order")
        .order("sort_order", { ascending: true })
        .order("name", { ascending: true });
      if (error) return { data: null, error: toError(error) };
      const rows = (data ?? []) as unknown as TemplateListRow[];
      return {
        data: rows.map((row) => ({ id: row.id, name: row.name, sortOrder: row.sort_order })),
        error: null,
      };
    },

    async getTemplate(templateId) {
      const { data, error } = await supabase
        .from("templates")
        .select("id, name, structure_doc")
        .eq("id", templateId)
        .limit(1);
      const row = ((data ?? []) as unknown as TemplateRow[])[0];
      return {
        template: row ? { id: row.id, name: row.name, structureDoc: row.structure_doc } : null,
        error: toError(error),
      };
    },

    async insertPage({ sectionId, title, contentDoc }) {
      const { data, error } = await supabase
        .from("pages")
        .insert({ section_id: sectionId, title, content_doc: contentDoc })
        .select("id")
        .single();
      return {
        page: data ? { id: (data as unknown as PageIdRow).id } : null,
        error: toError(error),
      };
    },
  };
}
