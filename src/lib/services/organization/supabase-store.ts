/**
 * Supabase implementation of the Organization_Service store.
 * Uses the cookie-bound client, so every statement runs under the signed-in
 * student's Row Level Security context.
 */

import type { SupabaseClient } from "@supabase/supabase-js";
import {
  NOT_AUTHENTICATED,
  type OrganizationStore,
  type StoreError,
} from "./service";
import type { PageSummary } from "./sort";
import type { ItemKind, NotebookRow, PageRow, SectionRow } from "./tree";

const TABLE: Record<ItemKind, "notebooks" | "sections" | "pages"> = {
  notebook: "notebooks",
  section: "sections",
  page: "pages",
};

/** Pages are named by `title`; notebooks and sections by `name`. */
const NAME_COLUMN: Record<ItemKind, "name" | "title"> = {
  notebook: "name",
  section: "name",
  page: "title",
};

const PARENT_COLUMN: Partial<Record<ItemKind, "notebook_id" | "section_id">> = {
  section: "notebook_id",
  page: "section_id",
};

// PostgREST caps a response at 1000 rows by default.
const PAGE_SIZE = 1000;

function toError(error: { code?: string; message: string } | null): StoreError | null {
  return error ? { code: error.code, message: error.message } : null;
}

export function createOrganizationStore(supabase: SupabaseClient): OrganizationStore {
  async function fetchAll<T>(
    table: "notebooks" | "sections" | "pages" | "subjects",
    columns: string,
    ownerId: string
  ): Promise<{ rows: T[]; error: StoreError | null }> {
    const rows: T[] = [];
    for (let from = 0; ; from += PAGE_SIZE) {
      const { data, error } = await supabase
        .from(table)
        .select(columns)
        .eq("owner_id", ownerId)
        .order("created_at", { ascending: true })
        .order("id", { ascending: true })
        .range(from, from + PAGE_SIZE - 1);
      if (error) return { rows: [], error: toError(error) };
      const batch = (data ?? []) as T[];
      rows.push(...batch);
      if (batch.length < PAGE_SIZE) return { rows, error: null };
    }
  }

  return {
    async create(kind, name, parentId) {
      const values: Record<string, string> = { [NAME_COLUMN[kind]]: name };
      const parentColumn = PARENT_COLUMN[kind];
      if (parentColumn && parentId) values[parentColumn] = parentId;

      const { data, error } = await supabase
        .from(TABLE[kind])
        .insert(values)
        .select("id")
        .single();
      return { id: data?.id ?? null, error: toError(error) };
    },

    async rename(kind, id, name) {
      const { data, error } = await supabase
        .from(TABLE[kind])
        .update({ [NAME_COLUMN[kind]]: name })
        .eq("id", id)
        .select("id");
      return { updated: (data ?? []).length > 0, error: toError(error) };
    },

    async remove(kind, id) {
      const { data, error } = await supabase
        .from(TABLE[kind])
        .delete()
        .eq("id", id)
        .select("id");
      return { deleted: (data ?? []).length > 0, error: toError(error) };
    },

    async movePage(pageId, sectionId) {
      const { data, error } = await supabase
        .from("pages")
        .update({ section_id: sectionId })
        .eq("id", pageId)
        .select("id");
      return { moved: (data ?? []).length > 0, error: toError(error) };
    },

    async listPages() {
      const { data: auth } = await supabase.auth.getUser();
      if (!auth.user) {
        return { data: null, error: { code: NOT_AUTHENTICATED, message: "Not signed in" } };
      }
      const ownerId = auth.user.id;

      const [pages, subjects] = await Promise.all([
        fetchAll<{
          id: string;
          section_id: string;
          title: string;
          pinned: boolean;
          favorite: boolean;
          created_at: string;
          last_edited_at: string;
          subject_id: string | null;
        }>(
          "pages",
          "id, section_id, title, pinned, favorite, created_at, last_edited_at, subject_id",
          ownerId
        ),
        fetchAll<{ id: string; name: string; created_at: string }>(
          "subjects",
          "id, name, created_at",
          ownerId
        ),
      ]);

      const error = pages.error ?? subjects.error;
      if (error) return { data: null, error };

      const subjectNames = new Map(subjects.rows.map((s) => [s.id, s.name]));
      return {
        data: pages.rows.map(
          (p): PageSummary => ({
            id: p.id,
            sectionId: p.section_id,
            title: p.title,
            pinned: p.pinned,
            favorite: p.favorite,
            createdAt: p.created_at,
            lastEditedAt: p.last_edited_at,
            subjectId: p.subject_id,
            subjectName: p.subject_id ? (subjectNames.get(p.subject_id) ?? null) : null,
          })
        ),
        error: null,
      };
    },

    async load() {
      const { data: auth } = await supabase.auth.getUser();
      if (!auth.user) {
        return { data: null, error: { code: NOT_AUTHENTICATED, message: "Not signed in" } };
      }
      const ownerId = auth.user.id;

      const [notebooks, sections, pages] = await Promise.all([
        fetchAll<NotebookRow>("notebooks", "id, name, created_at", ownerId),
        fetchAll<SectionRow>("sections", "id, notebook_id, name, created_at", ownerId),
        fetchAll<PageRow>("pages", "id, section_id, title, created_at", ownerId),
      ]);

      const error = notebooks.error ?? sections.error ?? pages.error;
      if (error) return { data: null, error };
      return {
        data: {
          notebooks: notebooks.rows,
          sections: sections.rows,
          pages: pages.rows,
        },
        error: null,
      };
    },
  };
}
