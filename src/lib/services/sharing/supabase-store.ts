/**
 * Supabase implementation of the Sharing_Service store.
 * Uses the cookie-bound client, so every statement runs under the signed-in
 * student's Row Level Security context.
 */

import type { SupabaseClient } from "@supabase/supabase-js";
import { NOT_AUTHENTICATED, type StoreError } from "@/lib/services/organization/service";
import type { SharingStore } from "./service";
import {
  isAccessLevel,
  isShareItemType,
  type AccessLevel,
  type Recipient,
  type ShareItemType,
  type SharedNotebook,
  type SharedWithMe,
} from "./types";

// PostgREST caps a response at 1000 rows by default.
const PAGE_SIZE = 1000;
// Keeps `.in(...)` request URLs short.
const CHUNK_SIZE = 500;

const ITEM_TABLE: Record<ShareItemType, "notebooks" | "pages"> = {
  notebook: "notebooks",
  page: "pages",
};

interface RecipientRow {
  share_id: string;
  recipient_id: string;
  email: string;
  display_name: string;
  access_level: string;
}

interface ShareRow {
  id: string;
  item_type: string;
  item_id: string;
  access_level: string;
}

interface NotebookRow {
  id: string;
  name: string;
  owner_id: string;
}

interface SectionRow {
  id: string;
  name: string;
}

interface PageRow {
  id: string;
  title: string;
  section_id: string;
}

