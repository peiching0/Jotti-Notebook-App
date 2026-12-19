/**
 * Supabase-backed page reader for the AI service. Server-only.
 *
 * Only the owner of a page may use it as AI input (R18.14): a student the
 * page is shared with, for viewing or editing, is not accessible here.
 */

import type { SupabaseClient } from "@supabase/supabase-js";
import type { Result } from "@/lib/core/result";
import { type DocNode, visibleText } from "@/lib/core/doc";
import type { AiPageReader } from "./service";

/** The part of the Editor service the reader uses. */
export interface PageLoader {
  loadContent(pageId: string): Promise<Result<{ ownerId: string; doc: DocNode }>>;
}

export function createPageReader(supabase: SupabaseClient, editor: PageLoader): AiPageReader {
  return {
    async readOwnedPageText(pageId) {
      try {
        const { data, error } = await supabase.auth.getUser();
        const userId = data?.user?.id;
        if (error || !userId) return { status: "not_accessible" };

        const loaded = await editor.loadContent(pageId);
        if (!loaded.ok) {
          return loaded.error.code === "not_authorized" || loaded.error.code === "not_found"
            ? { status: "not_accessible" }
            : { status: "error" };
        }
        if (loaded.value.ownerId !== userId) return { status: "not_accessible" };
        return { status: "ok", text: visibleText(loaded.value.doc) };
      } catch {
        return { status: "error" };
      }
    },
  };
}

/** The signed-in student's id, or null (used to check ownership when applying). */
export function createCurrentUserId(supabase: SupabaseClient): () => Promise<string | null> {
  return async () => {
    try {
      const { data, error } = await supabase.auth.getUser();
      return error || !data?.user ? null : data.user.id;
    } catch {
      return null;
    }
  };
}
