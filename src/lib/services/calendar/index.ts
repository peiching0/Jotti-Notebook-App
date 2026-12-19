/**
 * Request-scoped Calendar_Service wired to Supabase. Call from Server
 * Components, Server Actions and Route Handlers only.
 */

import { createClient } from "@/lib/supabase/server";
import { createCalendarService, type CalendarService } from "./service";
import { createEventStore } from "./supabase-store";

export function getCalendarService(): CalendarService {
  return createCalendarService(createEventStore(createClient()));
}
