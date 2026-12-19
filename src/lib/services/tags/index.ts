/**
 * Request-scoped Tag_Service wired to Supabase. Call from Server
 * Components, Server Actions and Route Handlers only.
 */

import { createClient } from "@/lib/supabase/server";
import { createTagService, type TagService } from "./service";
import { createTagStore } from "./supabase-store";

export function getTagService(): TagService {
  return createTagService(createTagStore(createClient()));
}