interface NameRow {
  id: string;
  name?: string | null;
  title?: string | null;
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

export function createSharingStore(supabase: SupabaseClient): SharingStore {
  async function currentUserId(): Promise<{ userId: string | null; error: StoreError | null }> {
    const { data, error } = await supabase.auth.getUser();
    if (error || !data.user) {
      return { userId: null, error: { code: NOT_AUTHENTICATED, message: "Not signed in" } };
    }
    return { userId: data.user.id, error: null };
  }

  return {
    currentUserId,

    async ownsItem(itemType, itemId) {
      const me = await currentUserId();
      if (me.error || !me.userId) return { owns: false, error: me.error };

      const { data, error } = await supabase
        .from(ITEM_TABLE[itemType])
        .select("id")
        .eq("id", itemId)
        .eq("owner_id", me.userId)
        .limit(1);
      return { owns: ((data ?? []) as unknown as NameRow[]).length > 0, error: toError(error) };
    },

    async findProfileIdByEmail(email) {
      const { data, error } = await supabase.rpc("find_profile_id_by_email", { p_email: email });
      if (error) return { profileId: null, error: toError(error) };
      const id = data as unknown as string | null;
      return { profileId: typeof id === "string" ? id : null, error: null };
    },

    async insertShare({ itemType, itemId, recipientId, level }) {
      const { data, error } = await supabase
        .from("shares")
        .insert({
          item_type: itemType,
          item_id: itemId,
          recipient_id: recipientId,
          access_level: level,
        })
        .select("id")
        .single();
      const row = data as unknown as { id: string } | null;
      return { shareId: row?.id ?? null, error: toError(error) };
    },

    async updateShareLevelForRecipient({ itemType, itemId, recipientId, level }) {
      const { data, error } = await supabase
        .from("shares")
        .update({ access_level: level })
        .eq("item_type", itemType)
        .eq("item_id", itemId)
        .eq("recipient_id", recipientId)
        .select("id");
      const rows = (data ?? []) as unknown as { id: string }[];
      return { shareId: rows[0]?.id ?? null, error: toError(error) };
    },

    async updateShareLevel(shareId, level) {
      const { data, error } = await supabase
        .from("shares")
        .update({ access_level: level })
        .eq("id", shareId)
        .select("id");
      return { updated: (data ?? []).length > 0, error: toError(error) };
    },

    async deleteShare(shareId) {
      const { data, error } = await supabase
        .from("shares")
        .delete()
        .eq("id", shareId)
        .select("id");
      return { deleted: (data ?? []).length > 0, error: toError(error) };
    },

    async listRecipients(itemType, itemId) {
      const { data, error } = await supabase.rpc("share_recipients", {
        p_item_type: itemType,
        p_item_id: itemId,
      });
      if (error) return { data: null, error: toError(error) };

      const recipients: Recipient[] = [];
      for (const row of (data ?? []) as unknown as RecipientRow[]) {
        if (!isAccessLevel(row.access_level)) continue;
        recipients.push({
          shareId: row.share_id,
          recipientId: row.recipient_id,
          email: row.email,
          displayName: row.display_name,
          level: row.access_level,
        });
      }
      return { data: recipients, error: null };
    },

    async listSharedWithMe() {
      const me = await currentUserId();
      if (me.error || !me.userId) return { data: null, error: me.error };
      const userId = me.userId;

      const shares = await fetchAll<ShareRow>((from, to) =>
        supabase
          .from("shares")
          .select("id, item_type, item_id, access_level")
          .eq("recipient_id", userId)
          .order("created_at", { ascending: true })
          .order("id", { ascending: true })
          .range(from, to)
      );
      if (shares.error) return { data: null, error: shares.error };

      // Titles come through RLS, so an item that can't be read drops out.
      const items: SharedWithMe[] = [];
      for (const itemType of ["notebook", "page"] as const) {
        const wanted = shares.rows.filter(
          (row) => row.item_type === itemType && isAccessLevel(row.access_level)
        );
        const column = itemType === "notebook" ? "name" : "title";
        const titles = new Map<string, string>();

        for (const part of chunk(wanted, CHUNK_SIZE)) {
          const { data, error } = await supabase
            .from(ITEM_TABLE[itemType])
            .select(`id, ${column}`)
            .in(
              "id",
              part.map((row) => row.item_id)
            )
            .order("id", { ascending: true });
          if (error) return { data: null, error: toError(error) };
          for (const row of (data ?? []) as unknown as NameRow[]) {
            const title = itemType === "notebook" ? row.name : row.title;
            if (typeof title === "string") titles.set(row.id, title);
          }
        }

        for (const row of wanted) {
          const title = titles.get(row.item_id);
          if (title === undefined || !isShareItemType(row.item_type)) continue;
          if (!isAccessLevel(row.access_level)) continue;
          items.push({
            shareId: row.id,
            itemType: row.item_type,
            itemId: row.item_id,
            title,
            level: row.access_level,
          });
        }
      }
      return { data: items, error: null };
    },

    async loadSharedNotebook(notebookId) {
      const me = await currentUserId();
      if (me.error || !me.userId) return { notebook: null, error: me.error };
      const userId = me.userId;

      const found = await supabase
        .from("notebooks")
        .select("id, name, owner_id")
        .eq("id", notebookId)
        .limit(1);
      if (found.error) return { notebook: null, error: toError(found.error) };
      const nb = ((found.data ?? []) as unknown as NotebookRow[])[0];
      if (!nb) return { notebook: null, error: null };

      let level: AccessLevel | "owner";
      if (nb.owner_id === userId) {
        level = "owner";
      } else {
        const share = await supabase
          .from("shares")
          .select("access_level")
          .eq("item_type", "notebook")
          .eq("item_id", notebookId)
          .eq("recipient_id", userId)
          .limit(1);
        if (share.error) return { notebook: null, error: toError(share.error) };
        const row = ((share.data ?? []) as unknown as { access_level: string }[])[0];
        if (!row || !isAccessLevel(row.access_level)) return { notebook: null, error: null };
        level = row.access_level;
      }

      const sections = await fetchAll<SectionRow>((from, to) =>
        supabase
          .from("sections")
          .select("id, name")
          .eq("notebook_id", notebookId)
          .order("created_at", { ascending: true })
          .order("id", { ascending: true })
          .range(from, to)
      );
      if (sections.error) return { notebook: null, error: sections.error };

      const pagesBySection = new Map<string, { id: string; title: string }[]>();
      for (const part of chunk(sections.rows, CHUNK_SIZE)) {
        const sectionIds = part.map((section) => section.id);
        const pages = await fetchAll<PageRow>((from, to) =>
          supabase
            .from("pages")
            .select("id, title, section_id")
            .in("section_id", sectionIds)
            .order("created_at", { ascending: true })
            .order("id", { ascending: true })
            .range(from, to)
        );
        if (pages.error) return { notebook: null, error: pages.error };
        for (const page of pages.rows) {
          const list = pagesBySection.get(page.section_id) ?? [];
          list.push({ id: page.id, title: page.title });
          pagesBySection.set(page.section_id, list);
        }
      }

      const notebook: SharedNotebook = {
        id: nb.id,
        name: nb.name,
        level,
        sections: sections.rows.map((section) => ({
          id: section.id,
          name: section.name,
          pages: pagesBySection.get(section.id) ?? [],
        })),
      };
      return { notebook, error: null };
    },
  };
}
