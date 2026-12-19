/**
 * Request-scoped Search_Service wired to Supabase. Call from Server
 * Components, Server Actions and Route Handlers only.
 */

import { createClient } from "@/lib/supabase/server";
import { createSearchService, type SearchService } from "./service";
import { createSearchStore } from "./supabase-store";

export function getSearchService(): SearchService {
  return createSearchService(createSearchStore(createClient()));
}
