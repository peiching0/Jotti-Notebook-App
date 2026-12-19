/**
 * Request-scoped Notification_Service wired to Supabase. Call from Server
 * Components, Server Actions and Route Handlers only.
 */

import { createClient } from "@/lib/supabase/server";
import { createNotificationService, type NotificationService } from "./service";
import { createNotificationStore } from "./supabase-store";

export function getNotificationService(): NotificationService {
  return createNotificationService(createNotificationStore(createClient()));
}
