/**
 * Request-scoped Subject_Service wired to Supabase. Call from Server
 * Components, Server Actions and Route Handlers only.
 */

import { createClient } from "@/lib/supabase/server";
import { createSubjectService, type SubjectService } from "./service";
import { createSubjectStore } from "./supabase-store";

export function getSubjectService(): SubjectService {
  return createSubjectService(createSubjectStore(createClient()));
}
