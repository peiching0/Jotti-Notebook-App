/**
 * Supabase implementation of the Export_Service store.
 * Uses the cookie-bound client, so every statement runs under the signed-in
 * student's Row Level Security context. Row Level Security also lets shared
 * recipients READ shared items, so ownership is checked explicitly
 * (`owner_id` = the current user) before anything else is read (R11.4).
 */

import type { SupabaseClient } from "@supabase/supabase-js";
import { NOT_AUTHENTICATED, type StoreError } from "@/lib/services/organization/service";
import type { ExportItemType } from "@/lib/export/types";
import type {
  ExportPageData,
  ExportSectionData,
  ExportStore,
  ExportTree,
} from "./service";

// PostgREST caps a response at 1000 rows by default.
const PAGE_SIZE = 1000;
// Keeps `.in(...)` request URLs short.
const CHUNK_SIZE = 100;

const ITEM_TABLE: Record<ExportItemType, "notebooks" | "sections" | "pages"> = {
  notebook: "notebooks",
  section: "sections",
  page: "pages",
};

interface IdRow {
  id: string;
}

interface NamedRow {
  id: string;
  name: string;
}

interface TitledRow {
  id: string;
  title: string;
  content_doc: unknown;
}

interface SectionPageRow extends TitledRow {
  section_id: string;
}

type DbError = { code?: string; message: string } | null;

function toError(error: DbError): StoreError | null {
  return error ? { code: error.code, message: error.message } : null;
}

function chunk<T>(items: readonly T[], size: number): T[][] {
  const chunks: T[][] = [];
  for (let i = 0; i < items.length; i += size) chunks.push(items.slice(i, i + size));
  return chunks;
}

/** Reads every row of a query, page by page, in the order the query defines. */
async function fetchAll<T>(
  page: (from: number, to: number) => PromiseLike<{ data: unknown; error: DbError }>
): Promise<{ rows: T[]; error: StoreError | null }> {
  const rows: T[] = [];
  for (let from = 0; ; from += PAGE_SIZE) {
    const { data, error } = await page(from, from + PAGE_SIZE - 1);
    if (error) return { rows: [], error: toError(error) };
    const batch = (data ?? []) as unknown as T[];
    rows.push(...batch);
    if (batch.length < PAGE_SIZE) return { rows, error: null };
  }
}

