/**
 * Request-scoped Organization_Service wired to Supabase. Call from Server
 * Components, Server Actions and Route Handlers only.
 */

import { createClient } from "@/lib/supabase/server";
import {
  createOrganizationService,
  type OrganizationService,
} from "./service";
import { createOrganizationStore } from "./supabase-store";

export function getOrganizationService(): OrganizationService {
  return createOrganizationService(createOrganizationStore(createClient()));
}
