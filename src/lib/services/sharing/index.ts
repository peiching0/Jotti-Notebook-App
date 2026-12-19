/**
 * Request-scoped Sharing_Service wired to Supabase. Call from Server
 * Components, Server Actions and Route Handlers only.
 */

import { createClient } from "@/lib/supabase/server";
import { createSharingService, type SharingService } from "./service";
import { createSharingStore } from "./supabase-store";

export function getSharingService(): SharingService {
  return createSharingService(createSharingStore(createClient()));
}
