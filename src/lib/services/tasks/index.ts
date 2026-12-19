/**
 * Request-scoped Task_Service wired to Supabase. Call from Server
 * Components, Server Actions and Route Handlers only.
 */

import { createClient } from "@/lib/supabase/server";
import { createTaskService, type TaskService } from "./service";
import { createTaskStore } from "./supabase-store";

export function getTaskService(): TaskService {
  return createTaskService(createTaskStore(createClient()));
}
