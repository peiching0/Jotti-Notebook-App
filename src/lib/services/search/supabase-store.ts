/**
 * Supabase implementation of the Search_Service store.
 * Calls the `search_content` database function with the cookie-bound client,
 * so it runs under the signed-in student's Row Level Security context.
 */

import type { SupabaseClient } from "@supabase/supabase-js";
import type { SearchStore, StoreError } from "./service";
import { isSearchResultType, type SearchHit } from "./types";

interface SearchRow {
  item_type: string;
  item_id: string;
  title: string | null;
}

function toError(error: { code?: string; message: string }): StoreError {
  return { code: error.code, message: error.message };
}

export function createSearchStore(supabase: SupabaseClient): SearchStore {
  return {
    async search(query) {
      const { data, error } = await supabase.rpc("search_content", { p_query: query });
      if (error) return { data: null, error: toError(error) };

      const hits: SearchHit[] = [];
      for (const row of (data ?? []) as unknown as SearchRow[]) {
        // An unknown item type would have no page to open; skip it.
        if (!isSearchResultType(row.item_type)) continue;
        hits.push({ type: row.item_type, id: row.item_id, title: row.title ?? "" });
      }
      return { data: hits, error: null };
    },
  };
}