export function createExportStore(supabase: SupabaseClient): ExportStore {
  async function currentUserId(): Promise<{ userId: string | null; error: StoreError | null }> {
    const { data, error } = await supabase.auth.getUser();
    if (error || !data.user) {
      return { userId: null, error: { code: NOT_AUTHENTICATED, message: "Not signed in" } };
    }
    return { userId: data.user.id, error: null };
  }

  async function owns(
    table: "notebooks" | "sections" | "pages",
    id: string
  ): Promise<{ owns: boolean; error: StoreError | null }> {
    const me = await currentUserId();
    if (me.error || !me.userId) return { owns: false, error: me.error };

    const { data, error } = await supabase
      .from(table)
      .select("id")
      .eq("id", id)
      .eq("owner_id", me.userId)
      .limit(1);
    return { owns: ((data ?? []) as unknown as IdRow[]).length > 0, error: toError(error) };
  }

  /** Pages of one section, oldest first. */
  async function loadSectionPages(
    sectionId: string
  ): Promise<{ pages: ExportPageData[]; error: StoreError | null }> {
    const result = await fetchAll<TitledRow>((from, to) =>
      supabase
        .from("pages")
        .select("id, title, content_doc")
        .eq("section_id", sectionId)
        .order("created_at", { ascending: true })
        .order("id", { ascending: true })
        .range(from, to)
    );
    if (result.error) return { pages: [], error: result.error };
    return {
      pages: result.rows.map((row) => ({ title: row.title, content: row.content_doc })),
      error: null,
    };
  }

  return {
    ownsItem(itemType, itemId) {
      return owns(ITEM_TABLE[itemType], itemId);
    },

    async loadExportTree(itemType, itemId): Promise<{ tree: ExportTree | null; error: StoreError | null }> {
      const me = await currentUserId();
      if (me.error || !me.userId) return { tree: null, error: me.error };
      const userId = me.userId;

      if (itemType === "page") {
        const { data, error } = await supabase
          .from("pages")
          .select("id, title, content_doc")
          .eq("id", itemId)
          .eq("owner_id", userId)
          .limit(1);
        if (error) return { tree: null, error: toError(error) };
        const row = ((data ?? []) as unknown as TitledRow[])[0];
        if (!row) return { tree: null, error: null };
        return {
          tree: {
            kind: "page",
            title: row.title,
            pages: [{ title: row.title, content: row.content_doc }],
          },
          error: null,
        };
      }

      if (itemType === "section") {
        const { data, error } = await supabase
          .from("sections")
          .select("id, name")
          .eq("id", itemId)
          .eq("owner_id", userId)
          .limit(1);
        if (error) return { tree: null, error: toError(error) };
        const row = ((data ?? []) as unknown as NamedRow[])[0];
        if (!row) return { tree: null, error: null };
        const pages = await loadSectionPages(row.id);
        if (pages.error) return { tree: null, error: pages.error };
        return { tree: { kind: "section", title: row.name, pages: pages.pages }, error: null };
      }

      const found = await supabase
        .from("notebooks")
        .select("id, name")
        .eq("id", itemId)
        .eq("owner_id", userId)
        .limit(1);
      if (found.error) return { tree: null, error: toError(found.error) };
      const notebook = ((found.data ?? []) as unknown as NamedRow[])[0];
      if (!notebook) return { tree: null, error: null };

      const sections = await fetchAll<NamedRow>((from, to) =>
        supabase
          .from("sections")
          .select("id, name")
          .eq("notebook_id", notebook.id)
          .order("created_at", { ascending: true })
          .order("id", { ascending: true })
          .range(from, to)
      );
      if (sections.error) return { tree: null, error: sections.error };

      const pagesBySection = new Map<string, ExportPageData[]>();
      for (const part of chunk(sections.rows, CHUNK_SIZE)) {
        const sectionIds = part.map((section) => section.id);
        const pages = await fetchAll<SectionPageRow>((from, to) =>
          supabase
            .from("pages")
            .select("id, title, content_doc, section_id")
            .in("section_id", sectionIds)
            .order("created_at", { ascending: true })
            .order("id", { ascending: true })
            .range(from, to)
        );
        if (pages.error) return { tree: null, error: pages.error };
        for (const page of pages.rows) {
          const list = pagesBySection.get(page.section_id) ?? [];
          list.push({ title: page.title, content: page.content_doc });
          pagesBySection.set(page.section_id, list);
        }
      }

      const exportSections: ExportSectionData[] = sections.rows.map((section) => ({
        title: section.name,
        pages: pagesBySection.get(section.id) ?? [],
      }));
      return {
        tree: { kind: "notebook", title: notebook.name, sections: exportSections },
        error: null,
      };
    },

    async sectionEditable(sectionId) {
      const result = await owns("sections", sectionId);
      return { editable: result.owns, error: result.error };
    },

    async insertPage({ sectionId, title, contentDoc }) {
      const { data, error } = await supabase
        .from("pages")
        .insert({ section_id: sectionId, title, content_doc: contentDoc })
        .select("id")
        .single();
      return {
        id: data ? (data as unknown as IdRow).id : null,
        error: toError(error),
      };
    },

    async deletePages(ids) {
      for (const part of chunk(ids, CHUNK_SIZE)) {
        const { error } = await supabase.from("pages").delete().in("id", part);
        if (error) return { error: toError(error) };
      }
      return { error: null };
    },
  };
}
