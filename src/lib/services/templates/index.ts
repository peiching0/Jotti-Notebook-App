/**
 * Request-scoped Template_Service wired to Supabase. Call from Server
 * Components, Server Actions and Route Handlers only.
 */

import { createClient } from "@/lib/supabase/server";
import { createTemplateService, type TemplateService } from "./service";
import { createTemplateStore } from "./supabase-store";

export function getTemplateService(): TemplateService {
  return createTemplateService(createTemplateStore(createClient()));
}
