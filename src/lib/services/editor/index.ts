/**
 * Request-scoped Editor service wired to Supabase. Server-only.
 */

import { createClient } from "@/lib/supabase/server";
import { createEditorService, type EditorService } from "./service";
import { createPageStore } from "./supabase-store";

export function getEditorService(): EditorService {
  return createEditorService(createPageStore(createClient()));
}
